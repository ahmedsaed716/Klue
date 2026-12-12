import crypto from 'node:crypto';
import type { BundleKind, BundleState, Unit } from '../../../shared/types.js';
import type { RawKlueBundle, RawKlueUsage } from '../../normalizer.js';
import { CarrierFetchError, CarrierHttpSession } from '../http.js';
import {
  arabicOnly,
  assignKeys,
  type CarrierFetchContext,
  epochMs,
  isoDatetime,
  jsonNum,
  jsonText,
  normalizeEgyptianNumber,
  orderGroups,
  tidyName,
} from './helpers.js';

const BASE = 'https://web.vodafone.com.eg';
const OIDC = `${BASE}/auth/realms/vf-realm/protocol/openid-connect`;
const REDIRECT_URI = `${BASE}/ar/KClogin`;
const HTML_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8';
const PAYMENTS_TYPE = 'creditCardHistory';

const FAKKA_CARDS: Array<[string, number]> = [
  ['26', 750],
  ['19.5', 550],
  ['16.5', 425],
  ['13', 300],
];

interface VfProfile {
  name: string | null;
  msisdn: string | null;
  userId: string | null;
  payment: 'prepaid' | 'postpaid' | null;
  status: string | null;
  planCode: string | null;
  tariff: string | null;
}

interface VfFlexStatus {
  state: BundleState | null;
  settleBy: string | null;
  plan: string | null;
  planAr: string | null;
}

interface ProductQuota {
  id: string;
  name: string | null;
  description: string | null;
  role: 'plan' | 'rollover' | 'extra';
  unit: Unit;
  remaining: number;
  used: number;
  total: number;
  startsAt: string | null;
  expiresAt: string | null;
  frozen: boolean;
}

function humanize(raw: string): string {
  const words = raw.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return '';
  const lower = /[a-z]/.test(words) ? words : words.toLowerCase();
  return lower[0].toUpperCase() + lower.slice(1);
}

function unitOf(units: string): [Unit, number] {
  const u = units.trim().toUpperCase();
  if (['GB', 'GBS', 'GIGABYTE', 'GIGABYTES'].includes(u)) return ['gb', 1];
  if (['MB', 'MBS', 'MEGABYTE', 'MEGABYTES', 'MEGA'].includes(u)) return ['mb', 1];
  if (['KB', 'KBS'].includes(u)) return ['mb', 1 / 1024];
  if (['MIN', 'MINS', 'MINUTE', 'MINUTES'].includes(u)) return ['minutes', 1];
  if (['SEC', 'SECS', 'SECONDS'].includes(u)) return ['minutes', 1 / 60];
  if (['SMS', 'MESSAGE', 'MESSAGES'].includes(u)) return ['sms', 1];
  if (u.includes('FLEX')) return ['flex', 1];
  if (['EGP', 'LE', 'L.E'].includes(u)) return ['egp', 1];
  return ['units', 1];
}

function moneyFactor(units: string): number {
  const u = units.trim().toUpperCase();
  return ['PT', 'PTS', 'PIASTER', 'PIASTERS', 'PIASTRES'].includes(u) ? 0.01 : 1;
}

function isInternalCounter(kindRaw: string, usageType: string, units: string): boolean {
  const u = units.trim().toUpperCase();
  return (
    usageType === 'monetary' ||
    usageType === 'money' ||
    (kindRaw === 'others' && usageType === 'units') ||
    ['PT', 'PTS', 'PIASTER', 'PIASTERS', 'PIASTRES', 'MONEY'].includes(u)
  );
}

function stateNamed(status: string): BundleState | null {
  const s = status.trim().toLowerCase();
  if (s === 'borrowed') return 'borrowed';
  if (s === 'frozen') return 'frozen';
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bucketState(bucket: any): BundleState {
  const direct = jsonText(bucket?.Status);
  if (direct) {
    const s = stateNamed(direct);
    if (s) return s;
  }
  const products = Array.isArray(bucket?.product) ? bucket.product : [];
  for (const p of products) {
    const chars = Array.isArray(p?.characteristics) ? p.characteristics : [];
    for (const c of chars) {
      if (jsonText(c?.characteristicName)?.toLowerCase() === 'status') {
        const val = jsonText(c?.characteristicValue);
        const s = val ? stateNamed(val) : null;
        if (s) return s;
      }
    }
  }
  return 'active';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isGraceCounter(bucket: any): boolean {
  const products = Array.isArray(bucket?.product) ? bucket.product : [];
  for (const p of products) {
    if (
      jsonText(p?.id)?.toLowerCase() === 'grace_flex' ||
      jsonText(p?.name)?.toLowerCase() === 'grace_flex'
    ) {
      return true;
    }
  }
  return false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bucketProducts(bucket: any): string[] {
  if (Array.isArray(bucket?.product)) {
    return bucket.product
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((p: any) => jsonText(p?.name))
      .filter((n: string | null): n is string => Boolean(n));
  }
  const n = jsonText(bucket?.product?.name) ?? jsonText(bucket?.name);
  return n ? [n] : [];
}

function isExtraName(name: string): boolean {
  const low = name.toLowerCase();
  return ['rollover', 'upgrade', 'extra quota', 'gift', 'bonus'].some((w) => low.includes(w));
}

function cleanName(raw: string): string | null {
  const withoutNote = raw.replace(/\s*\([^)]*\)\s*$/, '');
  const spaced = withoutNote.replace(/\s*-\s*/g, ' - ');
  const named = spaced.includes('_') ? humanize(spaced) : spaced;
  const clean = named.replace(/\s+/g, ' ').trim();
  return clean || null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bucketName(bucket: any): string | null {
  const names = bucketProducts(bucket);
  const pick =
    names.find((n) => !isExtraName(n)) ??
    names.find((n) => !n.toLowerCase().includes('rollover')) ??
    names[0];
  return pick ? cleanName(pick) : null;
}

function fakkaCardUnits(name: string): number | null {
  const m = name.match(/(\d+(?:\.\d+)?)\s*LE/i);
  if (!m) return null;
  const hit = FAKKA_CARDS.find(([p]) => p === m[1]);
  return hit ? hit[1] : null;
}

function fakkaCardAr(name: string): string | null {
  const m = name.match(/^Fakka (\d+(?:\.\d+)?) LE$/);
  return m ? `فكة ${m[1]} جنيه` : null;
}

function defaultName(kind: BundleKind, raw: string): string {
  if (kind === 'data') return 'Mobile data';
  if (kind === 'flex') return 'Flex';
  if (kind === 'minutes') return 'Minutes';
  if (kind === 'sms') return 'SMS';
  if (raw === 'fakka_and_mared') return 'Fakka';
  const s = raw.replace(/_/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Bundle';
}

function defaultNameAr(kind: BundleKind, raw: string): string | null {
  if (kind === 'data') return 'موبايل انترنت';
  if (kind === 'flex') return 'فليكس';
  if (kind === 'minutes') return 'دقائق';
  if (kind === 'sms') return 'رسائل';
  if (raw === 'fakka_and_mared') return 'فكة';
  return null;
}

function renewalPrice(pkg: string | null, planCost: number | null): number | null {
  if (pkg) {
    const trimmed = pkg.trim();
    if (!trimmed.toLowerCase().startsWith('fakka')) {
      const m =
        trimmed.match(/^flex\s+(\d+(?:\.\d+)?)\b/i) ??
        trimmed.match(/\b(\d+(?:\.\d+)?)\s*(?:LE|EGP)\b/i);
      if (m) {
        const v = Number(m[1]);
        if (v > 0) return v;
      }
    }
  }
  return planCost && planCost > 0 ? planCost : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseProducts(v: any): ProductQuota[] {
  const out: ProductQuota[] = [];
  if (!Array.isArray(v)) return out;
  for (const p of v) {
    const terms = Array.isArray(p?.productTerm) ? p.productTerm : [];
    for (const term of terms) {
      const quota = term?.quota;
      const kind = jsonText(term?.['@type']) ?? jsonText(term?.['@baseType']) ?? '';
      const units = jsonText(quota?.units) ?? '';
      const [unit, factor] = unitOf(units);
      const wanted =
        unit === 'mb' || unit === 'gb'
          ? kind.toLowerCase() === 'data'
          : unit === 'flex'
            ? ['flex', 'flexes'].includes(units.toLowerCase())
            : false;
      const rem = jsonNum(quota?.amount);
      const tot = jsonNum(quota?.total);
      if (!wanted || rem === null || tot === null || tot <= 0 || rem < 0) continue;

      const used = Math.max(0, jsonNum(quota?.consumed) ?? tot - rem);
      const name = jsonText(p?.productSpecification?.name);
      const description = jsonText(p?.description);
      const pType = jsonText(p?.['@type']) ?? '';
      const isRollover = [name, description, pType, jsonText(term?.name)].some((s) =>
        s?.toLowerCase().includes('rollover'),
      );
      const role: ProductQuota['role'] = isRollover
        ? 'rollover'
        : pType.toLowerCase() === 'basic'
          ? 'plan'
          : 'extra';
      const valid = term?.validFor;
      const when = (x: unknown) => epochMs(x) ?? isoDatetime(x);
      out.push({
        id: jsonText(p?.id) ?? jsonText(p?.productOffering?.id) ?? name ?? '',
        name,
        description,
        role,
        unit,
        remaining: rem * factor,
        used: used * factor,
        total: tot * factor,
        startsAt: when(valid?.startDateTime),
        expiresAt: when(valid?.endDateTime),
        frozen: jsonText(p?.status)?.toLowerCase() === 'frozen',
      });
    }
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function productNamesAr(v: any): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(v)) return map;
  for (const p of v) {
    const id = jsonText(p?.id) ?? jsonText(p?.productOffering?.id);
    const name = arabicOnly(jsonText(p?.productSpecification?.name) ?? jsonText(p?.description));
    if (id && name) map.set(id, name);
  }
  return map;
}

function splitBucket(
  bundle: RawKlueBundle,
  listed: string[],
  products: ProductQuota[],
  namesAr: Map<string, string>,
): RawKlueBundle[] | null {
  const isData = (u: Unit) => u === 'mb' || u === 'gb';
  const candidates = products.filter((p) =>
    isData(bundle.unit) ? isData(p.unit) : p.unit === bundle.unit,
  );
  if (
    listed.length < 2 ||
    candidates.length < 2 ||
    candidates.length > 12 ||
    !['data', 'flex', 'addon'].includes(bundle.kind)
  ) {
    return null;
  }

  const inUnit = (x: number, u: Unit) => {
    if (u === 'gb' && bundle.unit === 'mb') return x * 1024;
    if (u === 'mb' && bundle.unit === 'gb') return x / 1024;
    return x;
  };
  const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(Math.abs(b) * 0.005, 1);
  const bundleUsed = Math.max(0, bundle.total - bundle.remaining);

  let found: ProductQuota[] | null = null;
  const limit = 1 << candidates.length;
  for (let mask = 1; mask < limit; mask++) {
    let bits = 0;
    for (let m = mask; m > 0; m &= m - 1) bits++;
    if (bits < 2 || bits > listed.length) continue;

    const parts: ProductQuota[] = [];
    let rem = 0;
    let used = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (mask & (1 << i)) {
        const p = candidates[i];
        parts.push(p);
        rem += inUnit(p.remaining, p.unit);
        used += inUnit(p.used, p.unit);
      }
    }
    if (close(rem, bundle.remaining) && close(used, bundleUsed)) {
      if (found) return null; // ambiguous
      found = parts;
    }
  }
  if (!found) return null;

  let leadIdx = found.findIndex((p) => p.role === 'plan');
  if (leadIdx === -1) {
    let best = -1;
    for (let i = 0; i < found.length; i++) {
      if (found[i].role !== 'rollover' && found[i].total > best) {
        best = found[i].total;
        leadIdx = i;
      }
    }
  }
  if (leadIdx === -1) return null;

  const rest = [...found];
  const [lead] = rest.splice(leadIdx, 1);
  const out: RawKlueBundle[] = [
    {
      ...bundle,
      total: inUnit(lead.total, lead.unit),
      remaining: inUnit(lead.remaining, lead.unit),
      name_ar: bundle.name_ar ?? namesAr.get(lead.id) ?? null,
      starts_at: lead.startsAt ?? bundle.starts_at ?? null,
      expires_at: lead.expiresAt ?? bundle.expires_at ?? null,
    },
  ];

  const isFlex = bundle.unit === 'flex';
  for (const p of rest) {
    const isRoll = p.role === 'rollover';
    const listedRoll = isRoll
      ? listed.find((n) => n.toLowerCase().includes('rollover'))
      : undefined;
    const name =
      (listedRoll ? cleanName(listedRoll) : null) ??
      (p.name ? cleanName(p.name) : null) ??
      (p.description ? cleanName(p.description) : null) ??
      (isRoll ? 'Rollover' : 'Extra quota');
    const nameAr =
      namesAr.get(p.id) ??
      (isRoll ? (isFlex ? 'فليكسات مترحلة' : 'ميجابايتس مترحلة') : 'كمية إضافية');
    out.push({
      key: '',
      kind: 'addon',
      name,
      name_ar: nameAr,
      unit: bundle.unit,
      total: inUnit(p.total, p.unit),
      remaining: inUnit(p.remaining, p.unit),
      starts_at: p.startsAt ?? bundle.starts_at ?? null,
      expires_at: p.expiresAt ?? bundle.expires_at ?? null,
      state: p.frozen ? 'frozen' : 'active',
      settle_by: null,
      parts: [],
    });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseVodafoneUsage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  report: any,
  ownerName: string | null,
  plan: string | null,
  planAr: string | null,
  products: ProductQuota[] = [],
  namesAr: Map<string, string> = new Map(),
): RawKlueUsage {
  if (!Array.isArray(report)) {
    throw new CarrierFetchError('unexpected', 'Vodafone usage report is not a list');
  }
  let balanceEgp: number | null = null;
  let owedEgp = 0;
  let tariffName: string | null = null;
  const groups: RawKlueBundle[][] = [];

  for (const item of report) {
    const kindRaw = String(item?.['@type'] ?? '').toLowerCase();
    const buckets = Array.isArray(item?.bucket) ? item.bucket : [];
    for (const bucket of buckets) {
      const prodName =
        jsonText(bucket?.product?.[0]?.name) ??
        jsonText(bucket?.product?.name) ??
        jsonText(bucket?.name);

      if (kindRaw === 'tariff') {
        tariffName = tariffName ?? prodName;
        const bals = Array.isArray(bucket?.bucketBalance) ? bucket.bucketBalance : [];
        for (const bal of bals) {
          if (String(bal?.['@type'] ?? '').toLowerCase() === 'remaining') {
            const amt = jsonNum(bal?.remainingValue?.amount);
            if (amt !== null) balanceEgp = Math.round(amt * 100) / 100;
          }
        }
        continue;
      }

      const bal0 = bucket?.bucketBalance?.[0];
      const units = String(bal0?.remainingValue?.units ?? '');
      const usageType = String(bucket?.usageType ?? '').toLowerCase();

      if (usageType === 'negativebalance') {
        const amt = jsonNum(bal0?.remainingValue?.amount);
        if (amt !== null && amt < 0) {
          owedEgp -= amt * moneyFactor(units);
        }
        continue;
      }

      if (isInternalCounter(kindRaw, usageType, units)) continue;

      const rem = jsonNum(bal0?.remainingValue?.amount);
      if (rem === null) continue;
      if (rem <= 0 && isGraceCounter(bucket)) continue;

      const used = jsonNum(bucket?.bucketCounter?.[0]?.value?.amount) ?? 0;
      const [unit, factor] = unitOf(units);
      let total = rem + used;
      if (kindRaw === 'fakka_and_mared' && prodName) {
        const cardUnits = fakkaCardUnits(prodName);
        if (cardUnits !== null) total = Math.max(total, cardUnits);
      }
      if (total <= 0) continue;

      const conversion = usageType === 'mbs_to_minutes';
      let kind: BundleKind;
      if (conversion) kind = 'other';
      else if (kindRaw === 'data') kind = 'data';
      else if (kindRaw === 'flex') kind = 'flex';
      else if (['voice', 'minutes', 'mins', 'onnet', 'offnet'].includes(kindRaw)) kind = 'minutes';
      else if (kindRaw === 'sms') kind = 'sms';
      else if (kindRaw.includes('social')) kind = 'social';
      else if (unit === 'gb' || unit === 'mb') kind = 'addon';
      else kind = 'other';

      const valid =
        bal0?.validFor && typeof bal0.validFor === 'object' ? bal0.validFor : bucket?.validFor;
      const named = conversion ? 'Megabytes to minutes' : bucketName(bucket);
      const nameAr = conversion
        ? 'تحويل الميجابايتس لدقائق'
        : named
          ? fakkaCardAr(named)
          : defaultNameAr(kind, kindRaw);

      const bundle: RawKlueBundle = {
        key: '',
        kind,
        name: named ?? defaultName(kind, kindRaw),
        name_ar: nameAr,
        unit,
        total: total * factor,
        remaining: rem * factor,
        starts_at: isoDatetime(valid?.startDateTime),
        expires_at: isoDatetime(valid?.endDateTime),
        state: bucketState(bucket),
        settle_by: null,
        parts: [],
      };

      groups.push(splitBucket(bundle, bucketProducts(bucket), products, namesAr) ?? [bundle]);
    }
  }

  orderGroups(groups);
  const bundles = groups.flat();
  assignKeys(bundles);

  const hasFlex = bundles.some((b) => b.kind === 'flex');
  let packageName: string | null = null;
  let packageNameAr: string | null = null;
  if (tariffName) {
    packageName = tariffName;
    packageNameAr = plan === tariffName ? planAr : null;
  } else if (hasFlex && plan) {
    packageName = plan;
    packageNameAr = planAr;
  }

  if (hasFlex && packageNameAr) {
    const planFlex = bundles
      .filter((b) => b.kind === 'flex')
      .sort((a, b) => b.total - a.total)[0];
    if (planFlex) planFlex.name_ar = packageNameAr;
  }

  const main = bundles[0];
  if (!main) {
    throw new CarrierFetchError('unexpected', 'Vodafone returned no bundles for this line');
  }
  const flex = bundles.find((b) => b.kind === 'flex');
  if (!packageName) {
    packageName = flex?.name ?? main.name;
    packageNameAr = flex?.name_ar ?? main.name_ar ?? null;
  }
  const renewsAt = main.expires_at ?? bundles.find((b) => b.expires_at)?.expires_at ?? null;

  return {
    owner_name: ownerName,
    package_name: packageName,
    package_name_ar: packageNameAr,
    balance_egp: balanceEgp,
    owed_egp: owedEgp > 0 ? Math.round(owedEgp * 100) / 100 : null,
    renewal_egp: null,
    subscribed_at: main.starts_at ?? null,
    renews_at: renewsAt,
    bundles,
    fetched_at: new Date().toISOString(),
    info: {},
    payments: null,
    consumption: null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseVodafoneConsumption(v: any): RawKlueUsage['consumption'] {
  if (!Array.isArray(v)) return null;
  let calls: number | null = null;
  let callsOnnet: number | null = null;
  let callsEgp: number | null = null;
  let sms: number | null = null;

  for (const item of v) {
    const kind = jsonText(item?.type)?.toUpperCase();
    if (!kind) continue;
    const chars = Array.isArray(item?.usageCharacteristic) ? item.usageCharacteristic : [];
    const qtyChar =
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      chars.find((c: any) => jsonText(c?.name)?.toLowerCase() === 'quantity') ?? chars[0];
    const qty = jsonNum(qtyChar?.value);
    if (qty === null || qty < 0) continue;
    const charged = jsonNum(item?.ratedProductUsage?.[0]?.taxIncludedRatingAmount);
    if (kind.startsWith('VOICE')) {
      calls = (calls ?? 0) + qty;
      if (kind.startsWith('VOICE_ONNET')) callsOnnet = (callsOnnet ?? 0) + qty;
      if (charged !== null && charged >= 0) callsEgp = (callsEgp ?? 0) + charged;
    } else if (kind.startsWith('SMS')) {
      sms = (sms ?? 0) + qty;
    }
  }

  if (calls === null && sms === null) return null;
  return {
    calls,
    calls_onnet: callsOnnet,
    calls_egp: callsEgp !== null ? Math.round(callsEgp * 100) / 100 : null,
    sms,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseVodafonePayments(v: any): RawKlueUsage['payments'] {
  if (jsonText(v?.reason)?.toLowerCase() === 'no data found') return [];
  if (!Array.isArray(v)) return null;
  const out: NonNullable<RawKlueUsage['payments']> = [];
  for (const p of v) {
    const at = isoDatetime(p?.paymentDate);
    const val = jsonNum(p?.amount?.value);
    if (!at || val === null) continue;
    const pmId = jsonText(p?.paymentMethod?.id);
    const digitsMatch = pmId?.match(/(\d{4,})$/);
    const card = digitsMatch ? `Card •••• ${digitsMatch[1].slice(-4)}` : null;
    const kind = jsonText(p?.paymentItem?.[0]?.['@type']);
    out.push({
      at,
      amount_egp: Math.round((val / 100) * 100) / 100,
      method: card ?? (kind ? humanize(kind) : null),
      reference: jsonText(p?.id),
      balance_after: null,
    });
  }
  out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseFlexStatus(v: any): VfFlexStatus | null {
  if (!Array.isArray(v)) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const getChar = (p: any, name: string) => {
    const list = Array.isArray(p?.characteristic) ? p.characteristic : [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = list.find((x: any) => jsonText(x?.name)?.toLowerCase() === name.toLowerCase());
    return c?.value;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tariff = v.find((p: any) => jsonText(getChar(p, 'isFlexTariff'))?.toLowerCase() === 'y');
  if (!tariff) return null;
  const rawStatus = jsonText(tariff?.status);
  const state: BundleState | null = rawStatus
    ? rawStatus.toLowerCase() === 'active'
      ? 'active'
      : stateNamed(rawStatus)
    : null;
  const freeze = getChar(tariff, 'AFBFreezeDate');
  return {
    state,
    settleBy: isoDatetime(freeze) ?? epochMs(freeze),
    plan: jsonText(tariff?.productSpecification?.name),
    planAr: null,
  };
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function profileFromClaims(claims: any): VfProfile {
  const info = claims?.userInfo ?? {};
  const full = [jsonText(info.firstName), jsonText(info.lastName)].filter(Boolean).join(' ');
  const fallbackName =
    tidyName(jsonText(claims?.name)) ??
    tidyName([jsonText(claims?.given_name), jsonText(claims?.family_name)].filter(Boolean).join(' '));
  const kind = (jsonText(info.contractType) ?? jsonText(info.customerType) ?? '').toLowerCase();
  const userIdCandidate = [jsonText(info.userId), jsonText(info.msisdn)].find(
    (x) => x && /^\d+$/.test(x),
  );
  return {
    name: tidyName(full) ?? fallbackName,
    msisdn: jsonText(info.msisdn),
    userId: userIdCandidate ?? null,
    payment: kind === 'prepaid' ? 'prepaid' : kind === 'postpaid' ? 'postpaid' : null,
    status: jsonText(info.contractStatus) ? humanize(jsonText(info.contractStatus)!) : null,
    planCode: jsonText(info.serviceClassCode),
    tariff: jsonText(info.serviceClassName) ? humanize(jsonText(info.serviceClassName)!) : null,
  };
}

function dxlHeaders(accessToken: string, msisdn: string, lang: 'en' | 'ar' = 'en'): Record<string, string> {
  return {
    msisdn,
    clientId: 'WebsiteConsumer',
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'Accept-Language': lang === 'ar' ? 'AR' : 'en-US,en;q=0.9',
    Origin: BASE,
    Referer: REDIRECT_URI,
  };
}

export async function fetchVodafoneLine(
  number: string,
  password: string,
  _ctx: CarrierFetchContext,
): Promise<RawKlueUsage> {
  const msisdn = normalizeEgyptianNumber(number, 'mobile');
  const http = new CarrierHttpSession('chrome', 30000);

  const nonce = crypto.randomBytes(8).toString('hex').slice(0, 10);
  const authUrl = `${OIDC}/auth?client_id=website&redirect_uri=${encodeURIComponent(
    REDIRECT_URI,
  )}&state=${crypto.randomUUID()}&response_mode=query&response_type=code&scope=openid&nonce=${nonce}&kc_locale=en`;

  // Follow up to 5 redirects to land on Keycloak login HTML
  let currUrl = authUrl;
  let loginHtml = '';
  for (let i = 0; i < 6; i++) {
    const res = await http.request(currUrl, {
      method: 'GET',
      headers: { Accept: HTML_ACCEPT },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) break;
      currUrl = new URL(loc, currUrl).toString();
      continue;
    }
    loginHtml = res.text;
    break;
  }

  const formMatch = loginHtml.match(/<form\b[^>]*\bid\s*=\s*["']kc-form-login["'][^>]*>/i);
  const actionMatch = formMatch?.[0].match(/\baction\s*=\s*["']([^"']+)["']/i);
  if (!actionMatch) {
    throw new CarrierFetchError('unexpected', 'Vodafone login page has no login form');
  }
  const actionUrl = actionMatch[1].replace(/&amp;/g, '&');

  // Post credentials
  const formBody = new URLSearchParams({ username: msisdn, password }).toString();
  const loginRes = await http.request(actionUrl, {
    method: 'POST',
    headers: {
      Accept: HTML_ACCEPT,
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: BASE,
      Referer: currUrl,
    },
    body: formBody,
  });

  const loc = loginRes.headers.get('location');
  let code: string | null = null;
  if (loc) {
    try {
      code = new URL(loc, BASE).searchParams.get('code');
    } catch {
      code = null;
    }
  }
  if (!code) {
    const errMatch = loginRes.text.match(
      /<span[^>]*(?:id\s*=\s*["']input-error["']|class\s*=\s*["'][^"']*kc-feedback-text[^"']*["'])[^>]*>([\s\S]*?)<\/span>/i,
    );
    const errMsg = errMatch?.[1].replace(/<[^>]+>/g, '').trim() ?? '';
    if (
      errMsg.toLowerCase().includes('invalid') ||
      errMsg.toLowerCase().includes('password') ||
      (!errMsg && loginRes.text.includes('kc-form-login'))
    ) {
      throw new CarrierFetchError('bad_credentials');
    }
    throw errMsg
      ? new CarrierFetchError('carrier', errMsg)
      : new CarrierFetchError('unexpected', 'Vodafone did not redirect after sign-in');
  }

  // Exchange auth code for access token
  const tokenBody = new URLSearchParams({
    code,
    grant_type: 'authorization_code',
    client_id: 'website',
    redirect_uri: REDIRECT_URI,
  }).toString();
  const tokenRes = await http.request(`${OIDC}/token`, {
    method: 'POST',
    headers: {
      Accept: '*/*',
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: BASE,
      Referer: REDIRECT_URI,
    },
    body: tokenBody,
  });
  let tokenJson: Record<string, unknown>;
  try {
    tokenJson = JSON.parse(tokenRes.text) as Record<string, unknown>;
  } catch {
    throw new CarrierFetchError('unexpected', 'Vodafone token response was not valid JSON');
  }
  const accessToken = jsonText(tokenJson.access_token);
  if (!accessToken) {
    throw new CarrierFetchError('unexpected', 'Vodafone did not return an access token');
  }

  const claims = decodeJwtPayload(accessToken);
  const profile = claims ? profileFromClaims(claims) : {
    name: null,
    msisdn: null,
    userId: null,
    payment: null,
    status: null,
    planCode: null,
    tariff: null,
  };

  // Main usage report
  const report = await http.getJson(
    `${BASE}/services/dxl/usage/usageConsumptionReport?bucket.product.publicIdentifier=${encodeURIComponent(
      msisdn,
    )}&@type=aggregated`,
    dxlHeaders(accessToken, msisdn, 'en'),
    'Vodafone usage',
  );

  // Plan info (EN & AR)
  let planName: string | null = null;
  let planNameAr: string | null = null;
  let planCost: number | null = null;
  if (profile.planCode) {
    const fetchPlan = async (seg: 'en' | 'ar') => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (await http.getJson(
          `${BASE}/o/VodafoneDDLRecordRest/records/get/${seg}/233987/PlanID/${profile.planCode}`,
          { Accept: 'application/json', Referer: BASE },
          'Vodafone plan',
        )) as any;
      } catch {
        return null;
      }
    };
    const [enPlan, arPlan] = await Promise.all([fetchPlan('en'), fetchPlan('ar')]);
    const rawEn = jsonText(enPlan?.PlanName) ?? jsonText(enPlan?.eDesc?.PlanName);
    planName = rawEn && rawEn !== 'N/A' ? rawEn : null;
    const rawAr = jsonText(arPlan?.PlanName) ?? jsonText(arPlan?.eDesc?.PlanName);
    planNameAr = rawAr && rawAr !== 'N/A' ? arabicOnly(rawAr) : null;
    const rawCost = jsonText(enPlan?.PlanCost) ?? jsonText(enPlan?.eDesc?.PlanCost);
    const costMatch = rawCost?.match(/(\d+(?:\.\d+)?)/);
    if (costMatch && Number(costMatch[1]) > 0) planCost = Number(costMatch[1]);
  }

  const payer = profile.userId ?? msisdn;
  const products: ProductQuota[] = [];
  const namesAr = new Map<string, string>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mergesProducts = (kind: string) =>
    Array.isArray(report) &&
    report.some(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (it: any) =>
        jsonText(it?.['@type'])?.toLowerCase() === kind &&
        Array.isArray(it?.bucket) &&
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        it.bucket.some((b: any) => bucketProducts(b).length > 1),
    );
  const hasFlexBucket =
    Array.isArray(report) &&
    report.some(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (it: any) =>
        jsonText(it?.['@type'])?.toLowerCase() === 'flex' &&
        Array.isArray(it?.bucket) &&
        it.bucket.length > 0,
    );

  if (mergesProducts('data')) {
    try {
      const miEn = await http.getJson(
        `${BASE}/services/dxl/pim/product?relatedParty.id=${encodeURIComponent(msisdn)}&place.@referredType=Local&@type=MIProfile`,
        dxlHeaders(accessToken, msisdn, 'en'),
        'Vodafone MI products',
      );
      products.push(...parseProducts(miEn));
      const miAr = await http.getJson(
        `${BASE}/services/dxl/pim/product?relatedParty.id=${encodeURIComponent(msisdn)}&place.@referredType=Local&@type=MIProfile`,
        dxlHeaders(accessToken, msisdn, 'ar'),
        'Vodafone MI products AR',
      );
      for (const [k, v] of productNamesAr(miAr)) namesAr.set(k, v);
    } catch {
      // optional
    }
  }

  let flexStatus: VfFlexStatus | null = null;
  if (hasFlexBucket) {
    try {
      const flexEn = await http.getJson(
        `${BASE}/services/dxl/pim/product?relatedParty.id=${encodeURIComponent(payer)}&@type=FlexFaceLiftProfile`,
        dxlHeaders(accessToken, payer, 'en'),
        'Vodafone flex profile',
      );
      flexStatus = parseFlexStatus(flexEn);
      if (mergesProducts('flex')) {
        products.push(...parseProducts(flexEn));
      }
      if (flexStatus?.plan || mergesProducts('flex')) {
        const flexAr = await http.getJson(
          `${BASE}/services/dxl/pim/product?relatedParty.id=${encodeURIComponent(payer)}&@type=FlexFaceLiftProfile`,
          dxlHeaders(accessToken, payer, 'ar'),
          'Vodafone flex profile AR',
        );
        if (flexStatus) {
          flexStatus.planAr = arabicOnly(parseFlexStatus(flexAr)?.plan);
        }
        for (const [k, v] of productNamesAr(flexAr)) namesAr.set(k, v);
      }
    } catch {
      // optional
    }
  }

  const usage = parseVodafoneUsage(report, profile.name, planName, planNameAr, products, namesAr);
  usage.info = {
    plan: planName ?? profile.tariff,
    plan_ar: planName ? planNameAr : null,
    speed: null,
    payment: profile.payment,
    status: profile.status,
    number: profile.msisdn ?? msisdn,
    since: null,
    valid_until: null,
  };

  if (flexStatus && usage.bundles.some((b) => b.kind === 'flex')) {
    if (flexStatus.plan) {
      usage.package_name = flexStatus.plan;
      usage.package_name_ar = flexStatus.planAr;
      usage.info.plan = flexStatus.plan;
      usage.info.plan_ar = flexStatus.planAr;
    }
    const planFlex = usage.bundles
      .filter((b) => b.kind === 'flex')
      .sort((a, b) => b.total - a.total)[0];
    if (planFlex) {
      if (flexStatus.plan) planFlex.name_ar = flexStatus.planAr;
      if (flexStatus.state) planFlex.state = flexStatus.state;
      planFlex.settle_by = planFlex.state === 'borrowed' ? flexStatus.settleBy : null;
    }
  }

  usage.renewal_egp = renewalPrice(usage.package_name ?? null, planCost);

  // Optional consumption & payment history
  const [cons, pays] = await Promise.all([
    http
      .getJson(
        `${BASE}/services/dxl/usagemng/usage?@type=DetailedAggregated&relatedParty.id=${encodeURIComponent(msisdn)}`,
        dxlHeaders(accessToken, msisdn, 'en'),
        'Vodafone consumption',
      )
      .then(parseVodafoneConsumption)
      .catch(() => null),
    http
      .getJson(
        `${BASE}/services/dxl/paymentmng/payment?payer.id=${encodeURIComponent(payer)}&@type=${PAYMENTS_TYPE}`,
        { ...dxlHeaders(accessToken, payer, 'en'), useCase: PAYMENTS_TYPE, api_id: 'WEB' },
        'Vodafone payments',
      )
      .then(parseVodafonePayments)
      .catch(() => null),
  ]);
  usage.consumption = cons;
  usage.payments = pays;

  return usage;
}
