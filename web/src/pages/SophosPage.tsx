import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Router,
  Shield,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GatewayFailoverOverride,
  GatewayFailoverRuleStatus,
  SophosMonitorResponse,
  TelecomLinesResponse,
} from '../../shared/types';
import { api } from '../lib/api';
import { formatNumber } from '../lib/format';
import { CarrierLogo } from '../components/CarrierLogo';

interface SophosPageProps {
  linesData: TelecomLinesResponse | null;
}

interface RuleFormState {
  id: string | null;
  name: string;
  lineId: string;
  thresholdGb: string;
  maxStaleMinutes: string;
  tcpPort: string;
  probeToken: string;
  enabled: boolean;
}

const EMPTY_FORM: RuleFormState = {
  id: null,
  name: '',
  lineId: '',
  thresholdGb: '5',
  maxStaleMinutes: '120',
  tcpPort: '',
  probeToken: '',
  enabled: true,
};

export function SophosPage({ linesData }: SophosPageProps) {
  const { t } = useTranslation();

  // Sophos Central Monitoring state
  const [monitor, setMonitor] = useState<SophosMonitorResponse | null>(null);
  const [monitorError, setMonitorError] = useState('');
  const [loadingMonitor, setLoadingMonitor] = useState(false);

  // Credentials form
  const [credsOpen, setCredsOpen] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);
  const [credsMsg, setCredsMsg] = useState<string | null>(null);

  // WAN Quota Failover state
  const [rules, setRules] = useState<GatewayFailoverRuleStatus[]>([]);
  const [bindHost, setBindHost] = useState('127.0.0.1');
  const [loadingRules, setLoadingRules] = useState(true);
  const [failoverError, setFailoverError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [probeTestResult, setProbeTestResult] = useState<
    Record<string, { status: number; ok: boolean; label: string }>
  >({});

  // Add / Edit rule modal
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<RuleFormState>(EMPTY_FORM);
  const [savingRule, setSavingRule] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const dataLines = useMemo(
    () => (linesData?.lines ?? []).filter((l) => !l.archived && l.lineType !== 'voice'),
    [linesData?.lines],
  );

  const loadMonitor = useCallback(async () => {
    setLoadingMonitor(true);
    setMonitorError('');
    try {
      setMonitor(await api.getSophosMonitor());
    } catch {
      setMonitorError(t('sophos.error'));
    } finally {
      setLoadingMonitor(false);
    }
  }, [t]);

  const loadRules = useCallback(async () => {
    try {
      const res = await api.listSophosFailoverRules();
      setRules(res.rules);
      setBindHost(res.bindHost);
    } catch (err) {
      setFailoverError(err instanceof Error ? err.message : t('sophos.failoverLoadError'));
    } finally {
      setLoadingRules(false);
    }
  }, [t]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadRules(), loadMonitor()]);
  }, [loadRules, loadMonitor]);

  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => void refreshAll(), 60_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  // Also refresh failover statuses whenever line data rev updates
  useEffect(() => {
    if (linesData?.rev !== undefined) {
      void loadRules();
    }
  }, [linesData?.rev, loadRules]);

  const openCreateModal = () => {
    const defaultLine = dataLines[0];
    setForm({
      ...EMPTY_FORM,
      name: defaultLine ? `WAN ${rules.length + 1} - ${defaultLine.displayName}` : `WAN ${rules.length + 1}`,
      lineId: defaultLine?.id ?? '',
    });
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (rule: GatewayFailoverRuleStatus) => {
    setForm({
      id: rule.id,
      name: rule.name,
      lineId: rule.lineId,
      thresholdGb: String(rule.thresholdGb),
      maxStaleMinutes: String(rule.maxStaleMinutes),
      tcpPort: rule.tcpPort !== null ? String(rule.tcpPort) : '',
      probeToken: rule.probeToken ?? '',
      enabled: rule.enabled,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.lineId) return;
    setSavingRule(true);
    setFormError(null);
    try {
      const payload = {
        name: form.name.trim(),
        lineId: form.lineId,
        thresholdGb: Number(form.thresholdGb) || 1,
        maxStaleMinutes: Number(form.maxStaleMinutes) || 120,
        tcpPort: form.tcpPort.trim() ? Number(form.tcpPort.trim()) : null,
        probeToken: form.probeToken.trim() || null,
        enabled: form.enabled,
      };
      if (form.id) {
        await api.updateSophosFailoverRule(form.id, payload);
      } else {
        await api.createSophosFailoverRule(payload);
      }
      await loadRules();
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save rule');
    } finally {
      setSavingRule(false);
    }
  };

  const handleOverride = async (id: string, override: GatewayFailoverOverride) => {
    setFailoverError(null);
    try {
      await api.updateSophosFailoverRule(id, { override });
      await loadRules();
    } catch (err) {
      setFailoverError(err instanceof Error ? err.message : 'Failed to update override');
    }
  };

  const handleDeleteRule = async (id: string) => {
    setFailoverError(null);
    try {
      await api.deleteSophosFailoverRule(id);
      await loadRules();
    } catch (err) {
      setFailoverError(err instanceof Error ? err.message : 'Failed to delete rule');
    }
  };

  const handleTestProbe = async (rule: GatewayFailoverRuleStatus) => {
    try {
      const res = await fetch(rule.httpProbePath, { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as { reason?: string };
      setProbeTestResult((prev) => ({
        ...prev,
        [rule.id]: {
          status: res.status,
          ok: res.ok,
          label: `HTTP ${res.status}${body.reason ? ` · ${body.reason}` : ''}`,
        },
      }));
    } catch {
      setProbeTestResult((prev) => ({
        ...prev,
        [rule.id]: { status: 0, ok: false, label: 'Network error' },
      }));
    }
  };

  const handleCopyUrl = async (rule: GatewayFailoverRuleStatus) => {
    const fullUrl = `${window.location.origin}${rule.httpProbePath}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedId(rule.id);
      setTimeout(() => setCopiedId((curr) => (curr === rule.id ? null : curr)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSaveCreds = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCreds(true);
    setCredsMsg(null);
    try {
      await api.saveSophosCredentials({ clientId, clientSecret });
      setClientId('');
      setClientSecret('');
      setCredsOpen(false);
      setCredsMsg(t('sophos.credsSaved'));
      await loadMonitor();
    } catch (err) {
      setCredsMsg(err instanceof Error ? err.message : 'Failed to save credentials');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleClearCreds = async () => {
    setSavingCreds(true);
    setCredsMsg(null);
    try {
      await api.saveSophosCredentials({ clear: true });
      setCredsMsg(t('sophos.credsCleared'));
      await loadMonitor();
    } catch (err) {
      setCredsMsg(err instanceof Error ? err.message : 'Failed to clear credentials');
    } finally {
      setSavingCreds(false);
    }
  };

  const cardStyle = {
    backgroundColor: 'var(--bg-card)',
    border: '1px solid var(--border-default)',
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">{t('sophos.title')}</h2>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-muted)' }}>
            {t('sophos.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="https://central.sophos.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition hover:opacity-90"
            style={cardStyle}
          >
            <ExternalLink className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
            {t('sophos.openCentral')}
          </a>

          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loadingMonitor}
            className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            style={cardStyle}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingMonitor ? 'animate-spin' : ''}`}
              style={{ color: 'var(--brand-accent)' }}
            />
            {t('sophos.refresh')}
          </button>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold shadow-xs transition hover:opacity-90 cursor-pointer"
            style={{
              backgroundColor: 'var(--brand-primary)',
              color: 'var(--brand-primary-fg)',
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            {t('sophos.addWanRule')}
          </button>
        </div>
      </div>

      {/* ── Section 1: WAN Quota Failover Probes (Sophos SFOS) ───────────────── */}
      <section className="rounded-2xl p-5 space-y-4" style={cardStyle}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--brand-primary-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Router className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-base font-bold">{t('sophos.failoverTitle')}</h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('sophos.failoverSubtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setGuideOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-raised)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            <BookOpen className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
            <span>{t('sophos.sfosGuideTitle')}</span>
            {guideOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Collapsible Sophos SFOS Setup Guide */}
        {guideOpen && (
          <div
            className="rounded-xl p-4 text-xs space-y-2 leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            <div className="font-bold" style={{ color: 'var(--text-primary)' }}>
              {t('sophos.sfosGuideHeading')}
            </div>
            <ol className="list-decimal ps-5 space-y-1.5">
              <li>{t('sophos.sfosStep1')}</li>
              <li>{t('sophos.sfosStep2')}</li>
              <li>{t('sophos.sfosStep3')}</li>
              <li>{t('sophos.sfosStep4', { bindHost })}</li>
            </ol>
          </div>
        )}

        {failoverError && (
          <div
            className="rounded-xl px-4 py-3 text-xs font-medium"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger)',
            }}
          >
            {failoverError}
          </div>
        )}

        {loadingRules ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--brand-accent)' }} />
          </div>
        ) : rules.length === 0 ? (
          <div
            className="rounded-xl p-6 text-center text-xs space-y-3"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px dashed var(--border-strong)',
              color: 'var(--text-muted)',
            }}
          >
            <p>{t('sophos.noWanRules')}</p>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('sophos.addWanRule')}
            </button>
          </div>
        ) : (
          <div className="grid gap-3.5 lg:grid-cols-2">
            {rules.map((rule) => {
              const isLow = rule.state === 'low';
              const isUnknown = rule.state === 'unknown';
              const statusBg = isLow
                ? 'var(--status-danger-bg)'
                : isUnknown
                  ? 'var(--status-warn-bg)'
                  : 'var(--status-ok-bg)';
              const statusFg = isLow
                ? 'var(--status-danger)'
                : isUnknown
                  ? 'var(--status-warn)'
                  : 'var(--status-ok)';
              const fullProbeUrl = `${window.location.origin}${rule.httpProbePath}`;
              const lastProbe = probeTestResult[rule.id];

              return (
                <div
                  key={rule.id}
                  className="rounded-xl p-4 space-y-3.5"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: `1px solid ${isLow ? 'var(--status-danger)' : 'var(--border-default)'}`,
                  }}
                >
                  {/* Top Row: Gateway Name + Status Badge + Edit/Delete */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {rule.lineCarrier ? (
                        <CarrierLogo carrier={rule.lineCarrier} size="sm" />
                      ) : (
                        <Router className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold">{rule.name}</div>
                        <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {rule.lineDisplayName
                            ? `${rule.lineDisplayName} (${rule.lineNumber})`
                            : t('sophos.lineMissing')}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold"
                        style={{ backgroundColor: statusBg, color: statusFg }}
                      >
                        {isLow ? (
                          <AlertTriangle className="h-3 w-3" />
                        ) : (
                          <CheckCircle2 className="h-3 w-3" />
                        )}
                        {isLow
                          ? t('sophos.stateLow')
                          : isUnknown
                            ? t('sophos.stateUnknown')
                            : t('sophos.stateHealthy')}
                        {' · '}
                        {rule.httpStatus}
                      </span>

                      <button
                        type="button"
                        title={t('card.edit')}
                        onClick={() => openEditModal(rule)}
                        className="rounded-md p-1 transition hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title={t('card.delete')}
                        onClick={() => void handleDeleteRule(rule.id)}
                        className="rounded-md p-1 transition hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--status-danger)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Quota vs Threshold Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>{t('sophos.remainingLabel')}: </span>
                      <strong className="tabular-nums" dir="ltr">
                        {rule.remainingGb !== null ? `${formatNumber(rule.remainingGb, 2)} GB` : '—'}
                      </strong>
                      <span className="mx-1.5" style={{ color: 'var(--text-muted)' }}>
                        /
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>{t('sophos.thresholdLabel')}: </span>
                      <strong className="tabular-nums" dir="ltr">
                        {formatNumber(rule.thresholdGb, 1)} GB
                      </strong>
                    </div>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {rule.reason}
                    </span>
                  </div>

                  {/* Manual Override Switcher (Auto / Force Healthy / Force Failover) */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t('sophos.overrideLabel')}
                    </span>
                    <div
                      className="inline-flex rounded-lg p-0.5 text-[11px] font-semibold"
                      style={{
                        backgroundColor: 'var(--bg-card)',
                        border: '1px solid var(--border-default)',
                      }}
                    >
                      {(
                        [
                          ['auto', t('sophos.overrideAuto')],
                          ['force_healthy', t('sophos.overrideHealthy')],
                          ['force_low', t('sophos.overrideFailover')],
                        ] as const
                      ).map(([val, label]) => {
                        const active = rule.override === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => void handleOverride(rule.id, val)}
                            className="rounded-md px-2.5 py-1 transition cursor-pointer"
                            style={{
                              backgroundColor: active
                                ? val === 'force_low'
                                  ? 'var(--status-danger)'
                                  : 'var(--brand-primary)'
                                : 'transparent',
                              color: active
                                ? val === 'force_low'
                                  ? '#ffffff'
                                  : 'var(--brand-primary-fg)'
                                : 'var(--text-secondary)',
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* HTTP Probe URL + Copy + Live Test */}
                  <div
                    className="rounded-lg p-2.5 space-y-2 text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                        HTTP Probe
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(rule)}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition hover:opacity-80 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-raised)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {copiedId === rule.id ? (
                            <Check className="h-3 w-3" style={{ color: 'var(--status-ok)' }} />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copiedId === rule.id ? t('sophos.copied') : t('sophos.copyUrl')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTestProbe(rule)}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition hover:opacity-80 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--brand-primary-subtle)',
                            color: 'var(--brand-accent)',
                          }}
                        >
                          <Play className="h-3 w-3" />
                          {t('sophos.testProbe')}
                        </button>
                      </div>
                    </div>

                    <div
                      className="truncate font-mono text-[11px]"
                      dir="ltr"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {fullProbeUrl}
                    </div>

                    {rule.tcpPort !== null && (
                      <div className="flex items-center justify-between gap-2 pt-1" style={{ borderTop: '1px solid var(--border-default)' }}>
                        <span style={{ color: 'var(--text-muted)' }}>TCP Probe</span>
                        <span
                          className="font-mono font-semibold"
                          dir="ltr"
                          style={{
                            color: rule.tcpError
                              ? 'var(--status-danger)'
                              : rule.tcpListening
                                ? 'var(--status-ok)'
                                : 'var(--status-danger)',
                          }}
                        >
                          {rule.tcpError
                            ? `Error: ${rule.tcpError}`
                            : rule.tcpListening
                              ? `${bindHost}:${rule.tcpBoundPort ?? rule.tcpPort} (OPEN)`
                              : `${bindHost}:${rule.tcpPort} (CLOSED · Failover)`}
                        </span>
                      </div>
                    )}

                    {lastProbe && (
                      <div
                        className="flex items-center gap-1.5 pt-1 font-mono text-[11px]"
                        dir="ltr"
                        style={{
                          borderTop: '1px solid var(--border-default)',
                          color: lastProbe.ok ? 'var(--status-ok)' : 'var(--status-danger)',
                        }}
                      >
                        <Activity className="h-3 w-3 shrink-0" />
                        <span>{lastProbe.label}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Section 2: Sophos Central Monitoring (Firewalls & Alerts) ────────── */}
      <section className="rounded-2xl p-5 space-y-4" style={cardStyle}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--brand-primary-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Shield className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-base font-bold">{t('sophos.centralTitle')}</h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {monitor?.checkedAt
                  ? `${t('sophos.checked')}: ${new Date(monitor.checkedAt).toLocaleString()}`
                  : t('sophos.centralSubtitle')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {monitor?.envManaged ? (
              <span
                className="rounded-full px-2.5 py-1 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--brand-primary-subtle)',
                  color: 'var(--brand-accent)',
                }}
              >
                {t('sophos.envManaged')}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setCredsOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <KeyRound className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                {monitor?.configured ? t('sophos.updateCreds') : t('sophos.connectCentral')}
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Encrypted Credentials Form */}
        {credsOpen && !monitor?.envManaged && (
          <form
            onSubmit={(e) => void handleSaveCreds(e)}
            className="rounded-xl p-4 space-y-3"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t('sophos.credsHelp')}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold">Client ID</label>
                <input
                  type="text"
                  required
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  className="w-full rounded-lg px-3 py-2 text-xs font-mono outline-none"
                  dir="ltr"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Client Secret</label>
                <input
                  type="password"
                  required
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder="••••••••••••••••"
                  className="w-full rounded-lg px-3 py-2 text-xs font-mono outline-none"
                  dir="ltr"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {monitor?.hasStoredCredentials ? (
                <button
                  type="button"
                  disabled={savingCreds}
                  onClick={() => void handleClearCreds()}
                  className="text-xs font-semibold hover:underline cursor-pointer"
                  style={{ color: 'var(--status-danger)' }}
                >
                  {t('sophos.clearCreds')}
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCredsOpen(false)}
                  className="rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('modals.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingCreds || !clientId.trim() || !clientSecret.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-bold cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {savingCreds && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('modals.save')}
                </button>
              </div>
            </div>
          </form>
        )}

        {credsMsg && (
          <div
            className="rounded-xl px-4 py-2.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--brand-primary-subtle)',
              color: 'var(--brand-accent)',
            }}
          >
            {credsMsg}
          </div>
        )}

        {monitorError && (
          <div
            role="alert"
            className="rounded-xl p-4 text-xs font-medium"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger)',
            }}
          >
            {monitorError}
          </div>
        )}

        {monitor && !monitor.configured && (
          <div
            className="rounded-xl p-4 text-xs"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            {t('sophos.configure')}
          </div>
        )}

        {monitor?.configured && (
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              {monitor.firewalls?.map((fw, index) => (
                <div
                  key={`${fw.name}-${index}`}
                  className="rounded-xl p-4"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    <ShieldCheck className="h-4.5 w-4.5" style={{ color: 'var(--brand-accent)' }} />
                    <span>{fw.name}</span>
                  </div>
                  <p
                    className="mt-2.5 text-xs font-bold"
                    style={{
                      color:
                        fw.connected === true
                          ? 'var(--status-ok)'
                          : fw.connected === false
                            ? 'var(--status-danger)'
                            : 'var(--text-muted)',
                    }}
                  >
                    {fw.connected === true
                      ? t('sophos.online')
                      : fw.connected === false
                        ? t('sophos.offline')
                        : t('sophos.unknown')}
                  </p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {[fw.model, fw.firmwareVersion].filter(Boolean).join(' · ') || '—'}
                  </p>
                </div>
              ))}
            </div>
            {monitor.firewalls?.length === 0 && (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('sophos.noFirewalls')}
              </p>
            )}

            <div
              className="rounded-xl p-4"
              style={{
                backgroundColor: 'var(--bg-raised)',
                border: '1px solid var(--border-default)',
              }}
            >
              <h4 className="text-sm font-bold">{t('sophos.alerts')}</h4>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('sophos.alertNote')}
              </p>
              <div className="mt-3 divide-y" style={{ borderColor: 'var(--border-default)' }}>
                {monitor.alerts?.map((alert, index) => (
                  <div key={alert.id ?? index} className="py-2.5">
                    <p className="text-xs font-medium">{alert.description || alert.severity || '—'}</p>
                    <p className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {alert.severity} ·{' '}
                      {alert.raisedAt ? new Date(alert.raisedAt).toLocaleString() : '—'}
                    </p>
                  </div>
                ))}
                {monitor.alerts?.length === 0 && (
                  <p className="py-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('sophos.noAlerts')}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ── Add / Edit WAN Failover Rule Modal ───────────────────────────────── */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl shadow-2xl"
            style={cardStyle}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between px-5 py-4"
              style={{ borderBottom: '1px solid var(--border-default)' }}
            >
              <h3 className="text-base font-bold">
                {form.id ? t('sophos.editWanRule') : t('sophos.addWanRule')}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveRule(e)} className="space-y-4 p-5 text-xs">
              <div>
                <label className="mb-1 block font-semibold">{t('sophos.gatewayNameLabel')}</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="WAN 1 - Main Office WE"
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold">{t('sophos.linkedLineLabel')}</label>
                <select
                  required
                  value={form.lineId}
                  onChange={(e) => setForm((f) => ({ ...f, lineId: e.target.value }))}
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="">{t('sophos.selectLine')}</option>
                  {dataLines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.displayName} ({l.prettyNumber})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold">{t('sophos.thresholdGbLabel')}</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    required
                    value={form.thresholdGb}
                    onChange={(e) => setForm((f) => ({ ...f, thresholdGb: e.target.value }))}
                    className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                    dir="ltr"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div>
                  <label className="mb-1 block font-semibold">{t('sophos.tcpPortLabel')}</label>
                  <input
                    type="number"
                    min="1024"
                    max="65535"
                    value={form.tcpPort}
                    onChange={(e) => setForm((f) => ({ ...f, tcpPort: e.target.value }))}
                    placeholder="19101 (optional)"
                    className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                    dir="ltr"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-semibold">{t('sophos.probeTokenLabel')}</label>
                <input
                  type="text"
                  value={form.probeToken}
                  onChange={(e) => setForm((f) => ({ ...f, probeToken: e.target.value }))}
                  placeholder={t('sophos.probeTokenPlaceholder')}
                  className="w-full rounded-lg px-3 py-2 text-xs font-mono outline-none"
                  dir="ltr"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              {formError && (
                <div
                  className="rounded-lg px-3 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger)',
                  }}
                >
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('modals.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingRule || !form.name.trim() || !form.lineId}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {savingRule && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('modals.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
