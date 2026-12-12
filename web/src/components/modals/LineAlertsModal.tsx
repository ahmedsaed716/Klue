import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Bell, Loader2, Plus, Trash2, X } from 'lucide-react';
import type {
  BundleAlertPref,
  LeadUnit,
  LineAlertPrefs,
  NormalizedLine,
  ThresholdMode,
} from '../../../shared/types';
import { api } from '../../lib/api';
import { formatNumber } from '../../lib/format';
import { useTheme } from '../../context/ThemeContext';

interface LineAlertsModalProps {
  line: NormalizedLine | null;
  onClose: () => void;
  onSaved: () => void;
}

function ToggleSwitch({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50"
      style={{
        backgroundColor: checked ? 'var(--brand-primary)' : 'var(--bg-raised)',
        border: `1px solid ${checked ? 'var(--brand-primary)' : 'var(--border-strong)'}`,
      }}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full transition-transform ${
          checked ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-1 rtl:-translate-x-1'
        }`}
        style={{
          backgroundColor: checked ? 'var(--brand-primary-fg)' : 'var(--text-muted)',
        }}
      />
    </button>
  );
}

function buildInitialAlerts(line: NormalizedLine): LineAlertPrefs {
  const bundles: Record<string, BundleAlertPref> = {};
  for (const [k, pref] of Object.entries(line.alerts.bundles ?? {})) {
    bundles[k] = {
      enabled: Boolean(pref.enabled),
      value: Number.isFinite(pref.value) ? pref.value : 10,
      mode: pref.mode === 'amount' ? 'amount' : 'percent',
      more: (pref.more ?? []).map((m) => ({
        value: Number.isFinite(m.value) ? m.value : 5,
        mode: m.mode === 'amount' ? 'amount' : 'percent',
      })),
    };
  }
  for (const b of line.bundles) {
    if (!bundles[b.key]) {
      bundles[b.key] = {
        enabled: false,
        value: 10,
        mode: 'percent',
        more: [],
      };
    }
  }
  return {
    bundles,
    renewal: {
      enabled: Boolean(line.alerts.renewal?.enabled ?? true),
      value: Number.isFinite(line.alerts.renewal?.value) ? line.alerts.renewal.value : 2,
      unit: line.alerts.renewal?.unit === 'hours' ? 'hours' : 'days',
    },
    renewal_day: Boolean(line.alerts.renewal_day ?? true),
  };
}

export function LineAlertsModal({ line, onClose, onSaved }: LineAlertsModalProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const [alerts, setAlerts] = useState<LineAlertPrefs>({
    bundles: {},
    renewal: { enabled: true, value: 2, unit: 'days' },
    renewal_day: true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (line) {
      setAlerts(buildInitialAlerts(line));
      setError(null);
    }
  }, [line]);

  const previewText = useMemo(() => {
    if (!line) return '';
    const firstEnabled = line.bundles.find((b) => alerts.bundles[b.key]?.enabled);
    if (firstEnabled) {
      const pref = alerts.bundles[firstEnabled.key];
      const thresholdAmount =
        pref.mode === 'percent'
          ? (firstEnabled.total * (Number(pref.value) || 0)) / 100
          : Number(pref.value) || 0;
      const unitLabel = t(`units.${firstEnabled.unit}`, { defaultValue: firstEnabled.unit });
      const bName = lang === 'ar' && firstEnabled.nameAr ? firstEnabled.nameAr : firstEnabled.name;
      return t('alertsEditor.previewQuota', {
        amount: formatNumber(thresholdAmount, thresholdAmount >= 10 ? 0 : 1),
        unit: unitLabel,
        bundle: bName,
      });
    }
    if (alerts.renewal.enabled) {
      return t('alertsEditor.previewRenewal', {
        value: alerts.renewal.value,
        unit:
          alerts.renewal.unit === 'hours'
            ? t('alertsEditor.hours').toLowerCase()
            : t('alertsEditor.days').toLowerCase(),
      });
    }
    return t('alertsEditor.previewNone');
  }, [line, alerts, lang, t]);

  if (!line) return null;

  const updateBundlePref = (
    bundleKey: string,
    updater: (prev: BundleAlertPref) => BundleAlertPref,
  ) => {
    setAlerts((prev) => {
      const current = prev.bundles[bundleKey] ?? {
        enabled: false,
        value: 10,
        mode: 'percent' as ThresholdMode,
        more: [],
      };
      return {
        ...prev,
        bundles: {
          ...prev.bundles,
          [bundleKey]: updater(current),
        },
      };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const cleanBundles: Record<string, BundleAlertPref> = {};
      for (const [key, pref] of Object.entries(alerts.bundles)) {
        cleanBundles[key] = {
          enabled: pref.enabled,
          value: Math.max(0, Number(pref.value) || 0),
          mode: pref.mode,
          ...(pref.more && pref.more.length > 0
            ? {
                more: pref.more.map((m) => ({
                  value: Math.max(0, Number(m.value) || 0),
                  mode: m.mode,
                })),
              }
            : {}),
        };
      }
      const cleanAlerts: LineAlertPrefs = {
        bundles: cleanBundles,
        renewal: {
          enabled: alerts.renewal.enabled,
          value: Math.max(1, Math.round(Number(alerts.renewal.value) || 1)),
          unit: alerts.renewal.unit,
        },
        renewal_day: alerts.renewal_day,
      };
      await api.updateLine(line.id, {
        alerts: cleanAlerts,
        reminderOn: cleanAlerts.renewal.enabled,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save alert rules');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        {/* Header matching Klue Alerts Modal */}
        <div
          className="flex shrink-0 items-start justify-between px-6 py-5"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <div
              className="text-xs font-bold uppercase tracking-wider"
              style={{ color: 'var(--brand-accent)' }}
            >
              {t(`carriers.${line.carrier}`)} ·{' '}
              <span dir="ltr" className="font-mono">
                {line.prettyNumber}
              </span>
            </div>
            <h2 className="mt-1 text-xl font-bold tracking-tight">{line.displayName}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* QUOTA ALERTS */}
          <section className="space-y-3">
            <div
              className="border-b pb-2 text-[11px] font-bold uppercase tracking-wider"
              style={{
                borderColor: 'var(--border-default)',
                color: 'var(--text-muted)',
              }}
            >
              {t('alertsEditor.quotaAlertsHeader')}
            </div>

            {line.bundles.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('card.noBundles')}
              </p>
            ) : (
              <div className="space-y-3">
                {line.bundles.map((bundle) => {
                  const pref = alerts.bundles[bundle.key] ?? {
                    enabled: false,
                    value: 10,
                    mode: 'percent' as ThresholdMode,
                    more: [],
                  };
                  const label = lang === 'ar' && bundle.nameAr ? bundle.nameAr : bundle.name;
                  const unitLabel = t(`units.${bundle.unit}`, { defaultValue: bundle.unit });

                  return (
                    <div key={bundle.key} className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <ToggleSwitch
                            checked={pref.enabled}
                            onChange={(checked) =>
                              updateBundlePref(bundle.key, (p) => ({ ...p, enabled: checked }))
                            }
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold">{label}</div>
                            <div className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {t(`bundleKinds.${bundle.kind}`, { defaultValue: bundle.kind })} ·{' '}
                              <span dir="ltr">
                                {formatNumber(bundle.remaining)} / {formatNumber(bundle.total)}{' '}
                                {unitLabel}
                              </span>
                            </div>
                          </div>
                        </div>

                        {pref.enabled && (
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              dir="ltr"
                              value={pref.value}
                              onChange={(e) =>
                                updateBundlePref(bundle.key, (p) => ({
                                  ...p,
                                  value: Number(e.target.value),
                                }))
                              }
                              className="w-20 rounded-lg px-2.5 py-1.5 text-sm font-semibold tabular-nums outline-none"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                border: '1px solid var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            />

                            {/* Segmented Unit | % toggle */}
                            <div
                              className="inline-flex rounded-lg p-0.5"
                              style={{
                                backgroundColor: 'var(--bg-raised)',
                                border: '1px solid var(--border-default)',
                              }}
                            >
                              {(['amount', 'percent'] as const).map((m) => {
                                const active = pref.mode === m;
                                return (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() =>
                                      updateBundlePref(bundle.key, (p) => ({ ...p, mode: m }))
                                    }
                                    className="rounded-md px-2.5 py-1 text-xs font-bold transition cursor-pointer"
                                    style={{
                                      backgroundColor: active
                                        ? 'var(--brand-primary)'
                                        : 'transparent',
                                      color: active
                                        ? 'var(--brand-primary-fg)'
                                        : 'var(--text-secondary)',
                                    }}
                                  >
                                    {m === 'amount' ? unitLabel : '%'}
                                  </button>
                                );
                              })}
                            </div>

                            <button
                              type="button"
                              title={t('alertsEditor.addThreshold')}
                              onClick={() =>
                                updateBundlePref(bundle.key, (p) => ({
                                  ...p,
                                  more: [...(p.more ?? []), { value: 5, mode: 'percent' }],
                                }))
                              }
                              className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Additional thresholds */}
                      {pref.enabled && (pref.more ?? []).length > 0 && (
                        <div className="space-y-2 ps-14">
                          {(pref.more ?? []).map((extra, idx) => (
                            <div key={idx} className="flex items-center justify-end gap-2">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                dir="ltr"
                                value={extra.value}
                                onChange={(e) =>
                                  updateBundlePref(bundle.key, (p) => ({
                                    ...p,
                                    more: (p.more ?? []).map((it, i) =>
                                      i === idx ? { ...it, value: Number(e.target.value) } : it,
                                    ),
                                  }))
                                }
                                className="w-20 rounded-lg px-2.5 py-1 text-xs font-semibold tabular-nums outline-none"
                                style={{
                                  backgroundColor: 'var(--bg-input)',
                                  border: '1px solid var(--border-strong)',
                                  color: 'var(--text-primary)',
                                }}
                              />
                              <div
                                className="inline-flex rounded-lg p-0.5"
                                style={{
                                  backgroundColor: 'var(--bg-raised)',
                                  border: '1px solid var(--border-default)',
                                }}
                              >
                                {(['amount', 'percent'] as const).map((m) => {
                                  const active = extra.mode === m;
                                  return (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() =>
                                        updateBundlePref(bundle.key, (p) => ({
                                          ...p,
                                          more: (p.more ?? []).map((it, i) =>
                                            i === idx ? { ...it, mode: m } : it,
                                          ),
                                        }))
                                      }
                                      className="rounded-md px-2 py-0.5 text-xs font-bold transition cursor-pointer"
                                      style={{
                                        backgroundColor: active
                                          ? 'var(--brand-primary)'
                                          : 'transparent',
                                        color: active
                                          ? 'var(--brand-primary-fg)'
                                          : 'var(--text-secondary)',
                                      }}
                                    >
                                      {m === 'amount' ? unitLabel : '%'}
                                    </button>
                                  );
                                })}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  updateBundlePref(bundle.key, (p) => ({
                                    ...p,
                                    more: (p.more ?? []).filter((_, i) => i !== idx),
                                  }))
                                }
                                className="rounded-lg p-1 transition hover:opacity-80 cursor-pointer"
                                style={{ color: 'var(--status-danger)' }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* RENEWAL REMINDER */}
          <section className="space-y-3">
            <div
              className="border-b pb-2 text-[11px] font-bold uppercase tracking-wider"
              style={{
                borderColor: 'var(--border-default)',
                color: 'var(--text-muted)',
              }}
            >
              {t('alertsEditor.renewalHeader')}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <ToggleSwitch
                checked={alerts.renewal.enabled}
                onChange={(checked) =>
                  setAlerts((prev) => ({
                    ...prev,
                    renewal: { ...prev.renewal, enabled: checked },
                  }))
                }
              />
              <span className="text-sm font-medium">{t('alertsEditor.remindMe')}</span>
              <input
                type="number"
                min={1}
                max={90}
                dir="ltr"
                disabled={!alerts.renewal.enabled}
                value={alerts.renewal.value}
                onChange={(e) =>
                  setAlerts((prev) => ({
                    ...prev,
                    renewal: { ...prev.renewal, value: Number(e.target.value) },
                  }))
                }
                className="w-16 rounded-lg px-2.5 py-1.5 text-sm font-semibold tabular-nums outline-none disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              />
              <div
                className="inline-flex rounded-lg p-0.5"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {(['days', 'hours'] as LeadUnit[]).map((u) => {
                  const active = alerts.renewal.unit === u;
                  return (
                    <button
                      key={u}
                      type="button"
                      disabled={!alerts.renewal.enabled}
                      onClick={() =>
                        setAlerts((prev) => ({
                          ...prev,
                          renewal: { ...prev.renewal, unit: u },
                        }))
                      }
                      className="rounded-md px-2.5 py-1 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                        color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                      }}
                    >
                      {u === 'days' ? t('alertsEditor.days') : t('alertsEditor.hours')}
                    </button>
                  );
                })}
              </div>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('alertsEditor.beforeRenewal')}
              </span>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <ToggleSwitch
                checked={alerts.renewal_day}
                onChange={(checked) => setAlerts((prev) => ({ ...prev, renewal_day: checked }))}
              />
              <span className="text-sm font-medium">{t('alertsEditor.renewalDay')}</span>
            </div>
          </section>

          {/* LIVE NOTIFICATION PREVIEW */}
          <section className="space-y-2">
            <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              {t('alertsEditor.preview')}
            </div>
            <div
              className="flex items-center gap-3 rounded-xl px-4 py-3.5"
              style={{
                backgroundColor: 'var(--bg-raised)',
                border: '1px solid var(--border-default)',
              }}
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: 'var(--brand-primary)',
                  color: 'var(--brand-primary-fg)',
                }}
              >
                <Bell className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold">
                  {t(`carriers.${line.carrier}`)} ·{' '}
                  <span dir="ltr" className="font-mono">
                    {line.prettyNumber}
                  </span>
                </div>
                <div className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {previewText}
                </div>
              </div>
            </div>
          </section>

          {error && (
            <div
              className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger)',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div
            className="flex items-center justify-end gap-2 pt-3"
            style={{ borderTop: '1px solid var(--border-default)' }}
          >
            <button
              type="button"
              onClick={onClose}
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
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg px-5 py-2 text-xs font-bold transition disabled:opacity-60 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {saving ? t('modals.saving') : t('modals.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
