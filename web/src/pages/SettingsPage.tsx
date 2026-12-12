import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  FileDown,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  Moon,
  Palette,
  Plus,
  Server,
  Shield,
  Sliders,
  Sun,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  Permission,
  PortalUserRecord,
  RefreshEvery,
  ReportPeriod,
  TelecomSettingsResponse,
  TelecomStatusResponse,
} from '../../shared/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { api } from '../lib/api';
import { formatBytes, formatDateTime } from '../lib/format';
import { ChannelsSection } from '../components/settings/ChannelsSection';

interface SettingsPageProps {
  status: TelecomStatusResponse | null;
  onReload: () => Promise<void>;
}

export function SettingsPage({ status, onReload }: SettingsPageProps) {
  const { t } = useTranslation();
  const { brand, setBrand, mode, setMode, lang, setLang } = useTheme();
  const { user, canManage, isAdmin } = useAuth();

  const [settings, setSettings] = useState<TelecomSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Connection form
  const [klueUrl, setKlueUrl] = useState('');
  const [klueKey, setKlueKey] = useState('');
  const [savingConn, setSavingConn] = useState(false);
  const [connMsg, setConnMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Preferences form
  const [refreshEvery, setRefreshEvery] = useState<RefreshEvery>('1h');
  const [vatIncluded, setVatIncluded] = useState(false);
  const [consolidate, setConsolidate] = useState(true);
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('cycle');
  const [serverLang, setServerLang] = useState<'en' | 'ar'>('en');
  const [dailyAt, setDailyAt] = useState('21:30');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsMsg, setPrefsMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Users management (standalone/hybrid admin)
  const [users, setUsers] = useState<PortalUserRecord[]>([]);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'viewer'>('viewer');
  const [newCanManage, setNewCanManage] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [userError, setUserError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      const data = await api.getSettings();
      setSettings(data);
      setKlueUrl(data.connection.klueUrl || '');
      setRefreshEvery(data.shared.refresh);
      setVatIncluded(data.shared.vatIncluded);
      setConsolidate(data.shared.consolidate);
      if (data.server) {
        setReportPeriod(data.server.report.period);
        setServerLang(data.server.lang);
        setDailyAt(data.server.report.daily_at);
      }
      if (isAdmin && data.authMode !== 'sso') {
        const res = await api.listUsers();
        setUsers(res.users);
      }
    } catch {
      // ignore initial load errors
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSaveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConn(true);
    setConnMsg(null);
    try {
      await api.saveConnection({
        klueUrl: klueUrl.trim() || undefined,
        klueKey: klueKey.trim() || undefined,
      });
      setKlueKey('');
      setConnMsg({ ok: true, text: t('settings.connection.savedSuccess') });
      await Promise.all([loadSettings(), onReload()]);
    } catch (err) {
      setConnMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to connect to Klue Server',
      });
    } finally {
      setSavingConn(false);
    }
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    setPrefsMsg(null);
    try {
      await api.savePreferences({
        refresh: refreshEvery,
        vatIncluded,
        consolidate,
        server: settings?.server
          ? {
              lang: serverLang,
              report: { period: reportPeriod, daily_at: dailyAt },
            }
          : undefined,
      });
      setPrefsMsg({ ok: true, text: t('settings.preferences.savedSuccess') });
      await Promise.all([loadSettings(), onReload()]);
    } catch (err) {
      setPrefsMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save preferences',
      });
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    setUserError(null);
    try {
      const permissions: Permission[] =
        newRole === 'admin' || newCanManage
          ? ['telecom_view', 'telecom_manage']
          : ['telecom_view'];
      await api.createUser({
        name: newName.trim(),
        email: newEmail.trim(),
        password: newPassword,
        role: newRole,
        permissions,
      });
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setNewRole('viewer');
      setNewCanManage(false);
      const res = await api.listUsers();
      setUsers(res.users);
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Failed to create user');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleDeleteUser = async (id: string) => {
    setUserError(null);
    try {
      await api.deleteUser(id);
      setUsers((prev) => prev.filter((u) => u.id !== id));
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Failed to delete user');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin" style={{ color: 'var(--brand-accent)' }} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight">{t('settings.title')}</h2>
        <p className="mt-0.5 text-sm" style={{ color: 'var(--text-muted)' }}>
          {t('settings.subtitle')}
        </p>
      </div>

      {/* 1. Engine / Server Connection & Diagnostics */}
      <section
        className="rounded-2xl p-5 sm:p-6 space-y-5"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--brand-accent-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">
                {settings?.engineMode === 'native'
                  ? t('settings.connection.nativeTitle')
                  : t('settings.connection.title')}
              </h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {settings?.engineMode === 'native'
                  ? t('settings.connection.nativeSubtitle')
                  : t('settings.connection.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {settings?.engineMode === 'native' && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--brand-accent-subtle)',
                  color: 'var(--brand-accent)',
                }}
              >
                <CheckCircle2 className="h-3 w-3" />
                {t('settings.connection.nativeBadge')}
              </span>
            )}
            {settings?.engineMode !== 'native' &&
              (settings?.connection.envManagedUrl || settings?.connection.envManagedKey) && (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--brand-accent-subtle)',
                    color: 'var(--brand-accent)',
                  }}
                >
                  <KeyRound className="h-3 w-3" />
                  {t('settings.connection.envManagedBadge')}
                </span>
              )}
            {settings?.connection.encryptionEnabled && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--status-ok-bg)',
                  color: 'var(--status-ok)',
                }}
              >
                <Lock className="h-3 w-3" />
                {t('settings.connection.encryptedBadge')}
              </span>
            )}
          </div>
        </div>

        {settings?.engineMode !== 'native' && (
          <form onSubmit={handleSaveConnection} className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold">
                {t('settings.connection.serverUrl')}
              </label>
              <input
                type="text"
                dir="ltr"
                disabled={!canManage || Boolean(settings?.connection.envManagedUrl)}
                value={klueUrl}
                onChange={(e) => setKlueUrl(e.target.value)}
                placeholder={t('settings.connection.serverUrlPlaceholder')}
                className="w-full rounded-lg px-3 py-2 text-sm outline-none disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">
                {t('settings.connection.serverKey')}
              </label>
              <input
                type="password"
                dir="ltr"
                disabled={!canManage || Boolean(settings?.connection.envManagedKey)}
                value={klueKey}
                onChange={(e) => setKlueKey(e.target.value)}
                placeholder={
                  settings?.connection.hasKey
                    ? t('settings.connection.serverKeySaved')
                    : t('settings.connection.serverKeyPlaceholder')
                }
                className="w-full rounded-lg px-3 py-2 text-sm outline-none disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            {settings?.connection.fingerprintPreview && (
              <div className="lg:col-span-2 flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                <Shield className="h-3.5 w-3.5" style={{ color: 'var(--status-ok)' }} />
                <span>{t('settings.connection.fingerprint')}:</span>
                <code className="rounded px-1.5 py-0.5 font-mono" dir="ltr" style={{ backgroundColor: 'var(--bg-raised)' }}>
                  {settings.connection.fingerprintPreview}
                </code>
              </div>
            )}

            {connMsg && (
              <div
                className="lg:col-span-2 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
                style={{
                  backgroundColor: connMsg.ok ? 'var(--status-ok-bg)' : 'var(--status-danger-bg)',
                  color: connMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)',
                }}
              >
                {connMsg.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{connMsg.text}</span>
              </div>
            )}

            {canManage &&
              !(settings?.connection.envManagedUrl && settings?.connection.envManagedKey) && (
                <div className="lg:col-span-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingConn}
                    className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-60 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--brand-primary)',
                      color: 'var(--brand-primary-fg)',
                    }}
                  >
                    {savingConn && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {savingConn
                      ? t('settings.connection.saving')
                      : t('settings.connection.testAndSave')}
                  </button>
                </div>
              )}
          </form>
        )}

        {/* Live Diagnostics */}
        {status?.connected && (
          <div
            className="grid grid-cols-2 gap-3 rounded-xl p-4 sm:grid-cols-3 lg:grid-cols-5"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('settings.connection.uptime')}
              </div>
              <div className="mt-0.5 text-xs font-bold">
                {formatDateTime(status.startedAt, lang)}
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <Cpu className="h-3 w-3" />
                {t('settings.connection.cpu')}
              </div>
              <div className="mt-0.5 text-xs font-bold tabular-nums" dir="ltr">
                {status.host?.cpu !== null && status.host?.cpu !== undefined
                  ? `${status.host.cpu.toFixed(1)}% (${status.host.cores}c)`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <HardDrive className="h-3 w-3" />
                {t('settings.connection.memory')}
              </div>
              <div className="mt-0.5 text-xs font-bold tabular-nums" dir="ltr">
                {status.host
                  ? `${formatBytes(status.host.ramUsed)} / ${formatBytes(status.host.ramTotal)}`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('settings.connection.devices')}
              </div>
              <div className="mt-0.5 text-xs font-bold tabular-nums" dir="ltr">
                {status.devices.filter((d) => d.connected).length} / {status.devices.length}
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('settings.connection.timezone')}
              </div>
              <div className="mt-0.5 text-xs font-bold" dir="ltr">
                {status.timeZone || 'Africa/Cairo'}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 2. Telecom & Report Preferences */}
      <section
        className="rounded-2xl p-5 sm:p-6 space-y-5"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--brand-primary-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Sliders className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">{t('settings.preferences.title')}</h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('settings.preferences.subtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!status?.connected}
            onClick={() => void api.downloadReport({ lang, period: reportPeriod })}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-raised)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            <FileDown className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            {t('dashboard.downloadReport')}
          </button>
        </div>

        <form onSubmit={handleSavePreferences} className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('settings.preferences.refreshEvery')}
            </label>
            <select
              disabled={!canManage || !status?.connected}
              value={refreshEvery}
              onChange={(e) => setRefreshEvery(e.target.value as RefreshEvery)}
              className="w-full rounded-lg px-3 py-2 text-sm outline-none disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="15m">{t('settings.preferences.interval15m')}</option>
              <option value="1h">{t('settings.preferences.interval1h')}</option>
              <option value="3h">{t('settings.preferences.interval3h')}</option>
              <option value="6h">{t('settings.preferences.interval6h')}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('settings.preferences.reportPeriod')}
            </label>
            <select
              disabled={!canManage || !status?.connected || !settings?.server}
              value={reportPeriod}
              onChange={(e) => setReportPeriod(e.target.value as ReportPeriod)}
              className="w-full rounded-lg px-3 py-2 text-sm outline-none disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="cycle">{t('settings.preferences.periodCycle')}</option>
              <option value="week">{t('settings.preferences.periodWeek')}</option>
              <option value="month">{t('settings.preferences.periodMonth')}</option>
            </select>
          </div>

          {settings?.server && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.preferences.reportLang')}
                </label>
                <select
                  disabled={!canManage}
                  value={serverLang}
                  onChange={(e) => setServerLang(e.target.value as 'en' | 'ar')}
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="en">English</option>
                  <option value="ar">العربية</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.preferences.dailyAt')}
                </label>
                <input
                  type="time"
                  dir="ltr"
                  disabled={!canManage}
                  value={dailyAt}
                  onChange={(e) => setDailyAt(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </>
          )}

          <div className="md:col-span-2 space-y-3 pt-1">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canManage || !status?.connected}
                checked={vatIncluded}
                onChange={(e) => setVatIncluded(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[var(--brand-accent)]"
              />
              <div>
                <div className="text-xs font-semibold">
                  {t('settings.preferences.vatIncluded')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.preferences.vatHint')}
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canManage || !status?.connected}
                checked={consolidate}
                onChange={(e) => setConsolidate(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[var(--brand-accent)]"
              />
              <div>
                <div className="text-xs font-semibold">
                  {t('settings.preferences.consolidate')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.preferences.consolidateHint')}
                </div>
              </div>
            </label>
          </div>

          {prefsMsg && (
            <div
              className="md:col-span-2 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: prefsMsg.ok ? 'var(--status-ok-bg)' : 'var(--status-danger-bg)',
                color: prefsMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)',
              }}
            >
              {prefsMsg.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{prefsMsg.text}</span>
            </div>
          )}

          {canManage && status?.connected && (
            <div className="md:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={savingPrefs}
                className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-60 cursor-pointer"
                style={{
                  backgroundColor: 'var(--brand-primary)',
                  color: 'var(--brand-primary-fg)',
                }}
              >
                {savingPrefs && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('settings.preferences.savePrefs')}
              </button>
            </div>
          )}
        </form>
      </section>

      {/* 2b. Notification Channels (Telegram, Email SMTP, Webhooks) & Backup */}
      {settings?.engineMode === 'native' && (
        <ChannelsSection canManage={canManage} onBackupImported={onReload} />
      )}

      {/* 3. Appearance & Localization */}
      <section
        className="rounded-2xl p-5 sm:p-6 space-y-5"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex items-start gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
            style={{
              backgroundColor: 'var(--brand-accent-subtle)',
              color: 'var(--brand-accent)',
            }}
          >
            <Palette className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold">{t('settings.appearance.title')}</h3>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('settings.appearance.subtitle')}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {/* Brand */}
          <div>
            <div className="mb-2 text-xs font-semibold">{t('settings.appearance.brand')}</div>
            <div className="grid grid-cols-2 gap-2">
              {(['odoo', 'paradigm'] as const).map((b) => {
                const active = brand === b;
                return (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBrand(b)}
                    className="flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-raised)',
                      color: active ? 'var(--brand-primary-fg)' : 'var(--text-primary)',
                      border: `1px solid ${active ? 'var(--brand-primary)' : 'var(--border-default)'}`,
                    }}
                  >
                    {b === 'odoo' ? t('app.brandOdoo') : t('app.brandParadigm')}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Theme Mode */}
          <div>
            <div className="mb-2 text-xs font-semibold">{t('settings.appearance.theme')}</div>
            <div className="grid grid-cols-2 gap-2">
              {(['light', 'dark'] as const).map((m) => {
                const active = mode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className="flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-accent)' : 'var(--bg-raised)',
                      color: active ? 'var(--brand-accent-fg)' : 'var(--text-primary)',
                      border: `1px solid ${active ? 'var(--brand-accent)' : 'var(--border-default)'}`,
                    }}
                  >
                    {m === 'light' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    {m === 'light' ? t('header.lightMode') : t('header.darkMode')}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Language */}
          <div>
            <div className="mb-2 text-xs font-semibold">{t('settings.appearance.language')}</div>
            <div className="grid grid-cols-2 gap-2">
              {(['en', 'ar'] as const).map((l) => {
                const active = lang === l;
                return (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLang(l)}
                    className="flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-accent)' : 'var(--bg-raised)',
                      color: active ? 'var(--brand-accent-fg)' : 'var(--text-primary)',
                      border: `1px solid ${active ? 'var(--brand-accent)' : 'var(--border-default)'}`,
                    }}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    {l === 'en' ? 'English' : 'العربية'}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 4. Access Control & Standalone Users */}
      {isAdmin && (
        <section
          className="rounded-2xl p-5 sm:p-6 space-y-5"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex items-start gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--brand-primary-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">{t('settings.access.title')}</h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('settings.access.subtitle', { mode: settings?.authMode ?? 'hybrid' })}
              </p>
            </div>
          </div>

          {settings?.authMode === 'sso' ? (
            <div
              className="rounded-xl p-4 text-xs"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-secondary)',
              }}
            >
              {t('settings.access.ssoManagedNote')}
            </div>
          ) : (
            <div className="space-y-5">
              {/* Users Table */}
              <div className="overflow-x-auto rounded-xl" style={{ border: '1px solid var(--border-default)' }}>
                <table className="w-full text-start text-xs">
                  <thead style={{ backgroundColor: 'var(--bg-raised)' }}>
                    <tr>
                      <th className="px-4 py-2.5 text-start font-semibold">{t('settings.access.name')}</th>
                      <th className="px-4 py-2.5 text-start font-semibold">{t('settings.access.email')}</th>
                      <th className="px-4 py-2.5 text-start font-semibold">{t('settings.access.role')}</th>
                      <th className="px-4 py-2.5 text-start font-semibold">{t('settings.access.permissions')}</th>
                      <th className="px-4 py-2.5 text-end font-semibold">{t('settings.access.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => (
                      <tr
                        key={u.id}
                        style={{ borderTop: '1px solid var(--border-default)' }}
                      >
                        <td className="px-4 py-2.5 font-semibold">{u.name}</td>
                        <td className="px-4 py-2.5 font-mono" dir="ltr">
                          {u.email}
                        </td>
                        <td className="px-4 py-2.5 uppercase">{u.role}</td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {u.permissions.map((p) => (
                              <span
                                key={p}
                                className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                                style={{
                                  backgroundColor: 'var(--brand-accent-subtle)',
                                  color: 'var(--brand-accent)',
                                }}
                              >
                                {p}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-end">
                          {u.id !== user?.id && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteUser(u.id)}
                              className="rounded p-1.5 cursor-pointer"
                              style={{
                                backgroundColor: 'var(--status-danger-bg)',
                                color: 'var(--status-danger)',
                              }}
                              title={t('settings.access.deleteUser')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Add User Form */}
              <form
                onSubmit={handleCreateUser}
                className="grid grid-cols-1 gap-3 rounded-xl p-4 sm:grid-cols-2 lg:grid-cols-5"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={t('settings.access.name')}
                  className="rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="email"
                  required
                  dir="ltr"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder={t('settings.access.email')}
                  className="rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={t('settings.access.password')}
                  className="rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <div className="flex items-center gap-2">
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as 'admin' | 'viewer')}
                    className="flex-1 rounded-lg px-2.5 py-2 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="viewer">{t('header.roleViewer')}</option>
                    <option value="admin">{t('header.roleAdmin')}</option>
                  </select>
                  {newRole === 'viewer' && (
                    <label className="flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newCanManage}
                        onChange={(e) => setNewCanManage(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--brand-accent)]"
                      />
                      <span>manage</span>
                    </label>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('settings.access.create')}
                </button>
              </form>

              {userError && (
                <div
                  className="rounded-lg px-3 py-2 text-xs"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger)',
                  }}
                >
                  {userError}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
