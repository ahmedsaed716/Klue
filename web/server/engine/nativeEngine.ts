import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type {
  AddLinePayload,
  Carrier,
  DiscoveredLine,
  GlobalAlertDefaults,
  LineAlertPrefs,
  LineGroup,
  LineType,
  NormalizedLine,
  RefreshEvery,
  ReportPeriod,
  TelecomLinesResponse,
  TelecomStatusResponse,
  UpdateLinePayload,
} from '../../shared/types.js';
import type { NativePortalPrefs, PortalDb } from '../db.js';
import {
  normalizeAccount,
  type RawKlueAccount,
  type RawKlueUsage,
} from '../normalizer.js';
import { CarrierFetchError } from './http.js';
import {
  type CarrierFetchContext,
  normalizeEgyptianNumber,
} from './carriers/helpers.js';
import { discoverWeOtherLines, fetchWeLine } from './carriers/we.js';
import { fetchVodafoneLine } from './carriers/vodafone.js';
import { discoverOrangeOtherLines, fetchOrangeLine } from './carriers/orange.js';
import { generateTelecomPdfReport } from './pdfReport.js';
import { WeCaptchaOnnxSolver } from './captchaModel.js';
import { ChannelsManager } from './channels/manager.js';
import { PortalLogBuffer } from './logBuffer.js';
import { buildKlueExport, unsealKlueExportPasswords } from './transfer.js';

const CAPTCHA_WAIT_MS = 180_000;
const SCHEDULER_TICK_MS = 60_000;
const GROUPS_SETTINGS_KEY = 'native_telecom_groups';

function refreshIntervalMs(every: RefreshEvery): number {
  switch (every) {
    case '15m':
      return 15 * 60_000;
    case '1h':
      return 60 * 60_000;
    case '3h':
      return 3 * 60 * 60_000;
    case '6h':
      return 6 * 60 * 60_000;
  }
}

export type CarrierFetcher = (
  carrier: Carrier,
  lineType: LineType,
  signInNumber: string,
  targetNumber: string | null,
  password: string,
  ctx: CarrierFetchContext,
) => Promise<RawKlueUsage>;

export const defaultCarrierFetcher: CarrierFetcher = async (
  carrier,
  lineType,
  signInNumber,
  targetNumber,
  password,
  ctx,
) => {
  if (carrier === 'we') {
    return fetchWeLine(lineType, signInNumber, targetNumber, password, ctx);
  }
  if (carrier === 'vodafone') {
    if (lineType !== 'mobile') throw new CarrierFetchError('unsupported');
    return fetchVodafoneLine(signInNumber, password, ctx);
  }
  if (carrier === 'orange') {
    if (lineType === 'voice') throw new CarrierFetchError('unsupported');
    return fetchOrangeLine(lineType, signInNumber, password, ctx);
  }
  throw new CarrierFetchError('unsupported');
};

function signInLineType(carrier: Carrier, lineType: LineType): LineType {
  if (carrier === 'orange') return 'mobile';
  if (carrier === 'we') return 'landline';
  return lineType;
}

const GLOBAL_ALERTS_KEY = 'native_global_alerts';

function defaultGlobalAlerts(): GlobalAlertDefaults {
  return {
    mainQuotaEnabled: true,
    mainQuotaValue: 10,
    mainQuotaMore: [],
    otherBundlesEnabled: true,
    renewalEnabled: true,
    renewalValue: 2,
    renewalUnit: 'days',
    renewalDay: true,
  };
}

function defaultAlertsForUsage(
  usage: RawKlueUsage | null,
  defaults: GlobalAlertDefaults = defaultGlobalAlerts(),
): LineAlertPrefs {
  const bundles: LineAlertPrefs['bundles'] = {};
  if (usage?.bundles) {
    usage.bundles.forEach((b, idx) => {
      const isMain = idx === 0;
      const enabled = isMain ? defaults.mainQuotaEnabled : defaults.otherBundlesEnabled;
      bundles[b.key] = {
        enabled,
        value: defaults.mainQuotaValue,
        mode: 'percent',
        more: isMain
          ? defaults.mainQuotaMore.map((v) => ({ value: v, mode: 'percent' as const }))
          : [],
      };
    });
  }
  return {
    bundles,
    renewal: {
      enabled: defaults.renewalEnabled,
      value: defaults.renewalValue,
      unit: defaults.renewalUnit,
    },
    renewal_day: defaults.renewalDay,
  };
}

/**
 * Records samples and updates daily + 24-hour usage buckets (`[dayTotal, h0..h23]`),
 * matching `klue_core::stats::Day`.
 */
function recordHistoryAndStats(
  account: RawKlueAccount,
  usage: RawKlueUsage,
): {
  history: NonNullable<RawKlueAccount['history']>;
  stats: NonNullable<RawKlueAccount['stats']>;
} {
  const history = {
    bundles: { ...(account.history?.bundles ?? {}) },
  };
  const stats = {
    bundles: { ...(account.stats?.bundles ?? {}) },
  };

  const atSec = Math.floor(Date.parse(usage.fetched_at) / 1000) || Math.floor(Date.now() / 1000);
  const atDate = new Date(atSec * 1000);
  const dayKey = atDate.toISOString().slice(0, 10);
  const hourIdx = atDate.getHours();
  const cutoffSec = atSec - 62 * 86400;

  for (const b of usage.bundles) {
    const prevList = Array.isArray(history.bundles[b.key]) ? [...history.bundles[b.key]] : [];
    const last = prevList.at(-1);

    if (last) {
      const [, prevRem, prevTotal] = last;
      const slack = Math.max(prevTotal * 0.002, 1e-6);
      const renewed =
        b.remaining > prevRem + slack || Math.abs(b.total - prevTotal) > slack;
      const ledger = stats.bundles[b.key]
        ? {
            days: { ...(stats.bundles[b.key].days ?? {}) },
            renewals: [...(stats.bundles[b.key].renewals ?? [])],
            seen: atSec,
          }
        : { days: {}, renewals: [], seen: atSec };

      if (renewed) {
        ledger.renewals.push([atSec, b.total]);
      } else if (prevRem > b.remaining) {
        const delta = Math.round((prevRem - b.remaining) * 1000) / 1000;
        const existingArr = ledger.days[dayKey];
        const dayArr =
          Array.isArray(existingArr) && existingArr.length === 25
            ? [...existingArr]
            : [existingArr?.[0] ?? 0, ...new Array<number>(24).fill(0)];
        dayArr[0] = Math.round((dayArr[0] + delta) * 1000) / 1000;
        dayArr[1 + hourIdx] = Math.round((dayArr[1 + hourIdx] + delta) * 1000) / 1000;
        ledger.days[dayKey] = dayArr;
      }
      stats.bundles[b.key] = ledger;
    } else if (!stats.bundles[b.key]) {
      stats.bundles[b.key] = { days: {}, renewals: [], seen: atSec };
    }

    if (!last || Math.abs(atSec - last[0]) >= 60 || last[1] !== b.remaining) {
      prevList.push([atSec, b.remaining, b.total]);
    }
    history.bundles[b.key] = prevList.filter(([ts]) => ts >= cutoffSec);
  }

  return { history, stats };
}

export class NativeTelecomEngine {
  public readonly events = new EventEmitter();
  public readonly captchaSolver: WeCaptchaOnnxSolver;
  public readonly channels: ChannelsManager;
  public readonly logs = new PortalLogBuffer();
  private readonly db: PortalDb;
  private readonly fetcher: CarrierFetcher;
  private readonly startedAt = new Date().toISOString();
  private readonly epoch = `native-${crypto.randomUUID().slice(0, 8)}`;
  private rev = 1;
  private refreshingIds = new Set<string>();
  private refreshingAllFlag = false;
  private pendingCaptchas = new Map<
    string,
    { resolve: (code: string | null) => void; timer: NodeJS.Timeout }
  >();
  private scheduler: NodeJS.Timeout | null = null;

  constructor(
    db: PortalDb,
    fetcher: CarrierFetcher = defaultCarrierFetcher,
    enableScheduler = true,
  ) {
    this.db = db;
    this.fetcher = fetcher;
    this.captchaSolver = new WeCaptchaOnnxSolver();
    this.events.setMaxListeners(100);
    this.logs.events.on('log', (entry) => {
      this.events.emit('event', { type: 'log', entry });
    });
    this.logs.info(
      'engine',
      `Native telecom engine started (ONNX captcha solver: ${this.captchaSolver.isAvailable() ? 'ready' : 'unavailable'})`,
    );

    this.channels = new ChannelsManager({
      db,
      getLang: () => this.db.getNativePrefs().reportLang,
      getServerName: () => this.db.getNativePrefs().serverName,
      getLines: () => this.getLines().lines,
      generatePdf: (lines: NormalizedLine[]) =>
        generateTelecomPdfReport(
          this.db.getNativePrefs().serverName,
          lines,
          this.db.getNativePrefs().reportPeriod,
          this.db.getNativePrefs().reportLang,
        ),
      triggerRefresh: (ids) => this.triggerRefresh(ids),
      answerCaptcha: (id, code) => this.answerCaptcha(id, code),
      isCaptchaModelLoaded: () => this.captchaSolver.isAvailable(),
      startBot: enableScheduler,
    });

    if (enableScheduler) {
      this.scheduler = setInterval(() => {
        void this.refreshDue();
        void this.channels.dispatchDailyReportsIfDue(this.db.getNativePrefs().dailyAt);
      }, SCHEDULER_TICK_MS);
      this.scheduler.unref?.();
    }
  }

  public close(): void {
    if (this.scheduler) {
      clearInterval(this.scheduler);
      this.scheduler = null;
    }
    this.channels.close();
    for (const [id, pending] of this.pendingCaptchas) {
      clearTimeout(pending.timer);
      pending.resolve(null);
      this.pendingCaptchas.delete(id);
    }
  }

  private bumpRev(): void {
    this.rev++;
    this.events.emit('event', { type: 'rev', epoch: this.epoch, rev: this.rev });
  }

  private emitRefreshing(): void {
    this.events.emit('event', {
      type: 'refreshing',
      ids: Array.from(this.refreshingIds),
      all: this.refreshingAllFlag,
    });
  }

  public getSnapshotState() {
    return {
      epoch: this.epoch,
      rev: this.rev,
      refreshing: Array.from(this.refreshingIds),
      refreshingAll: this.refreshingAllFlag,
    };
  }

  private makeFetchContext(): CarrierFetchContext {
    return {
      solveCaptcha: this.captchaSolver.isAvailable()
        ? async (imageBuf: Buffer) => {
            const ans = await this.captchaSolver.solve(imageBuf);
            if (ans) {
              this.logs.debug('captcha::onnx', `Auto-solved WE captcha (${ans.length} chars)`);
            } else {
              this.logs.debug('captcha::onnx', 'Low confidence on WE captcha — rerolling');
            }
            return ans;
          }
        : undefined,
      askCaptcha: (imageBuf: Buffer) => this.requestCaptcha(imageBuf),
    };
  }

  public requestCaptcha(imageBuf: Buffer): Promise<string | null> {
    const id = crypto.randomUUID().replace(/-/g, '');
    const image = imageBuf.toString('base64');

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingCaptchas.delete(id)) {
          this.events.emit('event', { type: 'captcha_done', id });
          resolve(null);
        }
      }, CAPTCHA_WAIT_MS);

      this.pendingCaptchas.set(id, { resolve, timer });
      this.events.emit('event', { type: 'captcha', id, image });
      // Also forward captcha photo to linked Telegram chats so admins can reply remotely!
      void this.channels.telegram.broadcastCaptcha(id, imageBuf);
    });
  }

  public answerCaptcha(id: string, code: string | null): boolean {
    const pending = this.pendingCaptchas.get(id);
    if (!pending) return false;
    this.pendingCaptchas.delete(id);
    clearTimeout(pending.timer);
    this.events.emit('event', { type: 'captcha_done', id });
    pending.resolve(code);
    return true;
  }

  public getStatus(): TelecomStatusResponse {
    const prefs = this.db.getNativePrefs();
    const rows = this.db.listTelecomLines();
    const active = rows.filter((r) => !r.account.archived);
    const failingIds = active.filter((r) => Boolean(r.account.last_error)).map((r) => r.account.id);
    const fetchedTimes = active
      .map((r) => r.account.usage?.fetched_at)
      .filter((t): t is string => Boolean(t))
      .sort();

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const cpus = os.cpus();

    const channelErrors = this.channels.getConfigResponse().errors;
    const problems: TelecomStatusResponse['problems'] = [];
    if (failingIds.length > 0) {
      problems.push({ kind: 'lines_failing', count: failingIds.length });
    }
    for (const [channel, error] of Object.entries(channelErrors)) {
      problems.push({ kind: 'channel', channel, error });
    }

    return {
      connected: true,
      configured: true,
      klueHost: 'local-node-engine',
      envManaged: false,
      error: null,
      serverName: prefs.serverName,
      version: 'native-1.0.0',
      startedAt: this.startedAt,
      now: new Date().toISOString(),
      linesCount: active.length,
      failingCount: failingIds.length,
      failingIds,
      lastRefresh: fetchedTimes.at(-1) ?? null,
      offline: false,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Cairo',
      diskFree: null,
      problems,
      devices: [
        {
          id: 'native-engine',
          name: 'Node.js Native Engine',
          version: process.version,
          firstSeen: this.startedAt,
          lastSeen: new Date().toISOString(),
          connected: true,
          key: null,
        },
      ],
      host: {
        cpu: Math.round((os.loadavg()[0] || 0) * 10) / 10,
        cores: cpus.length || 1,
        ramUsed: Math.max(0, totalMem - freeMem),
        ramTotal: totalMem,
      },
      storage: null,
    };
  }

  public getLines(): TelecomLinesResponse {
    const prefs = this.db.getNativePrefs();
    const rows = this.db.listTelecomLines();
    const orderMap = new Map<Carrier, number>(
      (prefs.shared.carrierOrder ?? ['we', 'vodafone', 'orange', 'etisalat']).map((c, i) => [c, i]),
    );
    const lines = rows
      .map((r) => normalizeAccount(r.account, prefs.shared, this.refreshingIds))
      .sort((a, b) => {
        const oa = orderMap.get(a.carrier) ?? 99;
        const ob = orderMap.get(b.carrier) ?? 99;
        if (oa !== ob) return oa - ob;
        return a.displayName.localeCompare(b.displayName);
      });
    return {
      connected: true,
      configured: true,
      epoch: this.epoch,
      rev: this.rev,
      refreshing: Array.from(this.refreshingIds),
      refreshingAll: this.refreshingAllFlag,
      settings: prefs.shared,
      lines,
    };
  }

  public async verifyAndAddLine(
    payload: AddLinePayload,
  ): Promise<{ id?: string; verified: true; usage: RawKlueUsage }> {
    const signInType = signInLineType(payload.carrier, payload.lineType);
    const normalizedSignIn = normalizeEgyptianNumber(payload.number, signInType);

    const usage = await this.fetcher(
      payload.carrier,
      payload.lineType,
      normalizedSignIn,
      null,
      payload.password,
      this.makeFetchContext(),
    );

    if (payload.verifyOnly) {
      return { verified: true, usage };
    }

    let lineNumber = normalizedSignIn;
    let loginNumber: string | null = null;
    if (signInType !== payload.lineType) {
      loginNumber = normalizedSignIn;
      const returnedNum = usage.info?.number;
      if (returnedNum) {
        try {
          lineNumber = normalizeEgyptianNumber(returnedNum, payload.lineType);
        } catch {
          lineNumber = returnedNum;
        }
      }
    }

    const dup = this.db.findTelecomLineByNumber(payload.carrier, payload.lineType, lineNumber);
    if (dup) {
      throw new CarrierFetchError('already_added', { archived: dup.archived === 1 });
    }

    const alerts = defaultAlertsForUsage(usage, this.getGlobalAlerts());
    const initialHistory: NonNullable<RawKlueAccount['history']> = { bundles: {} };
    const atSec = Math.floor(Date.parse(usage.fetched_at) / 1000) || Math.floor(Date.now() / 1000);
    for (const b of usage.bundles) {
      initialHistory.bundles![b.key] = [[atSec, b.remaining, b.total]];
    }

    const id = this.db.insertTelecomLine({
      carrier: payload.carrier,
      lineType: payload.lineType,
      number: lineNumber,
      login: loginNumber,
      nickname: payload.nickname?.trim() || null,
      ownerName: usage.owner_name ?? null,
      password: payload.password,
      alerts,
      usage,
      history: initialHistory,
      stats: { bundles: {} },
    });

    this.bumpRev();
    return { id, verified: true, usage };
  }

  /**
   * Auto-discovers sibling lines on the same WE or Orange account (e.g. WE Ardy Landline
   * & WE Mobile on a My WE account, or Orange DSL <-> Mobile on My Orange).
   */
  public async discoverOtherLines(input: {
    carrier: Exclude<Carrier, 'etisalat'>;
    lineType: LineType;
    number: string;
    password: string;
  }): Promise<DiscoveredLine[]> {
    const ctx = this.makeFetchContext();
    let found: Array<{ lineType: LineType; number: string; usage: RawKlueUsage }> = [];

    if (input.carrier === 'we') {
      const normalized = normalizeEgyptianNumber(input.number, 'landline');
      found = await discoverWeOtherLines(input.lineType, normalized, normalized, input.password, ctx);
    } else if (input.carrier === 'orange') {
      const normalized = normalizeEgyptianNumber(input.number, 'mobile');
      found = await discoverOrangeOtherLines(input.lineType, normalized, input.password, ctx);
    }

    return found.map((item) => {
      const exists = Boolean(
        this.db.findTelecomLineByNumber(input.carrier, item.lineType, item.number),
      );
      const first = item.usage.bundles[0];
      return {
        carrier: input.carrier,
        lineType: item.lineType,
        number: item.number,
        packageName: item.usage.package_name ?? null,
        balanceEgp: item.usage.balance_egp ?? null,
        mainSummary: first
          ? `${first.remaining.toFixed(1)} / ${first.total.toFixed(1)} ${first.unit.toUpperCase()}`
          : null,
        alreadyAdded: exists,
      };
    });
  }

  private async evaluateAndDispatchAlerts(id: string): Promise<void> {
    const entry = this.db.getTelecomLine(id);
    if (!entry || entry.account.archived) return;
    const prefs = this.db.getNativePrefs();
    const norm = normalizeAccount(entry.account, prefs.shared, new Set());

    let fired: string[] = [];
    try {
      fired = JSON.parse(entry.row.fired_json || '[]') as string[];
    } catch {
      fired = [];
    }
    const firedSet = new Set(fired);
    let dirty = false;

    // 1. Multi-threshold bundle low-quota alerts
    for (const bundle of norm.bundles) {
      if (bundle.state === 'inactive' || bundle.total <= 0) continue;
      const pref = norm.alerts.bundles[bundle.key];
      if (!pref?.enabled) continue;

      const allThresholds = [
        { value: pref.value, mode: pref.mode, tag: '' },
        ...(pref.more ?? []).map((t) => ({
          value: t.value,
          mode: t.mode,
          tag: t.mode === 'percent' ? `${t.value}%` : `${t.value}`,
        })),
      ]
        .map((t) => ({
          units: t.mode === 'percent' ? (bundle.total * t.value) / 100 : t.value,
          tag: t.tag,
        }))
        .sort((a, b) => a.units - b.units); // lowest threshold first

      const hit = allThresholds.find((t) => bundle.remaining <= t.units);
      if (!hit) continue;

      const expKey = bundle.expiresAt ? String(Math.floor(Date.parse(bundle.expiresAt) / 1000)) : '-';
      const alertKey = hit.tag
        ? `quota:${bundle.key}:${expKey}:at:${hit.tag}`
        : `quota:${bundle.key}:${expKey}`;
      if (firedSet.has(alertKey)) continue;

      firedSet.add(alertKey);
      dirty = true;
      this.events.emit('event', {
        type: 'alert',
        event: {
          kind: 'quota_low',
          account_id: id,
          bundle: { name: bundle.name, key: bundle.key },
          threshold: hit.units,
        },
      });
      void this.channels.dispatchAlert({
        kind: 'quota_low',
        line: norm,
        bundleName: bundle.name,
        remaining: bundle.remaining,
        total: bundle.total,
        unit: bundle.unit,
        pct: bundle.remainingPct,
        threshold: hit.units,
      });
    }

    // 2. Renewal soon & renewal day alerts
    if (norm.renewsAt) {
      const renewMs = Date.parse(norm.renewsAt);
      const nowMs = Date.now();
      if (!Number.isNaN(renewMs) && renewMs > nowMs) {
        const renewKeyTs = Math.floor(renewMs / 1000);
        if (norm.isRenewalSoon) {
          const key = `renew:${renewKeyTs}`;
          if (!firedSet.has(key)) {
            firedSet.add(key);
            dirty = true;
            this.events.emit('event', {
              type: 'alert',
              event: { kind: 'renewal_soon', account_id: id, renews_at: norm.renewsAt },
            });
            void this.channels.dispatchAlert({
              kind: 'renewal_soon',
              line: norm,
              renewsAt: norm.renewsAt,
            });
          }
        }
        const sameDay =
          new Date(nowMs).toISOString().slice(0, 10) ===
          new Date(renewMs).toISOString().slice(0, 10);
        if (norm.alerts.renewal_day && sameDay) {
          const key = `renewday:${renewKeyTs}`;
          if (!firedSet.has(key)) {
            firedSet.add(key);
            dirty = true;
            this.events.emit('event', {
              type: 'alert',
              event: { kind: 'renewal_today', account_id: id, renews_at: norm.renewsAt },
            });
            void this.channels.dispatchAlert({
              kind: 'renewal_today',
              line: norm,
              renewsAt: norm.renewsAt,
            });
          }
        }
      }
    }

    if (dirty) {
      const trimmed = Array.from(firedSet).slice(-64);
      this.db.updateTelecomLineState(id, { fired: trimmed });
    }
  }

  public async refreshLine(id: string): Promise<void> {
    if (this.refreshingIds.has(id)) return;
    const entry = this.db.getTelecomLine(id);
    if (!entry) return;

    const password = this.db.getTelecomPassword(id);
    if (!password) {
      this.db.updateTelecomLineState(id, {
        lastError: new CarrierFetchError('no_password').toRaw(),
        lastAttempt: new Date().toISOString(),
      });
      this.bumpRev();
      return;
    }

    this.refreshingIds.add(id);
    this.emitRefreshing();
    this.logs.info(
      `carrier::${entry.account.carrier}`,
      `Refreshing ${entry.account.carrier.toUpperCase()} ${entry.account.number}...`,
    );

    try {
      const signIn = entry.account.login ?? entry.account.number;
      const usage = await this.fetcher(
        entry.account.carrier,
        entry.account.line,
        signIn,
        entry.account.number,
        password,
        this.makeFetchContext(),
      );

      const { history, stats } = recordHistoryAndStats(entry.account, usage);
      const alerts = entry.account.alerts ?? defaultAlertsForUsage(usage);
      for (const b of usage.bundles) {
        if (!alerts.bundles[b.key]) {
          const tenth = Math.round(b.total * 0.1);
          alerts.bundles[b.key] = {
            enabled: false,
            value: b.unit === 'gb' ? Math.max(1, tenth) : Math.max(0, tenth),
            mode: 'amount',
            more: [],
          };
        }
      }

      this.db.updateTelecomLineState(id, {
        ownerName: usage.owner_name ?? entry.account.owner_name ?? null,
        usage,
        lastError: null,
        lastAttempt: new Date().toISOString(),
        blockedUntil: null,
        alerts,
        history,
        stats,
      });

      this.logs.info(
        `carrier::${entry.account.carrier}`,
        `Updated ${entry.account.number} (${usage.bundles.length} bundle(s), balance ${usage.balance_egp ?? '—'} EGP)`,
      );

      await this.evaluateAndDispatchAlerts(id);
    } catch (err) {
      const fetchErr =
        err instanceof CarrierFetchError
          ? err
          : new CarrierFetchError('network', err instanceof Error ? err.message : String(err));
      const blockedUntil =
        fetchErr.type === 'captcha_blocked' && typeof fetchErr.detail === 'string'
          ? fetchErr.detail
          : null;
      this.logs.error(
        `carrier::${entry.account.carrier}`,
        `Refresh failed for ${entry.account.number}: ${fetchErr.message}`,
      );
      this.db.updateTelecomLineState(id, {
        lastError: fetchErr.toRaw(),
        lastAttempt: new Date().toISOString(),
        blockedUntil,
      });
    } finally {
      this.refreshingIds.delete(id);
      this.emitRefreshing();
      this.bumpRev();
    }
  }

  public triggerRefresh(ids: string[] | null): void {
    const rows = this.db.listTelecomLines().filter((r) => !r.account.archived);
    const targetIds = ids
      ? ids.filter((id) => rows.some((r) => r.account.id === id))
      : rows.map((r) => r.account.id);
    const isAll = ids === null;

    void (async () => {
      if (isAll) {
        this.refreshingAllFlag = true;
        this.emitRefreshing();
      }
      try {
        for (const id of targetIds) {
          await this.refreshLine(id);
        }
      } finally {
        if (isAll) {
          this.refreshingAllFlag = false;
          this.emitRefreshing();
        }
      }
    })();
  }

  public async refreshDue(): Promise<void> {
    const prefs = this.db.getNativePrefs();
    const rows = this.db.listTelecomLines();
    const now = Date.now();

    for (const { account } of rows) {
      if (account.archived || this.refreshingIds.has(account.id)) continue;
      if (account.blocked_until && Date.parse(account.blocked_until) > now) continue;
      const every = account.refresh ?? prefs.shared.refresh;
      const lastTs = account.last_attempt ? Date.parse(account.last_attempt) : 0;
      if (now - lastTs >= refreshIntervalMs(every)) {
        await this.refreshLine(account.id);
      }
    }
  }

  public updateLine(id: string, patch: UpdateLinePayload): boolean {
    const existing = this.db.getTelecomLine(id);
    if (!existing) return false;

    let alerts = existing.account.alerts ?? {
      bundles: {},
      renewal: { enabled: true, value: 2, unit: 'days' },
      renewal_day: false,
    };
    let clearFired = false;
    if (patch.alerts !== undefined) {
      alerts = patch.alerts;
      clearFired = true; // re-arm alerts when thresholds change
    } else if (patch.reminderOn !== undefined) {
      alerts = {
        ...alerts,
        renewal: { ...alerts.renewal, enabled: Boolean(patch.reminderOn) },
      };
    }

    const ok = this.db.updateTelecomLineMeta(id, {
      nickname: patch.nickname,
      refreshInterval: patch.refresh,
      archived: patch.archived,
      mainBundle: patch.mainBundle,
      alerts,
    });
    if (ok && typeof patch.password === 'string' && patch.password.length > 0) {
      this.db.updateTelecomPassword(id, patch.password);
      this.logs.info('vault', `Updated encrypted carrier password for ${existing.account.number}`);
      this.triggerRefresh([id]);
    }
    if (ok && clearFired) {
      this.db.updateTelecomLineState(id, { fired: [] });
    }
    if (ok) this.bumpRev();
    return ok;
  }

  public deleteLine(id: string): boolean {
    const ok = this.db.deleteTelecomLine(id);
    if (ok) {
      // Remove line from any custom groups
      const groups = this.listGroups();
      const cleaned = groups.map((g) => ({
        ...g,
        lineIds: g.lineIds.filter((lid) => lid !== id),
        extraBundles: (g.extraBundles ?? []).filter((b) => b.lineId !== id),
      }));
      this.saveGroups(cleaned);
      this.bumpRev();
    }
    return ok;
  }

  // ── Custom Home Groups / Tabs ──────────────────────────────────────────────

  public listGroups(): LineGroup[] {
    const raw = this.db.getSetting(GROUPS_SETTINGS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as LineGroup[]) : [];
    } catch {
      return [];
    }
  }

  private saveGroups(groups: LineGroup[]): void {
    this.db.setSetting(GROUPS_SETTINGS_KEY, JSON.stringify(groups), false);
  }

  private sanitizeExtraBundles(
    raw?: Array<{ lineId?: unknown; bundleKey?: unknown }>,
  ): Array<{ lineId: string; bundleKey: string }> {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: Array<{ lineId: string; bundleKey: string }> = [];
    for (const item of raw) {
      const lineId = typeof item?.lineId === 'string' ? item.lineId.trim() : '';
      const bundleKey = typeof item?.bundleKey === 'string' ? item.bundleKey.trim() : '';
      if (!lineId || !bundleKey) continue;
      const k = `${lineId}::${bundleKey}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ lineId, bundleKey });
    }
    return out;
  }

  public createGroup(
    name: string,
    lineIds: string[],
    extraBundles?: Array<{ lineId: string; bundleKey: string }>,
  ): LineGroup {
    const groups = this.listGroups();
    const group: LineGroup = {
      id: crypto.randomUUID().slice(0, 8),
      name: name.trim() || 'Group',
      lineIds: Array.from(new Set(lineIds)),
      extraBundles: this.sanitizeExtraBundles(extraBundles),
    };
    groups.push(group);
    this.saveGroups(groups);
    this.bumpRev();
    return group;
  }

  public updateGroup(
    id: string,
    patch: {
      name?: string;
      lineIds?: string[];
      extraBundles?: Array<{ lineId: string; bundleKey: string }>;
    },
  ): LineGroup | null {
    const groups = this.listGroups();
    const idx = groups.findIndex((g) => g.id === id);
    if (idx === -1) return null;
    groups[idx] = {
      ...groups[idx],
      name: patch.name !== undefined ? patch.name.trim() || groups[idx].name : groups[idx].name,
      lineIds: patch.lineIds !== undefined ? Array.from(new Set(patch.lineIds)) : groups[idx].lineIds,
      extraBundles:
        patch.extraBundles !== undefined
          ? this.sanitizeExtraBundles(patch.extraBundles)
          : (groups[idx].extraBundles ?? []),
    };
    this.saveGroups(groups);
    this.bumpRev();
    return groups[idx];
  }

  public deleteGroup(id: string): boolean {
    const groups = this.listGroups();
    const next = groups.filter((g) => g.id !== id);
    if (next.length === groups.length) return false;
    this.saveGroups(next);
    this.bumpRev();
    return true;
  }

  // ── JSON Export / Import Backup ────────────────────────────────────────────

  // ── Global Default Alerts ("Alerts for all numbers") ────────────────────────
  public getGlobalAlerts(): GlobalAlertDefaults {
    const raw = this.db.getSetting(GLOBAL_ALERTS_KEY);
    const def = defaultGlobalAlerts();
    if (!raw) return def;
    try {
      const parsed = JSON.parse(raw) as Partial<GlobalAlertDefaults>;
      return {
        mainQuotaEnabled:
          typeof parsed.mainQuotaEnabled === 'boolean'
            ? parsed.mainQuotaEnabled
            : def.mainQuotaEnabled,
        mainQuotaValue:
          typeof parsed.mainQuotaValue === 'number' && Number.isFinite(parsed.mainQuotaValue)
            ? Math.max(1, Math.min(99, parsed.mainQuotaValue))
            : def.mainQuotaValue,
        mainQuotaMore: Array.isArray(parsed.mainQuotaMore)
          ? parsed.mainQuotaMore
              .map((n) => Number(n))
              .filter((n) => Number.isFinite(n) && n >= 1 && n <= 99)
          : [],
        otherBundlesEnabled:
          typeof parsed.otherBundlesEnabled === 'boolean'
            ? parsed.otherBundlesEnabled
            : def.otherBundlesEnabled,
        renewalEnabled:
          typeof parsed.renewalEnabled === 'boolean' ? parsed.renewalEnabled : def.renewalEnabled,
        renewalValue:
          typeof parsed.renewalValue === 'number' && Number.isFinite(parsed.renewalValue)
            ? Math.max(1, Math.round(parsed.renewalValue))
            : def.renewalValue,
        renewalUnit: parsed.renewalUnit === 'hours' ? 'hours' : 'days',
        renewalDay: typeof parsed.renewalDay === 'boolean' ? parsed.renewalDay : def.renewalDay,
      };
    } catch {
      return def;
    }
  }

  public saveGlobalAlerts(patch: Partial<GlobalAlertDefaults>): GlobalAlertDefaults {
    const curr = this.getGlobalAlerts();
    const next: GlobalAlertDefaults = {
      ...curr,
      ...patch,
      mainQuotaValue: Math.max(1, Math.min(99, Number(patch.mainQuotaValue ?? curr.mainQuotaValue) || 10)),
      mainQuotaMore: Array.isArray(patch.mainQuotaMore)
        ? patch.mainQuotaMore
            .map((n) => Number(n))
            .filter((n) => Number.isFinite(n) && n >= 1 && n <= 99)
        : curr.mainQuotaMore,
      renewalValue: Math.max(1, Math.round(Number(patch.renewalValue ?? curr.renewalValue) || 2)),
      renewalUnit: (patch.renewalUnit ?? curr.renewalUnit) === 'hours' ? 'hours' : 'days',
    };
    this.db.setSetting(GLOBAL_ALERTS_KEY, JSON.stringify(next), false);
    this.bumpRev();
    return next;
  }

  public applyGlobalAlertsToAll(patch?: Partial<GlobalAlertDefaults>): {
    updated: number;
    defaults: GlobalAlertDefaults;
  } {
    const defaults = patch ? this.saveGlobalAlerts(patch) : this.getGlobalAlerts();
    const rows = this.db.listTelecomLines();
    let updated = 0;
    for (const { account } of rows) {
      const nextAlerts = defaultAlertsForUsage(account.usage ?? null, defaults);
      this.db.updateTelecomLineMeta(account.id, { alerts: nextAlerts });
      this.db.updateTelecomLineState(account.id, { fired: [] });
      updated++;
    }
    this.bumpRev();
    return { updated, defaults };
  }

  public exportBackup(opts?: { ids?: string[]; passphrase?: string | null }) {
    const idFilter = opts?.ids && opts.ids.length > 0 ? new Set(opts.ids) : null;
    const rows = this.db
      .listTelecomLines()
      .filter(({ account }) => !idFilter || idFilter.has(account.id));
    const accountsWithPasswords = rows.map(({ account }) => ({
      account,
      password: opts?.passphrase ? this.db.getTelecomPassword(account.id) : null,
    }));
    const exported = buildKlueExport({
      accounts: accountsWithPasswords,
      appVersion: 'native-1.0.0',
      passphrase: opts?.passphrase ?? null,
      extras: {
        preferences: this.db.getNativePrefs(),
        globalAlerts: this.getGlobalAlerts(),
        groups: this.listGroups(),
      },
    });
    this.logs.info(
      'transfer',
      `Exported ${exported.lines.length} line(s) (${exported.seal ? 'passphrase-sealed .klue' : 'unsealed .klue'})`,
    );
    return exported;
  }

  public importBackup(
    payload: {
      format?: string;
      seal?: { kdf: string; m_cost: number; t_cost: number; p_cost: number; salt: string };
      preferences?: Partial<NativePortalPrefs>;
      globalAlerts?: Partial<GlobalAlertDefaults>;
      groups?: LineGroup[];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lines?: Array<Record<string, any>>;
      // Also accept Klue desktop's `accounts` export shape
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      accounts?: Array<Record<string, any>>;
    },
    passphrase?: string | null,
  ): { importedLines: number; mergedLines: number; importedGroups: number; restoredPasswords: number } {
    let importedLines = 0;
    let mergedLines = 0;
    let restoredPasswords = 0;

    const items = Array.isArray(payload.lines)
      ? payload.lines
      : Array.isArray(payload.accounts)
        ? payload.accounts
        : [];

    const unsealedPasswords = unsealKlueExportPasswords(
      {
        seal: payload.seal,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        lines: items as any,
      },
      passphrase,
    );

    if (payload.preferences?.shared) {
      this.updatePrefs({
        refresh: payload.preferences.shared.refresh,
        vatIncluded: payload.preferences.shared.vatIncluded,
        consolidate: payload.preferences.shared.consolidate,
        carrierOrder: payload.preferences.shared.carrierOrder,
      });
    }
    if (payload.globalAlerts) {
      this.saveGlobalAlerts(payload.globalAlerts);
    }

    const globalDefaults = this.getGlobalAlerts();

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const lineType = item?.line ?? item?.lineType;
      if (!item?.carrier || !lineType || !item?.number) continue;
      const decryptedPassword = unsealedPasswords[idx] ?? '';
      const existing = this.db.findTelecomLineByNumber(item.carrier, lineType, item.number);
      if (existing) {
        this.db.updateTelecomLineMeta(existing.id, {
          nickname: item.nickname ?? undefined,
          refreshInterval: item.refresh ?? undefined,
          archived: typeof item.archived === 'boolean' ? item.archived : undefined,
          mainBundle: item.main_bundle ?? undefined,
          alerts: item.alerts ?? undefined,
        });
        if (decryptedPassword) {
          this.db.updateTelecomPassword(existing.id, decryptedPassword);
          restoredPasswords++;
        }
        if (item.history || item.stats || item.usage) {
          this.db.updateTelecomLineState(existing.id, {
            usage: item.usage ?? undefined,
            history: item.history ?? undefined,
            stats: item.stats ?? undefined,
          });
        }
        mergedLines++;
      } else {
        this.db.insertTelecomLine({
          id: typeof item.id === 'string' ? item.id : undefined,
          carrier: item.carrier,
          lineType,
          number: item.number,
          login: item.login ?? null,
          nickname: item.nickname ?? null,
          ownerName: item.owner_name ?? null,
          password: decryptedPassword,
          alerts: item.alerts ?? defaultAlertsForUsage(item.usage ?? null, globalDefaults),
          usage: item.usage ?? null,
          history: item.history ?? { bundles: {} },
          stats: item.stats ?? { bundles: {} },
        });
        if (decryptedPassword) restoredPasswords++;
        importedLines++;
      }
    }

    let importedGroups = 0;
    if (Array.isArray(payload.groups)) {
      const current = this.listGroups();
      for (const g of payload.groups) {
        if (!g?.name || !Array.isArray(g.lineIds)) continue;
        if (!current.some((x) => x.id === g.id || x.name === g.name)) {
          current.push({
            id: g.id || crypto.randomUUID().slice(0, 8),
            name: g.name,
            lineIds: g.lineIds,
            extraBundles: this.sanitizeExtraBundles(g.extraBundles),
          });
          importedGroups++;
        }
      }
      this.saveGroups(current);
    }

    this.logs.info(
      'transfer',
      `Imported ${importedLines} new, merged ${mergedLines} existing, restored ${restoredPasswords} password(s)`,
    );
    this.bumpRev();
    return { importedLines, mergedLines, importedGroups, restoredPasswords };
  }

  public getPrefs(): NativePortalPrefs {
    return this.db.getNativePrefs();
  }

  public updatePrefs(patch: {
    refresh?: RefreshEvery;
    vatIncluded?: boolean;
    consolidate?: boolean;
    carrierOrder?: Carrier[];
    server?: {
      name?: string;
      lang?: 'en' | 'ar';
      clock?: '24h' | '12h';
      report?: { period?: ReportPeriod; daily_at?: string };
    };
  }): NativePortalPrefs {
    const curr = this.db.getNativePrefs();
    const validCarriers: Carrier[] = ['we', 'vodafone', 'orange', 'etisalat'];
    let carrierOrder = curr.shared.carrierOrder;
    if (Array.isArray(patch.carrierOrder) && patch.carrierOrder.length > 0) {
      const seen = new Set<Carrier>();
      const cleaned: Carrier[] = [];
      for (const c of patch.carrierOrder) {
        if (validCarriers.includes(c) && !seen.has(c)) {
          seen.add(c);
          cleaned.push(c);
        }
      }
      for (const c of validCarriers) {
        if (!seen.has(c)) cleaned.push(c);
      }
      carrierOrder = cleaned;
    }
    const next: NativePortalPrefs = {
      shared: {
        ...curr.shared,
        refresh: patch.refresh ?? curr.shared.refresh,
        carrierOrder,
        vatIncluded:
          typeof patch.vatIncluded === 'boolean' ? patch.vatIncluded : curr.shared.vatIncluded,
        consolidate:
          typeof patch.consolidate === 'boolean' ? patch.consolidate : curr.shared.consolidate,
      },
      serverName: patch.server?.name?.trim() || curr.serverName,
      reportLang: patch.server?.lang ?? curr.reportLang,
      clock: patch.server?.clock ?? curr.clock,
      reportPeriod: patch.server?.report?.period ?? curr.reportPeriod,
      dailyAt: patch.server?.report?.daily_at ?? curr.dailyAt,
    };
    this.db.saveNativePrefs(next);
    this.bumpRev();
    return next;
  }

  public async generateReport(period?: ReportPeriod, lang?: 'en' | 'ar'): Promise<Buffer> {
    const prefs = this.db.getNativePrefs();
    const lines = this.getLines().lines;
    return generateTelecomPdfReport(
      prefs.serverName,
      lines,
      period ?? prefs.reportPeriod,
      lang ?? prefs.reportLang,
    );
  }
}
