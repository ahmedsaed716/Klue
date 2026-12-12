import type { BundleKind, LineType, Unit } from '../../../shared/types.js';
import type { RawKlueBundle, RawKlueUsage } from '../../normalizer.js';
import { CarrierFetchError, CarrierHttpSession } from '../http.js';
import {
  assignKeys,
  cairoLocalToIso,
  type CarrierFetchContext,
  isoDatetime,
  jsonNum,
  jsonText,
  jsonTruthy,
  normalizeEgyptianNumber,
  orderBundles,
  tidyName,
} from './helpers.js';

const SERVICES = 'https://services.orange.eg';
const BACKEND = 'https://backend.orange.eg';
const APP_VERSION = '10.4.3';
const OS_VERSION = '14';
const CHANNEL_NAME = 'MobinilAndMe';
const CHANNEL_PASSWORD = 'ig3yh*mk5l42@oj7QAR8yF';
const BLOCK_BACKOFF_MS = 30 * 60 * 1000;
const TOKEN_MARGIN_SEC = 60;
const GIB = 1024 * 1024 * 1024;

interface OrangeSession {
  password: string;
  access: string;
  refresh: string | null;
  expiresSec: number;
  userId: string | null;
  ownerName: string | null;
}

interface OrangeReading {
  name: string;
  kind: BundleKind;
  remaining: number | null;
  total: number | null;
  unit: string | null;
  totalUnit: string | null;
  used: number | null;
  ends: string | null;
  inactive: boolean;
}

const sessions = new Map<string, OrangeSession>();
let orangeBlockedUntil: number | null = null;

function orangeHeaders(token?: string | null, langHeader = false): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json; charset=UTF-8',
    appversion: APP_VERSION,
    osversion: OS_VERSION,
    isandroid: 'true',
    iseasylogin: 'false',
  };
  if (token) h.token = token;
  if (langHeader) h.lang = 'en';
  return h;
}

function channelObj() {
  return { ChannelName: CHANNEL_NAME, Password: CHANNEL_PASSWORD };
}

function isFirewallPage(text: string): boolean {
  return (
    text.includes('<title>Request Rejected</title>') ||
    text.includes('The requested URL was rejected')
  );
}

class TokenRefusedError extends Error {}

async function orangePost(
  http: CarrierHttpSession,
  url: string,
  bodyObj: Record<string, unknown>,
  headers: Record<string, string>,
  what: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const res = await http.request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(bodyObj),
  });
  if (isFirewallPage(res.text)) {
    const until = Date.now() + BLOCK_BACKOFF_MS;
    orangeBlockedUntil = until;
    throw new CarrierFetchError('captcha_blocked', new Date(until).toISOString());
  }
  if (res.status === 401) {
    throw new TokenRefusedError('Orange returned 401');
  }
  try {
    return JSON.parse(res.text);
  } catch {
    throw new CarrierFetchError(
      'unexpected',
      `Orange ${what}: HTTP ${res.status} non-JSON body: ${res.text.slice(0, 120)}`,
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function field(obj: any, keys: string[]): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const entries = Object.entries(obj as Record<string, unknown>);
  for (const key of keys) {
    const low = key.toLowerCase();
    const hit = entries.find(
      ([k, v]) => k.toLowerCase() === low && v !== null && v !== undefined && v !== '',
    );
    if (hit) return hit[1];
  }
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function errorCode(v: any): number | null {
  const n = jsonNum(v?.ErrorCode ?? v?.errorCode);
  return n !== null ? Math.trunc(n) : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function carrierError(v: any, what: string): CarrierFetchError {
  const desc = jsonText(v?.ErrorDescription ?? v?.errorDescription);
  if (desc && desc.toLowerCase() !== 'success') {
    return new CarrierFetchError('carrier', desc);
  }
  return new CarrierFetchError(
    'unexpected',
    `Orange ${what} failed (ErrorCode ${jsonText(v?.ErrorCode ?? v?.errorCode) ?? '?'})`,
  );
}

function tokenExpiry(token: string): number {
  const part = token.split('.')[1];
  if (part) {
    try {
      const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
      const exp = jsonNum(claims?.exp);
      if (exp && exp > 0) return Math.trunc(exp);
    } catch {
      // fallback
    }
  }
  return Math.floor(Date.now() / 1000) + 14 * 60;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function personName(v: any): string | null {
  const full = [jsonText(v?.FirstName), jsonText(v?.LastName)].filter(Boolean).join(' ');
  return tidyName(full);
}

export function parseOrangeDate(v: unknown): string | null {
  const s = jsonText(v);
  if (!s) return null;

  const dotNet = s.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/);
  if (dotNet) {
    const ms = Number(dotNet[1]);
    return ms > 0 ? new Date(ms).toISOString() : null;
  }

  if (/^\d{14}$/.test(s)) {
    return cairoLocalToIso(
      Number(s.slice(0, 4)),
      Number(s.slice(4, 6)),
      Number(s.slice(6, 8)),
      Number(s.slice(8, 10)),
      Number(s.slice(10, 12)),
      Number(s.slice(12, 14)),
    );
  }
  if (/^\d{8}$/.test(s)) {
    return cairoLocalToIso(
      Number(s.slice(0, 4)),
      Number(s.slice(4, 6)),
      Number(s.slice(6, 8)),
      23,
      59,
      59,
    );
  }
  if (s.includes('/')) {
    const dmyTime = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (dmyTime) {
      return cairoLocalToIso(
        Number(dmyTime[3]),
        Number(dmyTime[2]),
        Number(dmyTime[1]),
        Number(dmyTime[4]),
        Number(dmyTime[5]),
        Number(dmyTime[6] ?? 0),
      );
    }
    const dayOnly = s.split(/\s+/)[0].match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (dayOnly) {
      const a = Number(dayOnly[1]);
      const b = Number(dayOnly[2]);
      const y = Number(dayOnly[3]);
      // Prefer dd/mm/yyyy; fall back to mm/dd/yyyy if b > 12
      const [day, month] = b > 12 ? [b, a] : [a, b];
      return cairoLocalToIso(y, month, day, 23, 59, 59);
    }
  }
  return isoDatetime(s);
}

function unitOf(label: string): [Unit, number] {
  switch (label.trim().toLowerCase()) {
    case 'bytes':
    case 'byte':
    case 'b':
      return ['gb', 1 / GIB];
    case 'kb':
    case 'kbs':
    case 'kilobyte':
    case 'kilobytes':
      return ['mb', 1 / 1024];
    case 'mb':
    case 'mbs':
    case 'mega':
    case 'megabyte':
    case 'megabytes':
      return ['mb', 1];
    case 'gb':
    case 'gbs':
    case 'giga':
    case 'gigabyte':
    case 'gigabytes':
      return ['gb', 1];
    case 'min':
    case 'mins':
    case 'minute':
    case 'minutes':
      return ['minutes', 1];
    case 'sec':
    case 'secs':
    case 'second':
    case 'seconds':
      return ['minutes', 1 / 60];
    case 'sms':
    case 'message':
    case 'messages':
      return ['sms', 1];
    case 'egp':
    case 'le':
    case 'l.e':
    case 'pound':
    case 'pounds':
      return ['egp', 1];
    default:
      return ['units', 1];
  }
}

function convertUnit(amount: number, from: Unit, to: Unit): number | null {
  if (from === to) return amount;
  if (from === 'mb' && to === 'gb') return amount / 1024;
  if (from === 'gb' && to === 'mb') return amount * 1024;
  return null;
}

function sizeInName(name: string): [number, string] | null {
  const matches = Array.from(
    name.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(GB|MB|KB|Units?|Minutes|Mins?|SMS)s?\b/gi),
  );
  const last = matches.at(-1);
  if (!last) return null;
  const val = Number(last[1].replace(/,/g, ''));
  return Number.isFinite(val) ? [val, last[2]] : null;
}

function readingToBundle(r: OrangeReading): RawKlueBundle | null {
  const named = sizeInName(r.name);
  const label = r.unit ?? r.totalUnit ?? named?.[1] ?? '';
  const [unit, factor] = unitOf(label);
  const rem = r.remaining !== null ? r.remaining * factor : null;
  const used = r.used !== null ? r.used * factor : null;

  let fromApi: number | null = null;
  if (r.total !== null && r.total > 0) {
    const [from, f] = unitOf(r.totalUnit ?? label);
    fromApi = convertUnit(r.total * f, from, unit);
  }
  const fromUsage =
    rem !== null && used !== null && rem >= 0 && used >= 0 && rem + used > 0 ? rem + used : null;
  let fromNamed: number | null = null;
  if (named) {
    const [from, f] = unitOf(named[1]);
    fromNamed = convertUnit(named[0] * f, from, unit);
  }

  const remaining = Math.max(0, rem ?? 0);
  const total = Math.max(remaining, fromApi ?? fromUsage ?? fromNamed ?? remaining);
  if (total <= 0) return null;

  const kind: BundleKind =
    unit === 'gb' || unit === 'mb'
      ? r.kind
      : unit === 'minutes'
        ? 'minutes'
        : unit === 'sms'
          ? 'sms'
          : 'other';

  return {
    key: '',
    kind,
    name: r.name.replace(/\s+/g, ' ').trim(),
    name_ar: null,
    unit,
    total,
    remaining,
    starts_at: null,
    expires_at: r.ends,
    state: r.inactive ? 'inactive' : 'active',
    settle_by: null,
    parts: [],
  };
}

function nameKey(name: string): string {
  let depth = 0;
  let out = '';
  for (const ch of name.toLowerCase()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[a-z0-9\u0600-\u06FF]/.test(ch)) out += ch;
  }
  return out;
}

function mergeReadings(sources: OrangeReading[][]): RawKlueBundle[] {
  const merged: RawKlueBundle[] = [];
  for (const source of sources) {
    const have = new Map<string, number>();
    for (const b of merged) {
      const k = nameKey(b.name);
      have.set(k, (have.get(k) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const r of source) {
      const bundle = readingToBundle(r);
      if (!bundle) continue;
      const k = nameKey(bundle.name);
      const count = (seen.get(k) ?? 0) + 1;
      seen.set(k, count);
      if (count > (have.get(k) ?? 0)) {
        merged.push(bundle);
      }
    }
  }
  return merged;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function dashboardItems(items: any, kind: BundleKind): OrangeReading[] {
  if (!Array.isArray(items)) return [];
  const out: OrangeReading[] = [];
  for (const u of items) {
    const name = jsonText(field(u, ['unitTitle', 'bucketName']));
    if (!name) continue;
    const total = [jsonNum(field(u, ['bucketSize'])), jsonNum(field(u, ['totalSize']))].find(
      (x) => x !== null && x > 0,
    ) ?? null;
    out.push({
      name,
      kind,
      remaining: jsonNum(field(u, ['remainingSize'])),
      total,
      unit: jsonText(field(u, ['sizeUnit', 'unityType'])),
      totalUnit: null,
      used: jsonNum(field(u, ['consumedSize'])),
      ends:
        parseOrangeDate(field(u, ['expiryDate'])) ??
        parseOrangeDate(field(u, ['renewalDate'])),
      inactive: false,
    });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function activatedBuckets(v: any): OrangeReading[] {
  if (!v || typeof v !== 'object') return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const one = (x: any, kind: BundleKind): OrangeReading | null => {
    const name = jsonText(field(x, ['bucketName']));
    if (!name) return null;
    return {
      name,
      kind,
      remaining: jsonNum(field(x, ['remainingSize'])),
      total: jsonNum(field(x, ['bucketSize'])),
      unit: jsonText(field(x, ['sizeUnit'])),
      totalUnit: null,
      used: null,
      ends:
        parseOrangeDate(field(x, ['expiryDate'])) ??
        parseOrangeDate(field(x, ['renewalDate'])),
      inactive: false,
    };
  };

  const out: OrangeReading[] = [];
  const main = field(v, ['mainBucket']);
  const mainReading = one(main, 'data');
  if (mainReading) {
    const rnr =
      jsonTruthy(field(main, ['isRnR'])) || jsonTruthy(field(main, ['isRechargeAndRenew']));
    mainReading.inactive = rnr && field(main, ['remainingSize']) === null;
    out.push(mainReading);
  }
  const lists = ['addOnBuckets', 'extensionBuckets', 'bonusBuckets', 'kartElKebirBuckets'];
  for (const key of lists) {
    const arr = field(v, [key]);
    if (Array.isArray(arr)) {
      for (const item of arr) {
        const r = one(item, 'addon');
        if (r) out.push(r);
      }
    }
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extraUnits(x: any, label: string): OrangeReading[] {
  if (!x || field(x, ['remainingSize']) === null) return [];
  const count = jsonText(field(x, ['countOfExtraUnits']));
  const name = count && count !== '0' ? `${label} (x${count})` : label;
  return [
    {
      name,
      kind: 'addon',
      remaining: jsonNum(field(x, ['remainingSize'])),
      total: null,
      unit: jsonText(field(x, ['remainingSizeUnit', 'unityType'])),
      totalUnit: null,
      used: null,
      ends: parseOrangeDate(field(x, ['expiryDate'])),
      inactive: false,
    },
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wcfUnits(v: any): OrangeReading[] {
  const root = v?.GetConsumptionResult ?? v;
  const arr = Array.isArray(root?.Units) ? root.Units : [];
  const out: OrangeReading[] = [];
  for (const u of arr) {
    const name = jsonText(field(u, ['Name', 'Title']));
    if (!name) continue;
    out.push({
      name,
      kind: 'data',
      remaining: jsonNum(field(u, ['Remaining'])),
      total: jsonNum(field(u, ['TotalSize'])),
      unit: jsonText(field(u, ['UOMString'])),
      totalUnit: null,
      used: jsonNum(field(u, ['Usage'])),
      ends: parseOrangeDate(field(u, ['ExpiryDate'])),
      inactive: false,
    });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wcfBuckets(v: any): OrangeReading[] {
  const root = v?.GetCurrentActiveBucketsResult ?? v;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const one = (b: any, kind: BundleKind): OrangeReading | null => {
    const name = jsonText(field(b, ['BucketName', 'Name', 'BucketCategoryName']));
    if (!name) return null;
    return {
      name,
      kind,
      remaining: jsonNum(field(b, ['RemainingValue', 'Remaining'])),
      total: jsonNum(field(b, ['BucketSize', 'BucketSizeValue'])),
      unit: jsonText(field(b, ['RemainingValueUnit', 'RemainingUnit', 'BucketSizeUnit'])),
      totalUnit: jsonText(field(b, ['BucketSizeUnit'])),
      used: jsonNum(field(b, ['BucketUsage'])),
      ends:
        parseOrangeDate(field(b, ['ExpiryDate'])) ??
        parseOrangeDate(field(b, ['Validity'])) ??
        parseOrangeDate(field(b, ['RenewalDate'])),
      inactive: false,
    };
  };
  const out: OrangeReading[] = [];
  const listed = field(root, ['Buckets']);
  if (Array.isArray(listed)) {
    for (const b of listed) {
      const r = one(b, 'data');
      if (r) out.push(r);
    }
  }
  const go = field(root, ['GoBucket']);
  if (go && typeof go === 'object') {
    const r = one(go, 'data');
    if (r) out.push(r);
  }
  const passes = field(root, ['GoPasses']);
  if (Array.isArray(passes)) {
    for (const b of passes) {
      const r = one(b, 'addon');
      if (r) out.push(r);
    }
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseOrangeDslUsage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  v: any,
  landline: { number: string; ownerName: string | null; status: string | null },
  accountName: string | null,
): RawKlueUsage {
  const code = errorCode(v);
  if (code !== null && code !== 0) throw carrierError(v, 'home internet usage');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const quota = (p: any, kind: BundleKind): RawKlueBundle | null => {
    const name = jsonText(p?.Name);
    if (!name) return null;
    return readingToBundle({
      name,
      kind,
      remaining: jsonNum(p?.Remaining),
      total: jsonNum(p?.Balance),
      unit: jsonText(p?.RemainingValueUnit) ?? 'bytes',
      totalUnit: null,
      used: jsonNum(p?.Consumed),
      ends: parseOrangeDate(p?.NextRecharge),
      inactive: false,
    });
  };

  const pkg = quota(v?.MainPackage, 'data');
  const addons: RawKlueBundle[] = [];
  for (const key of ['Extensions', 'Compensations', 'DoubleQuota']) {
    const raw = v?.[key];
    const items = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
    for (const item of items) {
      const b = quota(item, 'addon');
      if (b && b.remaining > 0) addons.push(b);
    }
  }

  const bundles = [...(pkg ? [pkg] : []), ...addons];
  orderBundles(bundles);
  assignKeys(bundles);
  const first = bundles[0];
  if (!first) {
    throw new CarrierFetchError('unexpected', 'Orange returned no quota for this landline');
  }

  const priceMatch = pkg?.name.trim().match(/^home\s+(?:internet|dsl)\s+(\d+(?:\.\d+)?)$/i);
  const renewalEgp = priceMatch && Number(priceMatch[1]) > 0 ? Number(priceMatch[1]) : null;

  return {
    owner_name: landline.ownerName ?? accountName,
    package_name: pkg?.name ?? first.name,
    package_name_ar: null,
    balance_egp: null,
    owed_egp: null,
    renewal_egp: renewalEgp,
    bundles,
    subscribed_at: null,
    renews_at: pkg?.expires_at ?? first.expires_at ?? null,
    fetched_at: new Date().toISOString(),
    info: {
      plan: pkg?.name ?? null,
      plan_ar: null,
      speed: null,
      payment: null,
      status: landline.status,
      number: landline.number,
      since: null,
      valid_until: null,
    },
    payments: null,
    consumption: null,
  };
}

async function signInOrange(
  http: CarrierHttpSession,
  dial: string,
  password: string,
): Promise<OrangeSession> {
  const v = await orangePost(
    http,
    `${SERVICES}/SignIn.svc/SignInUser`,
    {
      dialNumber: dial,
      password,
      channel: { ChannelName: CHANNEL_NAME, ChannelPassword: CHANNEL_PASSWORD },
      lang: 'en-US',
      isAndroid: true,
      appVersion: APP_VERSION,
    },
    orangeHeaders(null, false),
    'sign-in',
  );
  const r = v?.SignInUserResult ?? v;
  const code = errorCode(r);
  const access = jsonText(r?.AccessToken);
  if ((code !== null && code !== 0) || !access) {
    const desc = (jsonText(r?.ErrorDescription) ?? '').toLowerCase();
    if (['too many', 'locked', 'exceeded'].some((w) => desc.includes(w))) {
      throw new CarrierFetchError(
        'captcha_blocked',
        new Date(Date.now() + BLOCK_BACKOFF_MS).toISOString(),
      );
    }
    if (
      code === 9 ||
      ['password', 'incorrect', 'invalid', 'wrong', 'not registered', 'not exist', "doesn't exist", 'كلمة'].some((w) =>
        desc.includes(w),
      )
    ) {
      throw new CarrierFetchError('bad_credentials');
    }
    throw carrierError(r, 'sign-in');
  }

  const session: OrangeSession = {
    password,
    access,
    refresh: jsonText(r?.RefreshToken),
    expiresSec: tokenExpiry(access),
    userId: jsonText(r?.UserData?.UserID),
    ownerName: personName(r?.UserData),
  };
  sessions.set(dial, session);
  return session;
}

async function openOrangeSession(
  http: CarrierHttpSession,
  dial: string,
  password: string,
): Promise<{ session: OrangeSession; kept: boolean }> {
  const existing = sessions.get(dial);
  if (existing && existing.password === password) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (existing.expiresSec - TOKEN_MARGIN_SEC > nowSec) {
      return { session: existing, kept: true };
    }
    if (existing.refresh) {
      try {
        const v = await orangePost(
          http,
          `${SERVICES}/APIs/Profile/api/Authentications/RefreshToken`,
          {
            ChannelName: CHANNEL_NAME,
            ChannelPassword: CHANNEL_PASSWORD,
            isBiometric: false,
            channel: channelObj(),
            Dial: dial,
            Password: password,
            lang: 'en',
            IsEasyLogin: false,
          },
          { ...orangeHeaders(null, false), refreshtoken: existing.refresh },
          'token renewal',
        );
        const access = jsonText(v?.AccessToken);
        if (access) {
          const renewed: OrangeSession = {
            password,
            access,
            refresh: jsonText(v?.RefreshToken) ?? existing.refresh,
            expiresSec: tokenExpiry(access),
            userId: jsonText(v?.ProfileInfo?.UserID) ?? existing.userId,
            ownerName: personName(v?.ProfileInfo) ?? existing.ownerName,
          };
          sessions.set(dial, renewed);
          return { session: renewed, kept: true };
        }
      } catch (err) {
        if (err instanceof CarrierFetchError && err.type === 'captcha_blocked') throw err;
      }
    }
  }
  return { session: await signInOrange(http, dial, password), kept: false };
}

async function safeSource(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CarrierFetchError && err.type === 'unexpected') {
      return null;
    }
    throw err;
  }
}

async function readOrangeMobile(
  http: CarrierHttpSession,
  session: OrangeSession,
  dial: string,
  password: string,
): Promise<RawKlueUsage> {
  const token = session.access;
  const infoRes = await orangePost(
    http,
    `${BACKEND}/api/V2/Account/GetDialInfo`,
    {
      channel: channelObj(),
      CurrentVersion: APP_VERSION.replace(/\./g, ''),
      dial,
      isCoin: true,
      lang: 'en',
      password,
      isEasyLogin: false,
    },
    orangeHeaders(token, false),
    'line info',
  );
  const code = errorCode(infoRes);
  if (code !== null && code !== 0) {
    if (code === 7 || infoRes?.IsMobinil === false) {
      throw new CarrierFetchError('no_line', 'mobile');
    }
    throw carrierError(infoRes, 'line info');
  }

  const rpCode = jsonText(infoRes?.RpCode);
  const serviceClass = jsonText(infoRes?.ServiceClassID) ?? '';
  const plan = jsonText(infoRes?.PlanName);
  const dialPkg = (jsonText(infoRes?.DialPackage) ?? '').toLowerCase();
  const payment =
    dialPkg === 'prepaid' ? 'prepaid' : dialPkg === 'postpaid' ? 'postpaid' : null;
  const balNum = jsonNum(infoRes?.Balance);
  const balance = balNum !== null ? Math.round(balNum * 100) / 100 : null;
  const validUntil = parseOrangeDate(infoRes?.ExpiryDate);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tariffs: any = await safeSource(() =>
    orangePost(
      http,
      `${BACKEND}/APIs/CoreAPIs/Tariffs/api/Dashboard/GetConsumption`,
      {
        ChannelName: CHANNEL_NAME,
        ChannelPassword: CHANNEL_PASSWORD,
        dial,
        isGoldUser: false,
        language: 'en',
        isCoin: false,
        rpCode: rpCode ?? '',
        serviceClassID: serviceClass,
      },
      orangeHeaders(token, true),
      'tariff units',
    ),
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const units: any = rpCode
    ? await safeSource(() =>
        orangePost(
          http,
          `${SERVICES}/PostpaidInfoService.svc/GetConsumption`,
          {
            channel: channelObj(),
            dial,
            lang: 'en',
            password,
            isEasyLogin: false,
            isCoin: false,
            isDarkMode: false,
            rpCode,
            serviceClassId: serviceClass,
          },
          orangeHeaders(token, false),
          'units',
        ),
      )
    : null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const activated: any = await safeSource(() =>
    orangePost(
      http,
      `${BACKEND}/APIs/CoreAPIs/Internet/api/InternetConsumption/GetActivatedBuckets`,
      {
        channel: channelObj(),
        lang: 'en',
        Dial: dial,
        Password: password,
        IsEasyLogin: false,
        dial,
        rPCode: rpCode ?? '',
        serviceClassId: serviceClass,
      },
      orangeHeaders(token, true),
      'internet bundles',
    ),
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const internet: any = await safeSource(() =>
    orangePost(
      http,
      `${BACKEND}/APIs/CoreAPIs/Internet/api/Dashboard/GetConsumption`,
      {
        ChannelName: CHANNEL_NAME,
        ChannelPassword: CHANNEL_PASSWORD,
        dial,
        isGoldUser: false,
        language: 'en',
        isRoamer: false,
        rpCode: rpCode ?? '',
        serviceClassId: serviceClass,
      },
      orangeHeaders(token, true),
      'internet usage',
    ),
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const buckets: any = await safeSource(() =>
    orangePost(
      http,
      `${SERVICES}/BucketsService.svc/GetCurrentActiveBuckets`,
      {
        channel: channelObj(),
        dial,
        lang: 'en',
        password,
        isEasyLogin: false,
        userID: session.userId,
        hasBonusBucket: true,
        roamingBuckets: false,
      },
      orangeHeaders(token, false),
      'data buckets',
    ),
  );

  const mergedUnits = mergeReadings([
    dashboardItems(tariffs?.units, 'data'),
    wcfUnits(units),
    extraUnits(tariffs?.extraUnits, 'Extra units'),
  ]);
  const internetCons = internet?.internetConsumption;
  const mergedData = mergeReadings([
    activatedBuckets(activated),
    dashboardItems(internetCons?.buckets, 'addon'),
    extraUnits(internetCons?.extraUnits, 'Extra internet'),
    wcfBuckets(buckets),
  ]);
  const roamingCons = internet?.roamingConsumption;
  const roaming = [
    ...dashboardItems(roamingCons?.buckets, 'addon'),
    ...extraUnits(roamingCons?.extraUnits, 'Roaming extra'),
  ]
    .map(readingToBundle)
    .filter((b): b is RawKlueBundle => Boolean(b));

  const allBundles = [...mergedUnits, ...mergedData, ...roaming];
  orderBundles(allBundles);
  assignKeys(allBundles);
  const main = allBundles[0];
  if (!main) {
    throw new CarrierFetchError('unexpected', 'Orange returned no bundles for this line');
  }

  return {
    owner_name: session.ownerName,
    package_name: plan ?? main.name,
    package_name_ar: null,
    balance_egp: balance,
    owed_egp: null,
    renewal_egp: null,
    bundles: allBundles,
    subscribed_at: main.starts_at ?? null,
    renews_at: main.expires_at ?? allBundles.find((b) => b.expires_at)?.expires_at ?? null,
    fetched_at: new Date().toISOString(),
    info: {
      plan,
      plan_ar: null,
      speed: null,
      payment,
      status: null,
      number: dial,
      since: null,
      valid_until: validUntil,
    },
    payments: null,
    consumption: null,
  };
}

async function readOrangeHomeInternet(
  http: CarrierHttpSession,
  session: OrangeSession,
  dial: string,
  password: string,
): Promise<RawKlueUsage> {
  const token = session.access;
  const makeFields = (dslToken?: string) => {
    const obj: Record<string, unknown> = {
      ChannelName: CHANNEL_NAME,
      ChannelPassword: CHANNEL_PASSWORD,
      Dial: dial,
      lang: 'en',
      Password: password,
    };
    if (dslToken) obj.DSLToken = dslToken;
    return obj;
  };

  let profileRes = await orangePost(
    http,
    `${SERVICES}/APIs/DSL/Account/api/Profile/GetProfileInfo`,
    makeFields(),
    orangeHeaders(token, true),
    'home internet profile',
  );
  if (errorCode(profileRes) === 8) {
    await new Promise((r) => setTimeout(r, 2000));
    profileRes = await orangePost(
      http,
      `${SERVICES}/APIs/DSL/Account/api/Profile/GetProfileInfo`,
      makeFields(),
      orangeHeaders(token, true),
      'home internet profile',
    );
  }

  const pCode = errorCode(profileRes);
  if (pCode !== null && pCode !== 0) {
    throw carrierError(profileRes, 'home internet profile');
  }
  const dslToken = jsonTruthy(profileRes?.IsLandlineLinked) ? jsonText(profileRes?.DSLToken) : null;
  const rawNumber = jsonText(profileRes?.DSLNumber);
  if (!dslToken || !rawNumber) {
    throw new CarrierFetchError('no_line', 'landline');
  }
  let normalizedLandline = rawNumber;
  try {
    normalizedLandline = normalizeEgyptianNumber(rawNumber, 'landline');
  } catch {
    // keep raw
  }

  const usageRes = await orangePost(
    http,
    `${SERVICES}/APIs/DSL/Account/api/Consumption/GetConsumption`,
    makeFields(dslToken),
    orangeHeaders(token, true),
    'home internet usage',
  );

  return parseOrangeDslUsage(
    usageRes,
    {
      number: normalizedLandline,
      ownerName: tidyName(jsonText(profileRes?.CustomerName)),
      status: jsonText(profileRes?.DSLUserStatus),
    },
    session.ownerName,
  );
}

export async function fetchOrangeLine(
  lineType: LineType,
  number: string,
  password: string,
  _ctx: CarrierFetchContext,
): Promise<RawKlueUsage> {
  if (lineType === 'voice') {
    throw new CarrierFetchError('unsupported');
  }
  const dial = normalizeEgyptianNumber(number, 'mobile');
  if (orangeBlockedUntil && orangeBlockedUntil > Date.now()) {
    throw new CarrierFetchError('captcha_blocked', new Date(orangeBlockedUntil).toISOString());
  }

  const http = new CarrierHttpSession('okhttp', 40000);
  let { session, kept } = await openOrangeSession(http, dial, password);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return lineType === 'mobile'
        ? await readOrangeMobile(http, session, dial, password)
        : await readOrangeHomeInternet(http, session, dial, password);
    } catch (err) {
      if (err instanceof TokenRefusedError && kept && attempt === 0) {
        sessions.delete(dial);
        session = await signInOrange(http, dial, password);
        kept = false;
        continue;
      }
      if (err instanceof TokenRefusedError) {
        throw new CarrierFetchError('unexpected', 'Orange refused its own sign-in token');
      }
      throw err;
    }
  }
  throw new CarrierFetchError('unexpected', 'Orange fetch failed');
}

/**
 * Discovers the sibling line (Mobile <-> Home Internet) on the same My Orange account,
 * reusing the kept access token.
 */
export async function discoverOrangeOtherLines(
  excludeLine: LineType,
  signInNumber: string,
  password: string,
  ctx: CarrierFetchContext,
): Promise<Array<{ lineType: LineType; number: string; usage: RawKlueUsage }>> {
  const other: LineType = excludeLine === 'mobile' ? 'landline' : 'mobile';
  try {
    const usage = await fetchOrangeLine(other, signInNumber, password, ctx);
    if (other === 'mobile' && !usage.package_name && usage.bundles.length === 0) {
      return [];
    }
    const number = usage.info?.number ?? normalizeEgyptianNumber(signInNumber, 'mobile');
    return [{ lineType: other, number, usage }];
  } catch {
    return [];
  }
}
