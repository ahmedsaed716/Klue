import type { BundleKind, LineType, Unit } from '../../../shared/types.js';
import type { RawKlueBundle, RawKlueUsage } from '../../normalizer.js';
import { CarrierFetchError, CarrierHttpSession } from '../http.js';
import {
  arabicOnly,
  assignKeys,
  type CarrierFetchContext,
  cleanCaptchaCode,
  decodeDataUri,
  epochMs,
  jsonNum,
  jsonText,
  jsonTruthy,
  normalizeEgyptianNumber,
  onlyDigits,
  orderBundles,
  tidyName,
} from './helpers.js';

const PORTAL = 'https://my.te.eg/';
const SITE = 'https://my.te.eg';
const API = 'https://api-my.te.eg/echannel/service/besapp/base/rest/busiservice';
const CAPTCHA_URL = 'https://captcha.te.eg/api/Captcha/GenerateCaptcha';
const BLOCK_BACKOFF_MS = 3700 * 1000;
const KEEP_FOR_MS = 10 * 60 * 1000;
const RECHARGE_CHANNELS = [
  'A', '0', '1', '2', '3', '4', '5', '6', '7', '11', '12', '13', '601', '702', '704',
];

interface WeAuthenticated {
  csrfToken: string;
  utoken: string | null;
  subscriberId: string;
  accountId: string;
  ownerName: string | null;
  payment: 'prepaid' | 'postpaid' | null;
  status: string | null;
}

interface WeAssociatedLine {
  subscriberId: string;
  servNumber: string;
  line: LineType;
  number: string;
}

export interface WeMainOffering {
  id: string;
  name: string | null;
  nameAr: string | null;
  speed: { down_kbps: number; up_kbps: number | null; throttled_kbps: number | null } | null;
  subscribedAt: string | null;
  renewsAt: string | null;
}

interface KeptWeSession {
  http: CarrierHttpSession;
  number: string;
  fbbId: string;
  auth: WeAuthenticated;
  password: string;
  openedAt: number;
  away: boolean;
  busy: Promise<void>;
}

const keptSessions = new Map<string, KeptWeSession>();

function corsHeaders(): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    Origin: SITE,
    Referer: PORTAL,
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
  };
}

function apiHeaders(csrfToken?: string | null, utoken?: string | null): Record<string, string> {
  const h: Record<string, string> = {
    ...corsHeaders(),
    channelid: '702',
    isselfcare: 'true',
  };
  if (csrfToken) h.csrftoken = csrfToken;
  if (utoken) h['u-token'] = utoken;
  return h;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function retOk(v: any): boolean {
  return jsonText(v?.header?.retCode) === '0';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function headerMsg(v: any): string | null {
  const h = v?.header;
  return jsonText(h?.retMsg) ?? jsonText(h?.errorMsg) ?? jsonText(h?.description);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function carrierError(v: any, what: string): CarrierFetchError {
  const msg = headerMsg(v);
  if (msg) return new CarrierFetchError('carrier', msg);
  return new CarrierFetchError(
    'unexpected',
    `WE ${what} failed (retCode ${jsonText(v?.header?.retCode) ?? '?'})`,
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function classifyWeAuthFailure(v: any, sentCode: boolean): CarrierFetchError {
  const msg = headerMsg(v) ?? '';
  const m = msg.toLowerCase();
  const mentions = (words: string[]) => words.some((w) => m.includes(w));
  if (mentions(['maximum number', 'too many', 'try again after', 'الحد الأقصى'])) {
    return new CarrierFetchError(
      'captcha_blocked',
      new Date(Date.now() + BLOCK_BACKOFF_MS).toISOString(),
    );
  }
  if (mentions(['captcha', 'verification code', 'verify code', 'image code', 'imgcode', 'check code'])) {
    return sentCode
      ? new CarrierFetchError('captcha_rejected')
      : new CarrierFetchError('carrier', msg);
  }
  if (mentions(['password', 'incorrect', 'invalid', 'wrong', 'not exist', 'does not match'])) {
    return new CarrierFetchError('bad_credentials');
  }
  return carrierError(v, 'sign-in');
}

function egp(amount: number): number {
  return Math.round((amount / 10000) * 100) / 100;
}

function shallowText(obj: Record<string, unknown> | null | undefined, keys: string[]): string | null {
  if (!obj) return null;
  for (const k of keys) {
    const val = jsonText(obj[k]);
    if (val) return val;
  }
  return null;
}

function unitOf(label: string): [Unit, number] {
  switch (label.trim().toUpperCase()) {
    case 'GB':
    case '1109':
      return ['gb', 1];
    case 'MB':
    case '1108':
      return ['mb', 1];
    case 'KB':
    case '1107':
      return ['mb', 1 / 1024];
    case 'BYTES':
    case '1106':
      return ['mb', 1 / (1024 * 1024)];
    case 'MIN':
    case 'MINUTES':
    case '1004':
      return ['minutes', 1];
    case 'SEC':
    case 'SECOND':
    case 'SECONDS':
    case '1003':
      return ['minutes', 1 / 60];
    case 'SMS':
    case '1101':
      return ['sms', 1];
    case 'UNIT':
    case 'UNITS':
    case 'TIMES':
    case '1006':
    case '10000':
      return ['units', 1];
    default:
      return ['gb', 1];
  }
}

function tidyOffer(raw: string): string {
  let name = raw.trim();
  for (const suffix of ['. Prepaid', '. Postpaid', ' - Prepaid', ' - Postpaid']) {
    if (name.length > suffix.length && name.toLowerCase().endsWith(suffix.toLowerCase())) {
      name = name.slice(0, name.length - suffix.length);
    }
  }
  return name.replace(/\.+$/, '').trim();
}

function tidyLabel(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((w) => {
      if (w.length > 2 && /[A-Z]/.test(w) && !/[a-z]/.test(w)) {
        return w[0] + w.slice(1).toLowerCase();
      }
      return w;
    })
    .join(' ');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isMainQuota(detail: any): boolean {
  const origin = shallowText(detail, ['originType']);
  if (origin) {
    const low = origin.toLowerCase();
    return low.includes('main quota') || low.includes('main bundle');
  }
  const code = shallowText(detail, ['itemCode']);
  return Boolean(code && code.includes('_Primary_'));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isMobileData(group: any): boolean {
  const t = shallowText(group, ['freeUnitType']);
  return Boolean(t && t.toUpperCase().includes('MOBILE_INTERNET'));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function offeringSpeed(offering: any): WeMainOffering['speed'] {
  const props = Array.isArray(offering?.property) ? offering.property : null;
  if (!props) return null;
  const rate = (id: string): number | null => {
    const found = props.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (p: any) => jsonText(p?.id)?.toLowerCase() === id.toLowerCase(),
    );
    const val = jsonNum(found?.value);
    return val !== null && val > 0 ? Math.round(val) : null;
  };
  const down = rate('C_O_DOWNLOAD_RATE_NORMAL');
  if (down === null) return null;
  return {
    down_kbps: down,
    up_kbps: rate('C_O_UPLOAD_RATE_NORMAL'),
    throttled_kbps: rate('C_O_DOWNLOAD_RATE_DEGRADE'),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseWeMainOffering(v: any): WeMainOffering | null {
  const list = Array.isArray(v?.body?.offeringList) ? v.body.offeringList : null;
  if (!list || list.length === 0) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const flagged = list.find((o: any) => jsonTruthy(o?.main));
  const id =
    (flagged && (jsonText(flagged.mainOfferingId) ?? jsonText(flagged.offerId))) ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    list.map((o: any) => jsonText(o?.mainOfferingId)).find((x: string | null) => Boolean(x)) ??
    null;
  if (!id) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const main = flagged ?? list.find((o: any) => jsonText(o?.offerId) === id);
  return {
    id,
    name: shallowText(main, ['offerEnName', 'offeringName', 'offerArName']),
    nameAr: arabicOnly(shallowText(main, ['offerArName'])),
    speed: main ? offeringSpeed(main) : null,
    subscribedAt: main ? epochMs(main.subscriptionDate) : null,
    renewsAt: main ? epochMs(main.renewalDate) : null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseWeRenewalPrice(v: any): number | null {
  const list = Array.isArray(v?.body?.offeringList) ? v.body.offeringList : null;
  if (!list) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const isOneTime = (o: any) =>
    Array.isArray(o?.property) &&
    o.property.some(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (p: any) => jsonText(p?.id) === 'C_O_One_Time_Quota' && jsonText(p?.value) === 'Y',
    );
  let total = 0;
  for (const o of list) {
    if (
      (jsonTruthy(o?.main) || jsonTruthy(o?.addOn)) &&
      o?.renewable !== false &&
      !isOneTime(o)
    ) {
      const price = jsonNum(o?.price);
      if (price && price > 0) total += price;
    }
  }
  return total > 0 ? egp(total) : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseWeFreeUnits(v: any): RawKlueBundle[] {
  const out: RawKlueBundle[] = [];
  const groups = Array.isArray(v?.body) ? v.body : [];

  for (const group of groups) {
    const details = Array.isArray(group?.freeUnitBeanDetailList)
      ? group.freeUnitBeanDetailList
      : [];
    for (const detail of details) {
      const totalRaw = jsonNum(detail?.initialAmount);
      const remRaw = jsonNum(detail?.currentAmount);
      if (totalRaw === null || remRaw === null) continue;

      const unitLabel =
        shallowText(detail, ['measureUnitName', 'measureUnit', 'unitName']) ??
        shallowText(group, ['measureUnit']) ??
        '';
      const [unit, factor] = unitOf(unitLabel);

      const rawName =
        shallowText(detail, ['offeringName', 'freeUnitTypeName', 'freeUnitName']) ??
        (!isMainQuota(detail) && shallowText(detail, ['originType'])
          ? tidyLabel(shallowText(detail, ['originType'])!)
          : null) ??
        shallowText(group, ['offeringName', 'freeUnitTypeName', 'freeUnitName', 'freeUnitType']);

      const name = rawName
        ? tidyOffer(rawName)
        : out.length === 0
          ? 'Home internet'
          : 'Add-on';

      let kind: BundleKind;
      if (unit === 'minutes') kind = 'minutes';
      else if (unit === 'sms') kind = 'sms';
      else if (unit === 'units') kind = 'other';
      else if (isMainQuota(detail) || isMobileData(group)) kind = 'data';
      else kind = 'addon';

      const startsAt = epochMs(detail?.effectiveTime);
      const expiresAt = epochMs(detail?.expireTime);

      const same = out.find((b) => b.name === name && b.unit === unit && b.kind === kind);
      if (same) {
        same.total += totalRaw * factor;
        same.remaining += remRaw * factor;
        if (startsAt && (!same.starts_at || startsAt > same.starts_at)) same.starts_at = startsAt;
        if (expiresAt && (!same.expires_at || expiresAt > same.expires_at)) same.expires_at = expiresAt;
        continue;
      }

      out.push({
        key: '',
        kind,
        name,
        name_ar: null,
        unit,
        total: totalRaw * factor,
        remaining: remRaw * factor,
        starts_at: startsAt,
        expires_at: expiresAt,
        state: 'active',
        settle_by: null,
        parts: [],
      });
    }
  }

  orderBundles(out);
  if (!out.some((b) => b.kind === 'data') && out.length > 0 && (out[0].unit === 'gb' || out[0].unit === 'mb')) {
    out[0].kind = 'data';
  }
  assignKeys(out);
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildWeUsage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  units: any,
  pkg: WeMainOffering | null,
  balanceEgp: number | null,
  ownerName: string | null,
): RawKlueUsage {
  const bundles = parseWeFreeUnits(units);
  const groups = Array.isArray(units?.body) ? units.body : [];
  const hasQuota = groups.some(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (g: any) =>
      Array.isArray(g?.freeUnitBeanDetailList) &&
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      g.freeUnitBeanDetailList.some((d: any) => isMainQuota(d)),
  );
  if (hasQuota) {
    const quota = bundles.find((b) => b.kind === 'data');
    if (quota && pkg?.nameAr) quota.name_ar = pkg.nameAr;
  }
  const first = bundles[0];
  if (!first) {
    throw new CarrierFetchError('unexpected', 'WE returned no quota for this line');
  }
  const quota = hasQuota ? bundles.find((b) => b.kind === 'data') ?? null : null;
  return {
    owner_name: ownerName,
    package_name: quota?.name ?? pkg?.name ?? first.name,
    package_name_ar: pkg?.nameAr ?? null,
    balance_egp: balanceEgp,
    owed_egp: null,
    renewal_egp: null,
    subscribed_at: quota?.starts_at ?? pkg?.subscribedAt ?? first.starts_at ?? null,
    renews_at: quota?.expires_at ?? pkg?.renewsAt ?? first.expires_at ?? null,
    bundles,
    fetched_at: new Date().toISOString(),
    info: {},
    payments: null,
    consumption: null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseWeRecharges(v: any): RawKlueUsage['payments'] {
  if (!retOk(v)) return null;
  const list = Array.isArray(v?.body?.rechargeList) ? v.body.rechargeList : null;
  if (!list) return null;
  const out: NonNullable<RawKlueUsage['payments']> = [];
  for (const r of list) {
    const at = epochMs(r?.tradeTime);
    const amt = jsonNum(r?.rechargeAmount);
    if (!at || amt === null) continue;
    const rawMethod = jsonText(r?.rechargeMethod);
    const method =
      rawMethod === '0'
        ? 'Voucher'
        : rawMethod === '1'
          ? 'Cash'
          : rawMethod === '2'
            ? 'EVC'
            : rawMethod === '3'
              ? 'Cash rollback'
              : rawMethod;
    const bal = jsonNum(r?.newBalanceAmount);
    out.push({
      at,
      amount_egp: egp(amt),
      method,
      reference: jsonText(r?.transId),
      balance_after: bal !== null ? egp(bal) : null,
    });
  }
  out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseWeAssociatedLines(v: any): WeAssociatedLine[] {
  const list = Array.isArray(v?.body?.AssociatedNumbers) ? v.body.AssociatedNumbers : [];
  const out: WeAssociatedLine[] = [];
  for (const l of list) {
    const servNumber = jsonText(l?.servNumber);
    const subscriberId = jsonText(l?.subscriberId);
    if (!servNumber || !subscriberId) continue;
    const isFbb = servNumber.slice(0, 3).toLowerCase() === 'fbb';
    const digits = onlyDigits(servNumber);
    const bare = digits.replace(/^0+/, '');
    const line: LineType = isFbb
      ? 'landline'
      : bare.length === 10 && bare.startsWith('1')
        ? 'mobile'
        : 'voice';
    try {
      const normalized = normalizeEgyptianNumber(digits, line);
      out.push({ subscriberId, servNumber, line, number: normalized });
    } catch {
      // skip unparseable
    }
  }
  return out;
}

/** Depth-first, case-insensitive key lookup (port of klue-core `json::find_key`). */
function findKeyDeep(v: unknown, key: string, depth = 0): string | null {
  if (depth > 6 || v === null || typeof v !== 'object') return null;
  if (Array.isArray(v)) {
    for (const item of v) {
      const hit = findKeyDeep(item, key, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = v as Record<string, unknown>;
  const lower = key.toLowerCase();
  for (const [k, val] of Object.entries(obj)) {
    if (k.toLowerCase() === lower) {
      const t = jsonText(val);
      if (t) return t;
    }
  }
  for (const val of Object.values(obj)) {
    const hit = findKeyDeep(val, key, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** First non-empty string under any of `keys` (earlier keys win), like klue-core `find_text`. */
function findTextDeep(v: unknown, keys: string[]): string | null {
  for (const k of keys) {
    const hit = findKeyDeep(v, k);
    if (hit) return hit;
  }
  return null;
}

/**
 * Same candidate order as klue-core `we::owner_name`: customer.custName/customerName/name,
 * then first/middle/last name anywhere, then any custName/customerName/acctName/
 * accountName/subscriberName/userName anywhere in the sign-in body.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function findOwnerName(body: any, number: string): string | null {
  const first = findTextDeep(body, ['firstName']);
  const middle = findTextDeep(body, ['middleName']);
  const last = findTextDeep(body, ['lastName']);
  const joined = first ? [first, middle, last].filter(Boolean).join(' ') : null;

  const candidates = [
    findTextDeep(body?.customer, ['custName', 'customerName', 'name']),
    joined,
    findTextDeep(body, [
      'custName',
      'customerName',
      'acctName',
      'accountName',
      'subscriberName',
      'userName',
    ]),
  ];

  const numDigits = onlyDigits(number);
  for (const cand of candidates) {
    if (!cand) continue;
    if (onlyDigits(cand) === numDigits && !/[a-zA-Z\u0600-\u06FF]/.test(cand)) continue;
    const t = tidyName(cand);
    if (t) return t;
  }
  return null;
}

async function openWeSession(
  signIn: string,
  password: string,
  ctx: CarrierFetchContext,
): Promise<{ session: KeptWeSession; reused: boolean }> {
  const number = normalizeEgyptianNumber(signIn, 'landline');
  const existing = keptSessions.get(number);
  if (
    existing &&
    existing.password === password &&
    Date.now() - existing.openedAt < KEEP_FOR_MS
  ) {
    return { session: existing, reused: true };
  }

  const fbbId = `FBB${number.slice(1)}`;
  const http = new CarrierHttpSession('chrome', 30000);

  // Warm up cookies like my.te.eg
  try {
    await http.request(PORTAL, { method: 'GET' });
  } catch {
    // non-fatal
  }
  try {
    await http.postJson(`${API}/v1/common/querySysParams`, {}, apiHeaders(), 'WE sysParams');
  } catch {
    // non-fatal
  }

  // Captcha challenge with ONNX auto-solver (up to 1 + 8 rerolls) -> interactive human fallback
  const requestChallenge = async (): Promise<{ token: string; image: Buffer | null }> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const capRes: any = await http.postJson(
      CAPTCHA_URL,
      { merchantName: 'E-Care', serviceName: 'Login', identifier: number },
      { ...corsHeaders(), 'Accept-Language': 'en-US,en;q=0.9' },
      'WE captcha',
    );
    const capStatus = jsonText(capRes?.status);
    const token = jsonText(capRes?.token) ?? '';
    if (capStatus?.toLowerCase() === 'blocked' || !token) {
      throw new CarrierFetchError(
        'captcha_blocked',
        new Date(Date.now() + BLOCK_BACKOFF_MS).toISOString(),
      );
    }
    const image =
      jsonTruthy(capRes?.requireInteraction) && typeof capRes?.captcha === 'string'
        ? decodeDataUri(capRes.captcha)
        : null;
    return { token, image };
  };

  let challenge = await requestChallenge();
  let code: string | null = null;

  if (challenge.image && ctx.solveCaptcha) {
    for (let attempt = 0; attempt <= 8; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 600));
        challenge = await requestChallenge();
      }
      if (!challenge.image) {
        code = null;
        break;
      }
      const auto = await ctx.solveCaptcha(challenge.image);
      const cleaned = auto ? cleanCaptchaCode(auto) : '';
      if (cleaned) {
        code = cleaned;
        break;
      }
    }
  }

  if (challenge.image && !code) {
    if (!ctx.askCaptcha) {
      throw new CarrierFetchError('captcha_unsolved');
    }
    const userAnswer = await ctx.askCaptcha(challenge.image);
    const cleaned = userAnswer ? cleanCaptchaCode(userAnswer) : '';
    if (!cleaned) {
      throw new CarrierFetchError('captcha_unsolved');
    }
    code = cleaned;
  }

  const capToken = challenge.token;

  // Authenticate
  const authPayload: Record<string, unknown> = {
    acctId: fbbId,
    password,
    appLocale: 'en-US',
    isSelfcare: 'Y',
    isMobile: 'N',
    imgCacheKey: capToken,
  };
  if (code) authPayload.imgCode = code;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const authRes: any = await http.postJson(
    `${API}/v1/auth/userAuthenticate`,
    authPayload,
    apiHeaders(),
    'WE sign-in',
  );
  if (!retOk(authRes)) {
    throw classifyWeAuthFailure(authRes, code !== null);
  }

  const body = authRes?.body;
  const csrfToken = jsonText(body?.token);
  const subscriberId = jsonText(body?.subscriber?.subscriberId);
  const accountId = jsonText(body?.account?.acctId);
  if (!csrfToken || !subscriberId || !accountId) {
    throw new CarrierFetchError('unexpected', 'WE sign-in response missing session fields');
  }

  const payType = jsonText(body?.subscriber?.paymentType);
  const auth: WeAuthenticated = {
    csrfToken,
    utoken: jsonText(body?.utoken) ?? jsonText(body?.uToken),
    subscriberId,
    accountId,
    ownerName: findOwnerName(body, number),
    payment: payType === '0' ? 'prepaid' : payType === '1' ? 'postpaid' : null,
    status: jsonText(body?.subscriber?.status) === '2' ? 'Active' : null,
  };

  const session: KeptWeSession = {
    http,
    number,
    fbbId,
    auth,
    password,
    openedAt: Date.now(),
    away: false,
    busy: Promise.resolve(),
  };

  // Prune expired sessions
  const now = Date.now();
  for (const [k, s] of keptSessions.entries()) {
    if (now - s.openedAt >= KEEP_FOR_MS) keptSessions.delete(k);
  }
  keptSessions.set(number, session);
  return { session, reused: false };
}

async function queryBalance(
  http: CarrierHttpSession,
  headers: Record<string, string>,
  accountId: string,
): Promise<number | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v: any = await http.postJson(
      `${API}/cbs/ar/queryBalance`,
      { acctId: accountId },
      headers,
      'WE balance',
    );
    if (!retOk(v)) return null;
    const raw = jsonNum(v?.body?.balanceInfo?.[0]?.totalAmount);
    return raw !== null ? egp(raw) : null;
  } catch {
    return null;
  }
}

async function querySubscriberPlan(
  http: CarrierHttpSession,
  headers: Record<string, string>,
  subscriberId: string,
): Promise<{ plan: string | null; since: string | null }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v: any = await http.postJson(
      `${API}/cz/v1/customer/querySubscribers`,
      { subscriberId, startNum: 0, pageSize: 10 },
      headers,
      'WE subscribers',
    );
    const list = Array.isArray(v?.body?.subscriberList) ? v.body.subscriberList : [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const found = list.find((s: any) => jsonText(s?.subscriberId) === subscriberId) ?? list[0];
    return {
      plan: jsonText(found?.primaryOfferingName),
      since: epochMs(found?.activeDate),
    };
  } catch {
    return { plan: null, since: null };
  }
}

async function queryRecharges(
  http: CarrierHttpSession,
  headers: Record<string, string>,
  subscriberId: string,
): Promise<RawKlueUsage['payments']> {
  const now = Date.now();
  for (const days of [90, 30]) {
    try {
      const v = await http.postJson(
        `${API}/cbs/ar/queryRechargeLogCz`,
        {
          subscriberId,
          startTime: now - days * 86_400_000,
          endTime: now,
          startNum: 0,
          pageSize: 20,
          channelIds: RECHARGE_CHANNELS,
        },
        headers,
        'WE recharges',
      );
      const parsed = parseWeRecharges(v);
      if (parsed !== null) return parsed;
    } catch {
      // try 30 days
    }
  }
  return null;
}

async function readOwnFbb(session: KeptWeSession): Promise<RawKlueUsage> {
  if (session.away) {
    session.away = false;
    try {
      await session.http.postJson(
        `${API}/v1/account/switchAccount`,
        { subsId: session.auth.subscriberId, servNumber: session.fbbId, channel: '702' },
        apiHeaders(session.auth.csrfToken, session.auth.utoken),
        'WE switch back',
      );
    } catch {
      // ignore
    }
  }

  const headers = apiHeaders(session.auth.csrfToken);
  const balanceEgp = await queryBalance(session.http, headers, session.auth.accountId);

  const offers = await session.http.postJson(
    `${API}/cz/v1/auth/getSubscribedOfferings`,
    { msisdn: session.fbbId, numberServiceType: 'FBB' },
    headers,
    'WE offerings',
  );
  if (!retOk(offers)) throw carrierError(offers, 'offerings');
  const pkg = parseWeMainOffering(offers);
  if (!pkg) throw new CarrierFetchError('unexpected', 'WE offerings missing mainOfferingId');

  const units = await session.http.postJson(
    `${API}/cz/cbs/bb/queryFreeUnit`,
    { subscriberId: session.auth.subscriberId, mainOfferId: pkg.id },
    headers,
    'WE quota',
  );
  if (!retOk(units)) throw carrierError(units, 'quota');

  const usage = buildWeUsage(units, pkg, balanceEgp, session.auth.ownerName);
  usage.renewal_egp = parseWeRenewalPrice(offers);
  const { plan, since } = await querySubscriberPlan(session.http, headers, session.auth.subscriberId);
  usage.info = {
    plan,
    plan_ar: null,
    speed: pkg.speed,
    payment: session.auth.payment,
    status: session.auth.status,
    number: session.number,
    since,
    valid_until: null,
  };
  usage.payments = await queryRecharges(session.http, headers, session.auth.subscriberId);
  return usage;
}

async function readSwitchedLine(
  session: KeptWeSession,
  targetLine: WeAssociatedLine,
): Promise<RawKlueUsage> {
  session.away = true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sw: any = await session.http.postJson(
    `${API}/v1/account/switchAccount`,
    { subsId: session.auth.subscriberId, servNumber: targetLine.servNumber, channel: '702' },
    apiHeaders(session.auth.csrfToken, session.auth.utoken),
    'WE switchAccount',
  );
  if (!retOk(sw)) throw carrierError(sw, 'switch');

  const switched = sw?.body;
  const token = jsonText(switched?.token);
  if (!token) throw new CarrierFetchError('unexpected', 'WE switchAccount missing token');

  const subscriber = switched?.subscriber;
  const subscriberId = jsonText(subscriber?.subscriberId) ?? targetLine.subscriberId;
  const headers = apiHeaders(token);
  const acctId = jsonText(switched?.account?.acctId);
  const balanceEgp = acctId ? await queryBalance(session.http, headers, acctId) : null;

  const serviceType =
    targetLine.line === 'voice' ? 'FV' : targetLine.line === 'mobile' ? 'mobile' : 'FBB';
  const offers = await session.http.postJson(
    `${API}/cz/v1/auth/getSubscribedOfferings`,
    { msisdn: targetLine.servNumber, numberServiceType: serviceType, groupId: '' },
    headers,
    'WE offerings',
  );
  const main = retOk(offers) ? parseWeMainOffering(offers) : null;

  const unitReq: Record<string, unknown> = { subscriberId, needQueryPoint: true };
  if (main) unitReq.mainOfferId = main.id;
  const units = await session.http.postJson(
    `${API}/cz/cbs/bb/queryFreeUnit`,
    unitReq,
    headers,
    'WE units',
  );
  if (!retOk(units)) throw carrierError(units, 'units');

  const bundles = parseWeFreeUnits(units);
  const first = bundles[0] ?? null;
  const packageName =
    targetLine.line === 'mobile'
      ? first?.name ?? null
      : main?.name ?? first?.name ?? null;
  const packageNameAr = targetLine.line === 'mobile' ? null : main?.nameAr ?? null;

  const { plan: product, since } = await querySubscriberPlan(session.http, headers, subscriberId);
  const payType = jsonText(subscriber?.paymentType);

  return {
    owner_name: session.auth.ownerName,
    package_name: packageName,
    package_name_ar: packageNameAr,
    balance_egp: balanceEgp,
    owed_egp: null,
    renewal_egp: retOk(offers) ? parseWeRenewalPrice(offers) : null,
    subscribed_at: first?.starts_at ?? main?.subscribedAt ?? null,
    renews_at: first?.expires_at ?? main?.renewsAt ?? null,
    bundles,
    fetched_at: new Date().toISOString(),
    info: {
      plan: targetLine.line === 'mobile' ? main?.name ?? product : product,
      plan_ar: targetLine.line === 'mobile' ? main?.nameAr ?? null : null,
      speed: null,
      payment: payType === '0' ? 'prepaid' : payType === '1' ? 'postpaid' : null,
      status: jsonText(subscriber?.status) === '2' ? 'Active' : null,
      number: targetLine.number,
      since,
      valid_until: null,
    },
    payments: await queryRecharges(session.http, headers, subscriberId),
    consumption: null,
  };
}

export async function fetchWeLine(
  lineType: LineType,
  signInNumber: string,
  targetNumber: string | null,
  password: string,
  ctx: CarrierFetchContext,
): Promise<RawKlueUsage> {
  const runOnce = async (forceFresh: boolean): Promise<{ usage: RawKlueUsage; reused: boolean }> => {
    if (forceFresh) {
      try {
        keptSessions.delete(normalizeEgyptianNumber(signInNumber, 'landline'));
      } catch {
        // ignore
      }
    }
    const { session, reused } = await openWeSession(signInNumber, password, ctx);
    let usage!: RawKlueUsage;
    const task = session.busy.then(async () => {
      if (lineType === 'landline' && (!targetNumber || targetNumber === session.number)) {
        usage = await readOwnFbb(session);
        return;
      }
      const linesRes = await session.http.postJson(
        `${API}/v1/account/getAssociatedLines`,
        { subscriberId: session.auth.subscriberId, serviceNumber: session.fbbId },
        apiHeaders(session.auth.csrfToken, session.auth.utoken),
        'WE associated lines',
      );
      if (!retOk(linesRes)) throw carrierError(linesRes, 'lines');
      const assoc = parseWeAssociatedLines(linesRes);
      const found = assoc.find(
        (l) => l.line === lineType && (!targetNumber || l.number === targetNumber),
      );
      if (!found) throw new CarrierFetchError('no_line', lineType);
      usage =
        found.subscriberId === session.auth.subscriberId
          ? await readOwnFbb(session)
          : await readSwitchedLine(session, found);
    });
    session.busy = task.catch(() => undefined);
    await task;
    return { usage, reused };
  };

  try {
    const res = await runOnce(false);
    return res.usage;
  } catch (err) {
    if (
      err instanceof CarrierFetchError &&
      (err.type === 'carrier' || err.type === 'unexpected') &&
      keptSessions.has(onlyDigits(signInNumber).startsWith('0') ? onlyDigits(signInNumber) : `0${onlyDigits(signInNumber)}`)
    ) {
      const retry = await runOnce(true);
      return retry.usage;
    }
    throw err;
  }
}

/**
 * Discovers all sibling lines on the same My WE account (Home Internet, WE Ardy Landline, WE Mobile)
 * reusing the kept session opened during verification.
 */
export async function discoverWeOtherLines(
  excludeLine: LineType,
  signInNumber: string,
  excludeNumber: string,
  password: string,
  ctx: CarrierFetchContext,
): Promise<Array<{ lineType: LineType; number: string; usage: RawKlueUsage }>> {
  try {
    const { session } = await openWeSession(signInNumber, password, ctx);
    const results: Array<{ lineType: LineType; number: string; usage: RawKlueUsage }> = [];
    const task = session.busy.then(async () => {
      const linesRes = await session.http.postJson(
        `${API}/v1/account/getAssociatedLines`,
        { subscriberId: session.auth.subscriberId, serviceNumber: session.fbbId },
        apiHeaders(session.auth.csrfToken, session.auth.utoken),
        'WE associated lines',
      );
      if (!retOk(linesRes)) return;
      const assoc = parseWeAssociatedLines(linesRes);
      for (const other of assoc) {
        if (other.line === excludeLine && other.number === excludeNumber) continue;
        try {
          const usage =
            other.subscriberId === session.auth.subscriberId
              ? await readOwnFbb(session)
              : await readSwitchedLine(session, other);
          results.push({ lineType: other.line, number: other.number, usage });
        } catch {
          // skip unreadable sibling line
        }
      }
    });
    session.busy = task.catch(() => undefined);
    await task;
    return results;
  } catch {
    return [];
  }
}
