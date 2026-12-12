import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Bell, Eye, EyeOff, KeyRound, Loader2, Plus, Trash2, X } from 'lucide-react';
import type {
  BundleAlertPref,
  LeadUnit,
  LineAlertPrefs,
  NormalizedLine,
  RefreshEvery,
  ThresholdMode,
} from '../../../shared/types';
import { api } from '../../lib/api';
import { useTheme } from '../../context/ThemeContext';

interface EditLineModalProps {
  line: NormalizedLine | null;
  defaultRefresh: RefreshEvery;
  onClose: () => void;
  onSaved: () => void;
}

function buildInitialAlerts(line: NormalizedLine): LineAlertPrefs {
  const bundles: Record<string, BundleAlertPref> = {};
  for (const [k, pref] of Object.entries(line.alerts.bundles ?? {})) {
    bundles[k] = {
      enabled: Boolean(pref.enabled),
      value: Number.isFinite(pref.value) ? pref.value : 20,
      mode: pref.mode === 'amount' ? 'amount' : 'percent',
      more: (pref.more ?? []).map((m) => ({
        value: Number.isFinite(m.value) ? m.value : 10,
        mode: m.mode === 'amount' ? 'amount' : 'percent',
      })),
    };
  }
  for (const b of line.bundles) {
    if (!bundles[b.key]) {
      bundles[b.key] = {
        enabled: false,
        value: 20,
        mode: 'percent',
        more: [],
      };
    }
  }
  return {
    bundles,
    renewal: {
      enabled: Boolean(line.alerts.renewal?.enabled ?? true),
      value: Number.isFinite(line.alerts.renewal?.value) ? line.alerts.renewal.value : 3,
      unit: line.alerts.renewal?.unit === 'hours' ? 'hours' : 'days',
    },
    renewal_day: Boolean(line.alerts.renewal_day ?? true),
  };
}

export function EditLineModal({
  line,
  defaultRefresh,
  onClose,
  onSaved,
}: EditLineModalProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const [nickname, setNickname] = useState('');
  const [refresh, setRefresh] = useState<RefreshEvery | ''>('');
  const [mainBundle, setMainBundle] = useState('');
  const [archived, setArchived] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [alerts, setAlerts] = useState<LineAlertPrefs>({
    bundles: {},
    renewal: { enabled: true, value: 3, unit: 'days' },
    renewal_day: true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (line) {
      setNickname(line.nickname ?? '');
      setRefresh(line.refreshInterval ?? '');
      setMainBundle(line.mainBundleKey ?? '');
      setArchived(line.archived);
      setNewPassword('');
      setShowPassword(false);
      setAlerts(buildInitialAlerts(line));
      setError(null);
    }
  }, [line]);

  if (!line) return null;

  const updateBundlePref = (bundleKey: string, updater: (prev: BundleAlertPref) => BundleAlertPref) => {
    setAlerts((prev) => {
      const current = prev.bundles[bundleKey] ?? {
        enabled: false,
        value: 20,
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
        nickname: nickname.trim(),
        refresh: refresh === '' ? null : refresh,
        mainBundle: mainBundle === '' ? null : mainBundle,
        reminderOn: cleanAlerts.renewal.enabled,
        alerts: cleanAlerts,
        archived,
        ...(newPassword.length > 0 ? { password: newPassword } : {}),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save line changes');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div
          className="flex shrink-0 items-center justify-between px-5 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <h2 className="text-base font-bold">{t('modals.editLine.title')}</h2>
            <p className="mt-0.5 font-mono text-xs" dir="ltr" style={{ color: 'var(--text-muted)' }}>
              {line.prettyNumber}
            </p>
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

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto p-5">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-semibold">
                {t('modals.editLine.nickname')}
              </label>
              {line.ownerName && (
                <button
                  type="button"
                  onClick={() => setNickname(line.ownerName ?? '')}
                  className="text-[11px] font-semibold underline cursor-pointer"
                  style={{ color: 'var(--brand-accent)' }}
                >
                  {t('modals.editLine.useOwnerName')}
                </button>
              )}
            </div>
            <input
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder={t('modals.editLine.nicknamePlaceholder')}
              className="w-full rounded-lg px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {/* Optional In-Place Carrier Password Update */}
          <div>
            <label className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
              <KeyRound className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
              <span>{t('modals.editLine.changePassword')}</span>
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t('modals.editLine.changePasswordPlaceholder')}
                className="w-full rounded-lg px-3 py-2 pe-10 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="absolute inset-y-0 end-0 flex items-center px-3 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold">
                {t('modals.editLine.refreshInterval')}
              </label>
              <select
                value={refresh}
                onChange={(e) => setRefresh(e.target.value as RefreshEvery | '')}
                className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">
                  {t('modals.editLine.refreshDefault', { value: defaultRefresh })}
                </option>
                <option value="15m">{t('settings.preferences.interval15m')}</option>
                <option value="1h">{t('settings.preferences.interval1h')}</option>
                <option value="3h">{t('settings.preferences.interval3h')}</option>
                <option value="6h">{t('settings.preferences.interval6h')}</option>
              </select>
            </div>

            {line.bundles.length > 1 && (
              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('modals.editLine.mainBundle')}
                </label>
                <select
                  value={mainBundle}
                  onChange={(e) => setMainBundle(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="">{t('modals.editLine.mainBundleAuto')}</option>
                  {line.bundles.map((b) => (
                    <option key={b.key} value={b.key}>
                      {lang === 'ar' && b.nameAr ? b.nameAr : b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Multi-Threshold Bundle Alerts & Renewal Editor */}
          <div
            className="space-y-3 rounded-xl p-3.5"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center gap-2 text-xs font-bold">
              <Bell className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
              <span>{t('alertsEditor.title')}</span>
            </div>

            {line.bundles.length > 0 && (
              <div className="space-y-2.5">
                {line.bundles.map((bundle) => {
                  const pref = alerts.bundles[bundle.key] ?? {
                    enabled: false,
                    value: 20,
                    mode: 'percent' as ThresholdMode,
                    more: [],
                  };
                  const label = lang === 'ar' && bundle.nameAr ? bundle.nameAr : bundle.name;
                  return (
                    <div
                      key={bundle.key}
                      className="rounded-lg p-2.5 space-y-2"
                      style={{
                        backgroundColor: 'var(--bg-card)',
                        border: '1px solid var(--border-default)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                          <input
                            type="checkbox"
                            checked={pref.enabled}
                            onChange={(e) =>
                              updateBundlePref(bundle.key, (p) => ({
                                ...p,
                                enabled: e.target.checked,
                              }))
                            }
                            className="h-4 w-4 rounded accent-[var(--brand-accent)]"
                          />
                          <span>{label}</span>
                        </label>
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                          style={{
                            backgroundColor: 'var(--bg-raised)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {t(`units.${bundle.unit}`, { defaultValue: bundle.unit })}
                        </span>
                      </div>

                      {pref.enabled && (
                        <div className="space-y-2 ps-6">
                          {/* Primary threshold */}
                          <div className="flex flex-wrap items-center gap-2">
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
                              className="w-24 rounded-lg px-2.5 py-1 text-xs outline-none"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                border: '1px solid var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                            />
                            <select
                              value={pref.mode}
                              onChange={(e) =>
                                updateBundlePref(bundle.key, (p) => ({
                                  ...p,
                                  mode: e.target.value as ThresholdMode,
                                }))
                              }
                              className="rounded-lg px-2 py-1 text-xs outline-none"
                              style={{
                                backgroundColor: 'var(--bg-input)',
                                border: '1px solid var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              <option value="percent">{t('alertsEditor.percent')}</option>
                              <option value="amount">
                                {t('alertsEditor.amount')} ({t(`units.${bundle.unit}`, { defaultValue: bundle.unit })})
                              </option>
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                updateBundlePref(bundle.key, (p) => ({
                                  ...p,
                                  more: [...(p.more ?? []), { value: 10, mode: 'percent' }],
                                }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                              style={{
                                backgroundColor: 'var(--brand-accent-subtle)',
                                color: 'var(--brand-accent)',
                              }}
                            >
                              <Plus className="h-3 w-3" />
                              {t('alertsEditor.addThreshold')}
                            </button>
                          </div>

                          {/* Extra thresholds */}
                          {(pref.more ?? []).map((extra, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                dir="ltr"
                                value={extra.value}
                                onChange={(e) =>
                                  updateBundlePref(bundle.key, (p) => ({
                                    ...p,
                                    more: (p.more ?? []).map((item, i) =>
                                      i === idx ? { ...item, value: Number(e.target.value) } : item,
                                    ),
                                  }))
                                }
                                className="w-24 rounded-lg px-2.5 py-1 text-xs outline-none"
                                style={{
                                  backgroundColor: 'var(--bg-input)',
                                  border: '1px solid var(--border-default)',
                                  color: 'var(--text-primary)',
                                }}
                              />
                              <select
                                value={extra.mode}
                                onChange={(e) =>
                                  updateBundlePref(bundle.key, (p) => ({
                                    ...p,
                                    more: (p.more ?? []).map((item, i) =>
                                      i === idx
                                        ? { ...item, mode: e.target.value as ThresholdMode }
                                        : item,
                                    ),
                                  }))
                                }
                                className="rounded-lg px-2 py-1 text-xs outline-none"
                                style={{
                                  backgroundColor: 'var(--bg-input)',
                                  border: '1px solid var(--border-default)',
                                  color: 'var(--text-primary)',
                                }}
                              >
                                <option value="percent">{t('alertsEditor.percent')}</option>
                                <option value="amount">
                                  {t('alertsEditor.amount')} ({t(`units.${bundle.unit}`, { defaultValue: bundle.unit })})
                                </option>
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  updateBundlePref(bundle.key, (p) => ({
                                    ...p,
                                    more: (p.more ?? []).filter((_, i) => i !== idx),
                                  }))
                                }
                                className="rounded-lg p-1 cursor-pointer transition hover:opacity-80"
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

            {/* Renewal Alert Controls */}
            <div
              className="space-y-2 rounded-lg p-2.5"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px solid var(--border-default)',
              }}
            >
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={alerts.renewal.enabled}
                  onChange={(e) =>
                    setAlerts((prev) => ({
                      ...prev,
                      renewal: { ...prev.renewal, enabled: e.target.checked },
                    }))
                  }
                  className="h-4 w-4 rounded accent-[var(--brand-accent)]"
                />
                <span>{t('modals.editLine.renewalReminder')}</span>
              </label>

              {alerts.renewal.enabled && (
                <div className="flex flex-wrap items-center gap-2 ps-6">
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('alertsEditor.renewalLead')}:
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    dir="ltr"
                    value={alerts.renewal.value}
                    onChange={(e) =>
                      setAlerts((prev) => ({
                        ...prev,
                        renewal: { ...prev.renewal, value: Number(e.target.value) },
                      }))
                    }
                    className="w-20 rounded-lg px-2.5 py-1 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <select
                    value={alerts.renewal.unit}
                    onChange={(e) =>
                      setAlerts((prev) => ({
                        ...prev,
                        renewal: { ...prev.renewal, unit: e.target.value as LeadUnit },
                      }))
                    }
                    className="rounded-lg px-2 py-1 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="days">{t('alertsEditor.days')}</option>
                    <option value="hours">{t('alertsEditor.hours')}</option>
                  </select>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer ps-6">
                <input
                  type="checkbox"
                  checked={alerts.renewal_day}
                  onChange={(e) =>
                    setAlerts((prev) => ({
                      ...prev,
                      renewal_day: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 rounded accent-[var(--brand-accent)]"
                />
                <span>{t('alertsEditor.renewalDay')}</span>
              </label>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
              className="h-4 w-4 rounded accent-[var(--brand-accent)]"
            />
            <span>{t('modals.editLine.archived')}</span>
          </label>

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

          <div className="flex items-center justify-end gap-2 pt-2">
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
              className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-60 cursor-pointer"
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
