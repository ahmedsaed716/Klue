import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type {
  AddLinePayload,
  Carrier,
  LineAlertPrefs,
  LineType,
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
import { fetchWeLine } from './carriers/we.js';
import { fetchVodafoneLine } from './carriers/vodafone.js';
import { fetchOrangeLine } from './carriers/orange.js';
import { generateTelecomPdfReport } from './pdfReport.js';

const CAPTCHA_WAIT_MS = 180_000;
const SCHEDULER_TICK_MS = 60_000;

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

function defaultAlertsForUsage(usage: RawKlueUsage | null): LineAlertPrefs {
  const bundles: LineAlertPrefs['bundles'] = {};
  if (usage?.bundles) {
    usage.bundles.forEach((b, idx) => {
      const tenth = Math.round(b.total * 0.1);
      bundles[b.key] = {
        enabled: idx === 0,
        value: b.unit === 'gb' ? Math.max(1, tenth) : Math.max(0, tenth),
        mode: 'amount',
        more: [],
      };
    });
  }
  return {
    bundles,
    renewal: { enabled: true, value: 2, unit: 'days' },
    renewal_day: false,
  };
}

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
  const dayKey = new Date(atSec * 1000).toISOString().slice(0, 10);
  const cutoffSec = atSec - 62 * 86400;

  for (const b of usage.bundles) {
    const prevList = Array.isArray(history.bundles[b.key]) ? [...history.bundles[b.key]] : [];
    const last = prevList.at(-1);

    // Record daily delta into stats when remaining decreased within the same cycle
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
        const currUsed = ledger.days[dayKey]?.[0] ?? 0;
        ledger.days[dayKey] = [Math.round((currUsed + delta) * 1000) / 1000];
      }
      stats.bundles[b.key] = ledger;
    } else if (!stats.bundles[b.key]) {
      stats.bundles[b.key] = { days: {}, renewals: [], seen: atSec };
    }

    // Avoid duplicate reading within 60 seconds with identical remaining
    if (!last || Math.abs(atSec - last[0]) >= 60 || last[1] !== b.remaining) {
      prevList.push([atSec, b.remaining, b.total]);
    }
    history.bundles[b.key] = prevList.filter(([ts]) => ts >= cutoffSec);
  }

  return { history, stats };
}

export class NativeTelecomEngine {
  public readonly events = new EventEmitter();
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

  constructor(db: PortalDb, fetcher: CarrierFetcher = defaultCarrierFetcher, enableScheduler = true) {
    this.db = db;
    this.fetcher = fetcher;
    this.events.setMaxListeners(100);
    if (enableScheduler) {
      this.scheduler = setInterval(() => {
        void this.refreshDue();
      }, SCHEDULER_TICK_MS);
      this.scheduler.unref?.();
    }
  }

  public close(): void {
    if (this.scheduler) {
      clearInterval(this.scheduler);
      this.scheduler = null;
    }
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
      problems:
        failingIds.length > 0
          ? [{ kind: 'lines_failing', count: failingIds.length }]
          : [],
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
    const lines = rows.map((r) =>
      normalizeAccount(r.account, prefs.shared, this.refreshingIds),
    );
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

    // Resolve line's own number (e.g. Orange home internet returns linked landline)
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

    const alerts = defaultAlertsForUsage(usage);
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
      // Ensure newly discovered bundles have default alert entries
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

      // Emit low-quota alert SSE if newly triggered
      const prefs = this.db.getNativePrefs();
      const updated = this.db.getTelecomLine(id);
      if (updated) {
        const norm = normalizeAccount(updated.account, prefs.shared, new Set());
        if (norm.isLowQuota && norm.mainQuota) {
          this.events.emit('event', {
            type: 'alert',
            event: {
              kind: 'quota_low',
              account_id: id,
              bundle: { name: norm.mainQuota.name, key: norm.mainQuota.key },
              threshold: norm.mainQuota.alertThreshold ?? 0,
            },
          });
        }
      }
    } catch (err) {
      const fetchErr =
        err instanceof CarrierFetchError
          ? err
          : new CarrierFetchError('network', err instanceof Error ? err.message : String(err));
      const blockedUntil =
        fetchErr.type === 'captcha_blocked' && typeof fetchErr.detail === 'string'
          ? fetchErr.detail
          : null;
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
    const targetIds = ids ? ids.filter((id) => rows.some((r) => r.account.id === id)) : rows.map((r) => r.account.id);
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
    if (patch.alerts !== undefined) {
      alerts = patch.alerts;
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
    if (ok) this.bumpRev();
    return ok;
  }

  public deleteLine(id: string): boolean {
    const ok = this.db.deleteTelecomLine(id);
    if (ok) this.bumpRev();
    return ok;
  }

  public getPrefs(): NativePortalPrefs {
    return this.db.getNativePrefs();
  }

  public updatePrefs(patch: {
    refresh?: RefreshEvery;
    vatIncluded?: boolean;
    consolidate?: boolean;
    server?: {
      name?: string;
      lang?: 'en' | 'ar';
      clock?: '24h' | '12h';
      report?: { period?: ReportPeriod; daily_at?: string };
    };
  }): NativePortalPrefs {
    const curr = this.db.getNativePrefs();
    const next: NativePortalPrefs = {
      shared: {
        ...curr.shared,
        refresh: patch.refresh ?? curr.shared.refresh,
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

  public generateReport(period?: ReportPeriod): Buffer {
    const prefs = this.db.getNativePrefs();
    const lines = this.getLines().lines;
    return generateTelecomPdfReport(prefs.serverName, lines, period ?? prefs.reportPeriod);
  }
}
