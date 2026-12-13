import crypto from 'node:crypto';
import type {
  GatewayFailoverOverride,
  GatewayFailoverRule,
  GatewayFailoverRuleStatus,
  NormalizedLine,
} from '../../shared/types.js';
import type { PortalDb } from '../db.js';
import type { NativeTelecomEngine } from './nativeEngine.js';
import { LocalQuotaProbe } from './localQuotaProbe.js';
import { evaluateGatewayQuota } from './quotaGatewayPolicy.js';

const RULES_SETTING_KEY = 'sophos:failover_rules';

function slugify(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `wan-${crypto.randomUUID().slice(0, 6)}`;
}

export class GatewayFailoverManager {
  private probes = new Map<string, { port: number; probe: LocalQuotaProbe; error: string | null }>();
  private lastStates = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private onEngineEvent: ((evt: Record<string, unknown>) => void) | null = null;
  private readonly bindHost: string;

  constructor(
    private readonly db: PortalDb,
    private readonly nativeEngine?: NativeTelecomEngine,
    enableTimer = true,
  ) {
    this.bindHost = process.env.SOPHOS_PROBE_BIND_HOST?.trim() || '127.0.0.1';

    if (this.nativeEngine) {
      this.onEngineEvent = (evt) => {
        if (evt.type === 'rev') {
          void this.reconcileAll();
        }
      };
      this.nativeEngine.events.on('event', this.onEngineEvent);
    }

    if (enableTimer) {
      this.timer = setInterval(() => {
        void this.reconcileAll();
      }, 60_000);
      this.timer.unref?.();
    }

    void this.reconcileAll();
  }

  public listRules(): GatewayFailoverRule[] {
    const raw = this.db.getSetting(RULES_SETTING_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as GatewayFailoverRule[]) : [];
    } catch {
      return [];
    }
  }

  private saveRules(rules: GatewayFailoverRule[]): void {
    this.db.setSetting(RULES_SETTING_KEY, JSON.stringify(rules), false);
  }

  private getLinesMap(): Map<string, NormalizedLine> {
    const lines = this.nativeEngine ? this.nativeEngine.getLines().lines : [];
    return new Map(lines.map((l) => [l.id, l]));
  }

  public evaluateRule(
    rule: GatewayFailoverRule,
    linesMap = this.getLinesMap(),
    now = Date.now(),
  ): GatewayFailoverRuleStatus {
    const line = linesMap.get(rule.lineId);
    const decision = evaluateGatewayQuota(line, now, {
      thresholdGb: rule.thresholdGb,
      maxStaleMs: Math.max(5, rule.maxStaleMinutes) * 60_000,
      allowAllDataCarriers: true,
      override: rule.override,
    });

    const probeEntry = this.probes.get(rule.id);
    const httpStatus: 200 | 503 = !rule.enabled || decision.state !== 'low' ? 200 : 503;

    return {
      ...rule,
      state: decision.state,
      remainingGb:
        decision.remainingGb !== null ? Math.round(decision.remainingGb * 100) / 100 : null,
      reason: decision.reason,
      httpStatus,
      httpProbePath: `/api/sophos/probe/${encodeURIComponent(rule.slug)}${
        rule.probeToken ? `?token=${encodeURIComponent(rule.probeToken)}` : ''
      }`,
      tcpListening: Boolean(probeEntry?.probe.listening),
      tcpBoundPort: probeEntry?.probe.port ?? null,
      tcpError: probeEntry?.error ?? probeEntry?.probe.lastError ?? null,
      lineDisplayName: line?.displayName ?? null,
      lineNumber: line?.prettyNumber ?? null,
      lineCarrier: line?.carrier ?? null,
      lineFetchedAt: line?.fetchedAt ?? null,
    };
  }

  public listStatuses(): GatewayFailoverRuleStatus[] {
    const linesMap = this.getLinesMap();
    const now = Date.now();
    return this.listRules().map((rule) => this.evaluateRule(rule, linesMap, now));
  }

  public findBySlug(slug: string): GatewayFailoverRule | null {
    const clean = slug.trim().toLowerCase();
    return this.listRules().find((r) => r.slug.toLowerCase() === clean) ?? null;
  }

  public async createRule(input: {
    name: string;
    slug?: string;
    lineId: string;
    enabled?: boolean;
    thresholdGb?: number;
    maxStaleMinutes?: number;
    tcpPort?: number | null;
    override?: GatewayFailoverOverride;
    probeToken?: string | null;
  }): Promise<GatewayFailoverRuleStatus> {
    const rules = this.listRules();
    const baseSlug = slugify(input.slug?.trim() || input.name);
    let slug = baseSlug;
    let suffix = 2;
    while (rules.some((r) => r.slug === slug)) {
      slug = `${baseSlug}-${suffix++}`;
    }

    const tcpPort = this.validateTcpPort(input.tcpPort ?? null, rules, null);
    const rule: GatewayFailoverRule = {
      id: crypto.randomUUID().slice(0, 10),
      name: input.name.trim() || 'WAN Gateway',
      slug,
      lineId: input.lineId.trim(),
      enabled: input.enabled ?? true,
      thresholdGb: this.clampThreshold(input.thresholdGb ?? 1),
      maxStaleMinutes: this.clampStaleMinutes(input.maxStaleMinutes ?? 120),
      tcpPort,
      override: this.normalizeOverride(input.override),
      probeToken: input.probeToken?.trim() || null,
    };

    rules.push(rule);
    this.saveRules(rules);
    await this.reconcileRule(rule);
    this.nativeEngine?.logs.info(
      'sophos',
      `Created WAN failover rule "${rule.name}" (threshold ${rule.thresholdGb} GB, slug /${rule.slug})`,
    );
    return this.evaluateRule(rule);
  }

  public async updateRule(
    id: string,
    patch: Partial<{
      name: string;
      slug: string;
      lineId: string;
      enabled: boolean;
      thresholdGb: number;
      maxStaleMinutes: number;
      tcpPort: number | null;
      override: GatewayFailoverOverride;
      probeToken: string | null;
    }>,
  ): Promise<GatewayFailoverRuleStatus | null> {
    const rules = this.listRules();
    const idx = rules.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const prev = rules[idx];

    let nextSlug = prev.slug;
    if (patch.slug !== undefined && patch.slug.trim()) {
      const candidate = slugify(patch.slug);
      if (rules.some((r) => r.id !== id && r.slug === candidate)) {
        throw new Error(`Probe slug "${candidate}" is already in use`);
      }
      nextSlug = candidate;
    }

    const nextTcpPort =
      patch.tcpPort !== undefined
        ? this.validateTcpPort(patch.tcpPort, rules, id)
        : prev.tcpPort;

    const updated: GatewayFailoverRule = {
      ...prev,
      name: patch.name !== undefined ? patch.name.trim() || prev.name : prev.name,
      slug: nextSlug,
      lineId: patch.lineId !== undefined ? patch.lineId.trim() : prev.lineId,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled,
      thresholdGb:
        patch.thresholdGb !== undefined ? this.clampThreshold(patch.thresholdGb) : prev.thresholdGb,
      maxStaleMinutes:
        patch.maxStaleMinutes !== undefined
          ? this.clampStaleMinutes(patch.maxStaleMinutes)
          : prev.maxStaleMinutes,
      tcpPort: nextTcpPort,
      override: patch.override !== undefined ? this.normalizeOverride(patch.override) : prev.override,
      probeToken:
        patch.probeToken !== undefined ? patch.probeToken?.trim() || null : prev.probeToken,
    };

    rules[idx] = updated;
    this.saveRules(rules);
    await this.reconcileRule(updated);
    return this.evaluateRule(updated);
  }

  public async deleteRule(id: string): Promise<boolean> {
    const rules = this.listRules();
    const next = rules.filter((r) => r.id !== id);
    if (next.length === rules.length) return false;
    this.saveRules(next);
    await this.closeProbe(id);
    this.lastStates.delete(id);
    return true;
  }

  public async reconcileAll(): Promise<void> {
    const rules = this.listRules();
    const activeIds = new Set(rules.map((r) => r.id));
    for (const id of Array.from(this.probes.keys())) {
      if (!activeIds.has(id)) {
        await this.closeProbe(id);
      }
    }
    const linesMap = this.getLinesMap();
    const now = Date.now();
    for (const rule of rules) {
      await this.reconcileRule(rule, linesMap, now);
    }
  }

  private async reconcileRule(
    rule: GatewayFailoverRule,
    linesMap = this.getLinesMap(),
    now = Date.now(),
  ): Promise<void> {
    const line = linesMap.get(rule.lineId);
    const decision = evaluateGatewayQuota(line, now, {
      thresholdGb: rule.thresholdGb,
      maxStaleMs: Math.max(5, rule.maxStaleMinutes) * 60_000,
      allowAllDataCarriers: true,
      override: rule.override,
    });

    const prevState = this.lastStates.get(rule.id);
    if (prevState && prevState !== decision.state) {
      this.nativeEngine?.logs.warn(
        'sophos',
        `WAN "${rule.name}" changed ${prevState} -> ${decision.state} (${decision.reason})`,
      );
    }
    this.lastStates.set(rule.id, decision.state);

    // Manage optional TCP probe port
    if (!rule.enabled || rule.tcpPort === null) {
      await this.closeProbe(rule.id);
      return;
    }

    let entry = this.probes.get(rule.id);
    if (entry && entry.port !== rule.tcpPort) {
      await this.closeProbe(rule.id);
      entry = undefined;
    }

    if (!entry) {
      entry = {
        port: rule.tcpPort,
        probe: new LocalQuotaProbe(rule.tcpPort, this.bindHost),
        error: null,
      };
      this.probes.set(rule.id, entry);
    }

    try {
      await entry.probe.apply(decision);
      entry.error = null;
    } catch (err) {
      entry.error = err instanceof Error ? err.message : 'Failed to update TCP probe';
      this.nativeEngine?.logs.error(
        'sophos',
        `TCP probe port ${rule.tcpPort} for "${rule.name}" failed: ${entry.error}`,
      );
    }
  }

  private async closeProbe(ruleId: string): Promise<void> {
    const entry = this.probes.get(ruleId);
    if (!entry) return;
    this.probes.delete(ruleId);
    try {
      await entry.probe.close();
    } catch {
      // ignore close errors
    }
  }

  public async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.nativeEngine && this.onEngineEvent) {
      this.nativeEngine.events.off('event', this.onEngineEvent);
      this.onEngineEvent = null;
    }
    await Promise.all(Array.from(this.probes.keys()).map((id) => this.closeProbe(id)));
  }

  private clampThreshold(n: number): number {
    if (!Number.isFinite(n) || n < 0) return 1;
    return Math.round(Math.min(10_000, n) * 100) / 100;
  }

  private clampStaleMinutes(n: number): number {
    if (!Number.isFinite(n) || n < 5) return 120;
    return Math.min(1440, Math.round(n));
  }

  private normalizeOverride(v?: string): GatewayFailoverOverride {
    if (v === 'force_healthy' || v === 'force_low') return v;
    return 'auto';
  }

  private validateTcpPort(
    port: number | null,
    rules: GatewayFailoverRule[],
    excludeId: string | null,
  ): number | null {
    if (port === null || port === undefined || (port as unknown) === '') return null;
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      throw new Error('TCP probe port must be an integer between 1024 and 65535');
    }
    if (rules.some((r) => r.id !== excludeId && r.tcpPort === n)) {
      throw new Error(`TCP probe port ${n} is already assigned to another WAN rule`);
    }
    return n;
  }
}
