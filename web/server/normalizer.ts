import type {
  BundleAlertPref,
  BundleKind,
  BundleState,
  BundleUsageHistory,
  Carrier,
  CycleUsagePoint,
  DailyUsagePoint,
  HistorySamplePoint,
  HourlyUsagePoint,
  LineAlertPrefs,
  LineType,
  MonthlyUsagePoint,
  NormalizedBundle,
  NormalizedConsumption,
  NormalizedFetchError,
  NormalizedLine,
  NormalizedPart,
  NormalizedPayment,
  RefreshEvery,
  SharedTelecomSettings,
  TelecomLinesResponse,
  TelecomStatusResponse,
  Unit,
} from '../shared/types.js';
import { formatFetchError } from './klueClient.js';

const VAT_RATE = 1.14;

export interface RawKluePart {
  key: string;
  kind: BundleKind;
  name: string;
  name_ar?: string | null;
  total: number;
  remaining: number;
  expires_at?: string | null;
}

export interface RawKlueBundle {
  key: string;
  kind: BundleKind;
  name: string;
  name_ar?: string | null;
  unit: Unit;
  total: number;
  remaining: number;
  starts_at?: string | null;
  expires_at?: string | null;
  state?: BundleState;
  settle_by?: string | null;
  parts?: RawKluePart[];
}

export interface RawKlueUsage {
  owner_name?: string | null;
  package_name?: string | null;
  package_name_ar?: string | null;
  balance_egp?: number | null;
  owed_egp?: number | null;
  renewal_egp?: number | null;
  bundles: RawKlueBundle[];
  subscribed_at?: string | null;
  renews_at?: string | null;
  fetched_at: string;
  info?: {
    plan?: string | null;
    plan_ar?: string | null;
    speed?: { down_kbps: number; up_kbps?: number | null; throttled_kbps?: number | null } | null;
    payment?: 'prepaid' | 'postpaid' | null;
    status?: string | null;
    number?: string | null;
    since?: string | null;
    valid_until?: string | null;
  };
  payments?: Array<{
    at: string;
    amount_egp: number;
    method?: string | null;
    reference?: string | null;
    balance_after?: number | null;
  }> | null;
  consumption?: {
    calls?: number | null;
    calls_onnet?: number | null;
    calls_egp?: number | null;
    sms?: number | null;
  } | null;
}

export interface RawKlueAccount {
  id: string;
  carrier: Carrier;
  line: LineType;
  number: string;
  login?: string | null;
  nickname?: string | null;
  owner_name?: string | null;
  refresh?: RefreshEvery | null;
  archived?: boolean;
  alerts?: LineAlertPrefs;
  usage?: RawKlueUsage | null;
  last_error?: { type: string; detail?: unknown } | null;
  last_attempt?: string | null;
  blocked_until?: string | null;
  created_at: string;
  main_bundle?: string | null;
  history?: {
    bundles?: Record<string, Array<[number, number, number]>>;
  };
  stats?: {
    bundles?: Record<
      string,
      {
        days?: Record<string, number[]>;
        renewals?: Array<[number, number]>;
        seen?: number;
      }
    >;
  };
}

export interface RawKlueSync {
  epoch: string;
  rev: number;
  full: boolean;
  settings?: {
    refresh: RefreshEvery;
    carrier_order: Carrier[];
    vat_included?: boolean;
    consolidate?: boolean | null;
  } | null;
  accounts: RawKlueAccount[];
  refreshing?: string[];
  refreshing_all?: boolean;
}

export interface RawKlueHealth {
  name: string;
  version: string;
  started_at: string;
  now: string;
  lines: number;
  failing: string[];
  last_refresh?: string | null;
  devices?: Array<{
    id: string;
    name: string;
    version?: string | null;
    first_seen: string;
    last_seen: string;
    connected?: boolean;
    key?: string | null;
  }>;
  disk_free?: number | null;
  problems?: Array<{
    kind: 'lines_failing' | 'disk_low' | 'channel';
    count?: number;
    free?: number;
    channel?: string;
    error?: string;
  }>;
  time_zone?: string | null;
  storage?: {
    lines: number;
    settings: number;
    leftovers: number;
    disk_total?: number | null;
  } | null;
  host?: {
    cpu?: number | null;
    cores: number;
    ram_used: number;
    ram_total: number;
  } | null;
  offline?: boolean;
}

export function prettyPhoneNumber(num: string): string {
  const digits = num.replace(/\s+/g, '');
  if (/^01\d{9}$/.test(digits)) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  if (/^02\d{8}$/.test(digits)) {
    return `${digits.slice(0, 2)} ${digits.slice(2, 6)} ${digits.slice(6)}`;
  }
  if (/^0\d{8,9}$/.test(digits)) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  }
  return digits;
}

function inUnit(val: number, from: Unit, to: Unit): number {
  if (from === 'gb' && to === 'mb') return val * 1024;
  if (from === 'mb' && to === 'gb') return val / 1024;
  return val;
}

function bundleFamily(b: RawKlueBundle): number | null {
  const state = b.state ?? 'active';
  if (b.kind === 'social' || b.kind === 'other' || state === 'inactive') {
    return null;
  }
  if (b.unit === 'gb' || b.unit === 'mb') return 0;
  if (b.unit === 'flex') return 1;
  if (b.unit === 'minutes') return 2;
  if (b.unit === 'sms') return 3;
  return null;
}

/**
 * Mirrors `klue_core::model::Usage::consolidated` so add-ons, rollovers, and gifts
 * appear cleanly inside the bundle they add to when `consolidate` is enabled.
 */
function consolidateRawBundles(bundles: RawKlueBundle[]): RawKlueBundle[] {
  const groups: Array<{ fam: number | null; state: BundleState; members: RawKlueBundle[] }> = [];
  let merged = false;

  for (const b of bundles) {
    const fam = bundleFamily(b);
    const state = b.state ?? 'active';
    const existing =
      fam !== null ? groups.find((g) => g.fam === fam && g.state === state) : undefined;
    if (existing) {
      existing.members.push(b);
      merged = true;
    } else {
      groups.push({ fam, state, members: [b] });
    }
  }

  if (!merged) return bundles;

  const out: RawKlueBundle[] = [];
  for (const group of groups) {
    if (group.members.length === 1) {
      out.push(group.members[0]);
      continue;
    }
    const leadIdx = group.members.findIndex((b) => b.kind !== 'addon');
    const ordered = [...group.members];
    const [lead] = ordered.splice(leadIdx === -1 ? 0 : leadIdx, 1);
    ordered.unshift(lead);

    const parts: RawKluePart[] = ordered.map((b) => ({
      key: b.key,
      kind: b.kind,
      name: b.name,
      name_ar: b.name_ar ?? null,
      total: round3(inUnit(b.total, b.unit, lead.unit)),
      remaining: round3(inUnit(b.remaining, b.unit, lead.unit)),
      expires_at: b.expires_at ?? null,
    }));

    out.push({
      ...lead,
      total: round3(parts.reduce((s, p) => s + p.total, 0)),
      remaining: round3(parts.reduce((s, p) => s + p.remaining, 0)),
      parts,
    });
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function computeAlertThreshold(
  bundle: RawKlueBundle,
  alert: BundleAlertPref | undefined,
  isMain: boolean,
): { enabled: boolean; thresholdUnits: number | null; isTriggered: boolean } {
  const effective: BundleAlertPref =
    alert ?? {
      enabled: isMain,
      value: bundle.unit === 'gb' ? Math.max(1, Math.round(bundle.total * 0.1)) : Math.round(bundle.total * 0.1),
      mode: 'amount',
      more: [],
    };

  if (!effective.enabled || bundle.total <= 0 || (bundle.state ?? 'active') === 'inactive') {
    return { enabled: false, thresholdUnits: null, isTriggered: false };
  }

  const all = [{ value: effective.value, mode: effective.mode }, ...(effective.more ?? [])];
  const inUnits = all.map((t) =>
    t.mode === 'percent' ? (bundle.total * t.value) / 100 : t.value,
  );
  const highest = Math.max(...inUnits);
  return {
    enabled: true,
    thresholdUnits: round2(highest),
    isTriggered: bundle.remaining <= highest,
  };
}

function normalizeBundle(
  raw: RawKlueBundle,
  alerts: LineAlertPrefs | undefined,
  isMain: boolean,
): NormalizedBundle {
  const total = Math.max(0, Number(raw.total) || 0);
  const remaining = Math.max(0, Number(raw.remaining) || 0);
  const used = Math.max(0, round3(total - remaining));
  const remainingPct = total > 0 ? Math.min(100, Math.max(0, round2((remaining / total) * 100))) : 0;
  const alertPref = alerts?.bundles?.[raw.key];
  const alertEval = computeAlertThreshold(raw, alertPref, isMain);

  const parts: NormalizedPart[] = (raw.parts ?? []).map((p) => ({
    key: p.key,
    kind: p.kind,
    name: p.name,
    nameAr: p.name_ar ?? null,
    total: round3(p.total),
    remaining: round3(p.remaining),
    expiresAt: p.expires_at ?? null,
  }));

  return {
    key: raw.key,
    kind: raw.kind,
    name: raw.name,
    nameAr: raw.name_ar ?? null,
    unit: raw.unit,
    total: round3(total),
    remaining: round3(remaining),
    used,
    remainingPct,
    startsAt: raw.starts_at ?? null,
    expiresAt: raw.expires_at ?? null,
    state: raw.state ?? 'active',
    settleBy: raw.settle_by ?? null,
    parts,
    isLowQuota: alertEval.isTriggered,
    alertThreshold: alertEval.thresholdUnits,
  };
}

function buildUsageHistory(
  account: RawKlueAccount,
  displayBundles: NormalizedBundle[],
  rawBundles: RawKlueBundle[],
): Record<string, BundleUsageHistory> {
  const result: Record<string, BundleUsageHistory> = {};
  const statsBundles = account.stats?.bundles ?? {};
  const historyBundles = account.history?.bundles ?? {};
  const rawUnitMap = new Map<string, Unit>();
  for (const rb of rawBundles) {
    rawUnitMap.set(rb.key, rb.unit);
  }

  for (const bundle of displayBundles) {
    const partKeys =
      bundle.parts.length > 0 ? bundle.parts.map((p) => p.key) : [bundle.key];

    // Aggregate daily & hourly usage across parts (converting units if consolidated)
    const dayTotals = new Map<string, number>();
    const hourTotals = new Map<string, number[]>();
    for (const key of partKeys) {
      const ledger = statsBundles[key];
      const sourceUnit = rawUnitMap.get(key) ?? bundle.unit;
      if (ledger?.days) {
        for (const [date, arr] of Object.entries(ledger.days)) {
          const used = Array.isArray(arr) && arr.length > 0 ? Number(arr[0]) || 0 : 0;
          const converted = inUnit(used, sourceUnit, bundle.unit);
          dayTotals.set(date, round3((dayTotals.get(date) ?? 0) + converted));
          if (Array.isArray(arr) && arr.length === 25) {
            const existingHours = hourTotals.get(date) ?? new Array<number>(24).fill(0);
            for (let h = 0; h < 24; h++) {
              existingHours[h] = round3(
                existingHours[h] + inUnit(Number(arr[h + 1]) || 0, sourceUnit, bundle.unit),
              );
            }
            hourTotals.set(date, existingHours);
          }
        }
      }
    }

    // Collect samples from primary bundle key (or first part key with history)
    const rawSamples =
      historyBundles[bundle.key] ??
      partKeys.map((k) => historyBundles[k]).find((s) => Array.isArray(s) && s.length > 0) ??
      [];
    const samples: HistorySamplePoint[] = rawSamples.map(([unixSec, rem, tot]) => ({
      at: new Date(unixSec * 1000).toISOString(),
      remaining: round3(rem),
      total: round3(tot),
    }));

    // Fallback: if stats are empty but we have history samples, derive daily & hourly deltas
    if (dayTotals.size === 0 && samples.length >= 2) {
      for (let i = 1; i < samples.length; i++) {
        const prev = samples[i - 1];
        const curr = samples[i];
        const delta = prev.remaining - curr.remaining;
        if (delta > 0 && Math.abs(curr.total - prev.total) <= prev.total * 0.01) {
          const dayKey = curr.at.slice(0, 10);
          dayTotals.set(dayKey, round3((dayTotals.get(dayKey) ?? 0) + delta));
          const hr = new Date(curr.at).getHours();
          const hrs = hourTotals.get(dayKey) ?? new Array<number>(24).fill(0);
          hrs[hr] = round3(hrs[hr] + delta);
          hourTotals.set(dayKey, hrs);
        }
      }
    }

    const sortedDates = Array.from(dayTotals.keys()).sort();
    const daily: DailyUsagePoint[] = sortedDates.slice(-45).map((date) => ({
      date,
      used: round3(dayTotals.get(date) ?? 0),
    }));

    // Flatten hourly usage across up to 45 recorded days (for Cycles/Months 24xN heatmap + recent hourly view)
    const hourly: HourlyUsagePoint[] = [];
    const recentDates = sortedDates.slice(-45);
    const lastTwoStart = Math.max(0, recentDates.length - 2);
    recentDates.forEach((date, idx) => {
      const hrs = hourTotals.get(date);
      if (!hrs) return;
      const includeZeros = idx >= lastTwoStart;
      for (let h = 0; h < 24; h++) {
        if (includeZeros || hrs[h] > 0) {
          hourly.push({
            date,
            hour: h,
            label: `${String(h).padStart(2, '0')}:00`,
            used: round3(hrs[h]),
          });
        }
      }
    });

    // Aggregate monthly totals across all recorded days
    const monthTotals = new Map<string, number>();
    for (const date of sortedDates) {
      const month = date.slice(0, 7);
      monthTotals.set(month, round3((monthTotals.get(month) ?? 0) + (dayTotals.get(date) ?? 0)));
    }
    const monthly: MonthlyUsagePoint[] = Array.from(monthTotals.keys())
      .sort()
      .slice(-14)
      .map((month) => ({
        month,
        used: round3(monthTotals.get(month) ?? 0),
      }));

    // Build billing cycle comparison points from stats.renewals + current cycle
    const renewalsSet = new Set<string>();
    for (const key of partKeys) {
      const rens = statsBundles[key]?.renewals;
      if (Array.isArray(rens)) {
        for (const r of rens as Array<[number, number] | string>) {
          if (Array.isArray(r) && typeof r[0] === 'number' && Number.isFinite(r[0])) {
            renewalsSet.add(new Date(r[0] * 1000).toISOString().slice(0, 10));
          } else if (typeof r === 'string' && r.length >= 10) {
            renewalsSet.add(r.slice(0, 10));
          }
        }
      }
    }
    const renewals = Array.from(renewalsSet).sort();
    const cycles: CycleUsagePoint[] = [];
    if (sortedDates.length > 0) {
      const boundaries = [
        sortedDates[0],
        ...renewals.filter((r) => r > sortedDates[0]),
        '9999-99-99',
      ];
      for (let i = 0; i < boundaries.length - 1; i++) {
        const start = boundaries[i];
        const end = boundaries[i + 1];
        let used = 0;
        let lastDay = start;
        for (const d of sortedDates) {
          if (d >= start && d < end) {
            used = round3(used + (dayTotals.get(d) ?? 0));
            lastDay = d;
          }
        }
        if (used > 0 || i === boundaries.length - 2) {
          const isCurrent = i === boundaries.length - 2;
          cycles.push({
            label: isCurrent ? 'Current' : start.slice(5),
            startDate: start,
            endDate: isCurrent ? (account.usage?.renews_at?.slice(0, 10) ?? lastDay) : end,
            used: isCurrent && used === 0 && bundle.used > 0 ? round3(bundle.used) : used,
          });
        }
      }
    } else if (bundle.used > 0) {
      cycles.push({
        label: 'Current',
        startDate: account.usage?.subscribed_at?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
        endDate: account.usage?.renews_at?.slice(0, 10) ?? '',
        used: round3(bundle.used),
      });
    }

    // Estimate average daily burn & run-out date
    const { avgPerDay, estimatedRunsOutAt } = estimateRunOut(account, bundle, daily);

    result[bundle.key] = {
      bundleKey: bundle.key,
      bundleName: bundle.name,
      bundleNameAr: bundle.nameAr,
      unit: bundle.unit,
      daily,
      hourly,
      cycles: cycles.slice(-12),
      monthly,
      samples: samples.slice(-120),
      avgPerDay,
      estimatedRunsOutAt,
    };
  }

  return result;
}

function estimateRunOut(
  account: RawKlueAccount,
  bundle: NormalizedBundle,
  daily: DailyUsagePoint[],
): { avgPerDay: number | null; estimatedRunsOutAt: string | null } {
  const nowMs = Date.now();
  let avgPerDay: number | null = null;

  const subStr = account.usage?.subscribed_at ?? bundle.startsAt;
  if (subStr && bundle.used > 0) {
    const subMs = Date.parse(subStr);
    if (!Number.isNaN(subMs) && subMs < nowMs) {
      const days = Math.max(1 / 24, (nowMs - subMs) / 86_400_000);
      avgPerDay = round3(bundle.used / days);
    }
  }

  if (avgPerDay === null && daily.length > 0) {
    const recent = daily.slice(-14);
    const totalUsed = recent.reduce((sum, d) => sum + d.used, 0);
    if (totalUsed > 0) {
      avgPerDay = round3(totalUsed / recent.length);
    }
  }

  let estimatedRunsOutAt: string | null = null;
  if (avgPerDay && avgPerDay > 0 && bundle.remaining > 0) {
    const daysLeft = bundle.remaining / avgPerDay;
    if (daysLeft < 3650) {
      const runOutMs = nowMs + daysLeft * 86_400_000;
      const endsStr = account.usage?.renews_at ?? bundle.expiresAt;
      const endsMs = endsStr ? Date.parse(endsStr) : Number.POSITIVE_INFINITY;
      if (runOutMs < endsMs) {
        estimatedRunsOutAt = new Date(runOutMs).toISOString();
      }
    }
  }

  return { avgPerDay, estimatedRunsOutAt };
}

function defaultAlertPrefs(): LineAlertPrefs {
  return {
    bundles: {},
    renewal: { enabled: true, value: 2, unit: 'days' },
    renewal_day: false,
  };
}

export function normalizeAccount(
  account: RawKlueAccount,
  settings: SharedTelecomSettings,
  refreshingIds: Set<string>,
): NormalizedLine {
  const usage = account.usage ?? null;
  const rawList = usage?.bundles ?? [];
  const consolidatedList =
    settings.consolidate && rawList.length > 0 ? consolidateRawBundles(rawList) : rawList;

  const alerts = account.alerts ?? defaultAlertPrefs();

  // Pick main bundle (matching Klue's Usage::main_for)
  const findMain = (list: RawKlueBundle[]): RawKlueBundle | null => {
    if (list.length === 0) return null;
    if (account.main_bundle) {
      const exact = list.find((b) => b.key === account.main_bundle);
      if (exact) return exact;
      const partMatch = list.find((b) => b.parts?.some((p) => p.key === account.main_bundle));
      if (partMatch) return partMatch;
    }
    return list[0];
  };

  const mainRaw = findMain(consolidatedList);
  const mainKey = mainRaw?.key ?? null;

  const bundles = consolidatedList.map((b) => normalizeBundle(b, alerts, b.key === mainKey));
  const rawBundles = rawList.map((b) => normalizeBundle(b, alerts, b.key === mainKey));
  const mainQuota = bundles.find((b) => b.key === mainKey) ?? bundles[0] ?? null;

  // Order bundles so mainQuota is first
  bundles.sort((a, b) => (a.key === mainKey ? -1 : b.key === mainKey ? 1 : 0));

  const balanceEgp = usage?.balance_egp ?? null;
  const owedEgp = usage?.owed_egp ?? null;
  const renewalEgp = usage?.renewal_egp ?? null;
  const paymentKind = usage?.info?.payment ?? null;

  let rechargeNeededEgp: number | null = null;
  let rechargeNeededWithVatEgp: number | null = null;
  if (paymentKind !== 'postpaid' && renewalEgp !== null && renewalEgp > 0) {
    const owedNoVat = owedEgp && owedEgp > 0 ? owedEgp / VAT_RATE : 0;
    const needed = Math.max(0, renewalEgp + owedNoVat - (balanceEgp ?? 0));
    rechargeNeededEgp = round2(needed);
    rechargeNeededWithVatEgp = round2(needed * VAT_RATE);
  }

  const renewsAt = usage?.renews_at ?? null;
  let isRenewalSoon = false;
  if (renewsAt && alerts.renewal.enabled) {
    const renewMs = Date.parse(renewsAt);
    const leadMs =
      alerts.renewal.unit === 'hours'
        ? alerts.renewal.value * 3_600_000
        : alerts.renewal.value * 86_400_000;
    if (!Number.isNaN(renewMs) && renewMs > Date.now() && Date.now() >= renewMs - leadMs) {
      isRenewalSoon = true;
    }
  }

  const lastError: NormalizedFetchError | null = account.last_error
    ? {
        type: account.last_error.type,
        detail: account.last_error.detail,
        message: formatFetchError(account.last_error.type, account.last_error.detail),
      }
    : null;

  const payments: NormalizedPayment[] = (usage?.payments ?? []).map((p) => ({
    at: p.at,
    amountEgp: round2(p.amount_egp),
    method: p.method ?? null,
    reference: p.reference ?? null,
    balanceAfter: p.balance_after !== undefined && p.balance_after !== null ? round2(p.balance_after) : null,
  }));

  const consumption: NormalizedConsumption | null = usage?.consumption
    ? {
        calls: usage.consumption.calls ?? null,
        callsOnnet: usage.consumption.calls_onnet ?? null,
        callsEgp: usage.consumption.calls_egp ?? null,
        sms: usage.consumption.sms ?? null,
      }
    : null;

  const displayName =
    account.nickname?.trim() ||
    account.owner_name?.trim() ||
    usage?.owner_name?.trim() ||
    prettyPhoneNumber(account.number);

  const isLowQuota = !account.archived && bundles.some((b) => b.isLowQuota);

  return {
    id: account.id,
    carrier: account.carrier,
    lineType: account.line,
    number: account.number,
    prettyNumber: prettyPhoneNumber(account.number),
    displayName,
    nickname: account.nickname ?? null,
    ownerName: account.owner_name ?? usage?.owner_name ?? null,
    archived: Boolean(account.archived),
    refreshInterval: account.refresh ?? null,
    effectiveRefreshInterval: account.refresh ?? settings.refresh,
    packageName: usage?.package_name ?? null,
    packageNameAr: usage?.package_name_ar ?? null,
    plan: usage?.info?.plan ?? null,
    planAr: usage?.info?.plan_ar ?? null,
    speed: usage?.info?.speed
      ? {
          downKbps: usage.info.speed.down_kbps,
          upKbps: usage.info.speed.up_kbps ?? null,
          throttledKbps: usage.info.speed.throttled_kbps ?? null,
        }
      : null,
    paymentKind,
    status: usage?.info?.status ?? null,
    since: usage?.info?.since ?? null,
    validUntil: usage?.info?.valid_until ?? null,
    balanceEgp,
    owedEgp,
    renewalEgp,
    rechargeNeededEgp,
    rechargeNeededWithVatEgp,
    subscribedAt: usage?.subscribed_at ?? null,
    renewsAt,
    fetchedAt: usage?.fetched_at ?? null,
    lastAttempt: account.last_attempt ?? null,
    blockedUntil: account.blocked_until ?? null,
    lastError,
    mainBundleKey: account.main_bundle ?? null,
    mainQuota,
    bundles,
    rawBundles,
    payments,
    consumption,
    alerts,
    isLowQuota,
    isRenewalSoon,
    refreshing: refreshingIds.has(account.id),
    usageHistory: buildUsageHistory(account, bundles, rawList),
  };
}

export function normalizeSyncResponse(sync: RawKlueSync): TelecomLinesResponse {
  const settings: SharedTelecomSettings = {
    refresh: sync.settings?.refresh ?? '1h',
    carrierOrder: sync.settings?.carrier_order ?? ['we', 'vodafone', 'orange', 'etisalat'],
    vatIncluded: Boolean(sync.settings?.vat_included),
    consolidate: sync.settings?.consolidate ?? true,
  };
  const refreshingSet = new Set(sync.refreshing ?? []);
  const orderMap = new Map<Carrier, number>(
    settings.carrierOrder.map((c, idx) => [c, idx]),
  );
  const lines = (sync.accounts ?? [])
    .map((acc) => normalizeAccount(acc, settings, refreshingSet))
    .sort((a, b) => {
      const oa = orderMap.get(a.carrier) ?? 99;
      const ob = orderMap.get(b.carrier) ?? 99;
      if (oa !== ob) return oa - ob;
      return a.displayName.localeCompare(b.displayName);
    });

  return {
    connected: true,
    configured: true,
    epoch: sync.epoch,
    rev: sync.rev,
    refreshing: sync.refreshing ?? [],
    refreshingAll: Boolean(sync.refreshing_all),
    settings,
    lines,
  };
}

export function normalizeHealthResponse(
  health: RawKlueHealth,
  klueHost: string,
  envManaged: boolean,
): TelecomStatusResponse {
  return {
    connected: true,
    configured: true,
    klueHost,
    envManaged,
    error: null,
    serverName: health.name,
    version: health.version,
    startedAt: health.started_at,
    now: health.now,
    linesCount: health.lines,
    failingCount: health.failing?.length ?? 0,
    failingIds: health.failing ?? [],
    lastRefresh: health.last_refresh ?? null,
    offline: Boolean(health.offline),
    timeZone: health.time_zone ?? null,
    diskFree: health.disk_free ?? null,
    problems: health.problems ?? [],
    devices: (health.devices ?? []).map((d) => ({
      id: d.id,
      name: d.name,
      version: d.version ?? null,
      firstSeen: d.first_seen,
      lastSeen: d.last_seen,
      connected: Boolean(d.connected),
      key: d.key ?? null,
    })),
    host: health.host
      ? {
          cpu: health.host.cpu ?? null,
          cores: health.host.cores,
          ramUsed: health.host.ram_used,
          ramTotal: health.host.ram_total,
        }
      : null,
    storage: health.storage
      ? {
          lines: health.storage.lines,
          settings: health.storage.settings,
          leftovers: health.storage.leftovers,
          diskTotal: health.storage.disk_total ?? null,
        }
      : null,
  };
}
