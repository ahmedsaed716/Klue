import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArchiveRestore,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Bell,
  CheckCircle2,
  Cpu,
  Download,
  FileDown,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Send,
  Server,
  Shield,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Upload,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type {
  Carrier,
  GlobalAlertDefaults,
  LeadUnit,
  Permission,
  PortalUserRecord,
  RefreshEvery,
  ReportPeriod,
  TelecomLinesResponse,
  TelecomSettingsResponse,
  TelecomStatusResponse,
} from '../../shared/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { api } from '../lib/api';
import { formatBytes, formatDateTime } from '../lib/format';
import { ChannelsSection } from '../components/settings/ChannelsSection';
import { ConsolePanel } from '../components/settings/ConsolePanel';
import { CarrierLogo } from '../components/CarrierLogo';

interface SettingsPageProps {
  linesData?: TelecomLinesResponse | null;
  status: TelecomStatusResponse | null;
  onReload: () => Promise<void>;
}

type SettingsTab = 'general' | 'alerts' | 'channels' | 'data' | 'console' | 'server';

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

export function SettingsPage({ linesData, status, onReload }: SettingsPageProps) {
  const { t } = useTranslation();
  const {
    brand,
    setBrand,
    mode,
    setMode,
    matchCarrier,
    setMatchCarrier,
    clock,
    setClock,
    soundEnabled,
    setSoundEnabled,
    lang,
    setLang,
  } = useTheme();
  const { user, canManage, isAdmin } = useAuth();

  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [settings, setSettings] = useState<TelecomSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Connection form (klue-server proxy mode)
  const [klueUrl, setKlueUrl] = useState('');
  const [klueKey, setKlueKey] = useState('');
  const [savingConn, setSavingConn] = useState(false);
  const [connMsg, setConnMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Preferences (General + Report schedule)
  const [refreshEvery, setRefreshEvery] = useState<RefreshEvery>('1h');
  const [vatIncluded, setVatIncluded] = useState(false);
  const [consolidate, setConsolidate] = useState(true);
  const [carrierOrder, setCarrierOrder] = useState<Carrier[]>(['we', 'vodafone', 'orange', 'etisalat']);
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('cycle');
  const [serverLang, setServerLang] = useState<'en' | 'ar'>('en');
  const [dailyAt, setDailyAt] = useState('21:30');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsMsg, setPrefsMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Global Default Alerts ("Alerts for all numbers", Screenshot 5)
  const [globalAlerts, setGlobalAlerts] = useState<GlobalAlertDefaults>({
    mainQuotaEnabled: true,
    mainQuotaValue: 10,
    mainQuotaMore: [],
    otherBundlesEnabled: true,
    renewalEnabled: true,
    renewalValue: 2,
    renewalUnit: 'days',
    renewalDay: true,
  });
  const [applyingAlerts, setApplyingAlerts] = useState(false);
  const [alertsMsg, setAlertsMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Data tab (selective passphrase-sealed .klue export + import + archived manager)
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>([]);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [pendingImportPayload, setPendingImportPayload] = useState<unknown | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importPassError, setImportPassError] = useState<string | null>(null);
  const [confirmRemoveArchivedId, setConfirmRemoveArchivedId] = useState<string | null>(null);
  const [dataMsg, setDataMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Users management (Server tab)
  const [users, setUsers] = useState<PortalUserRecord[]>([]);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'viewer'>('viewer');
  const [newCanManage, setNewCanManage] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [userError, setUserError] = useState<string | null>(null);

  const isNative = settings?.engineMode === 'native' || status?.engineMode === 'native';
  const allLines = linesData?.lines ?? [];

  const loadSettings = useCallback(async () => {
    try {
      const data = await api.getSettings();
      setSettings(data);
      setKlueUrl(data.connection.klueUrl || '');
      setRefreshEvery(data.shared.refresh);
      setVatIncluded(data.shared.vatIncluded);
      setConsolidate(data.shared.consolidate);
      if (Array.isArray(data.shared.carrierOrder) && data.shared.carrierOrder.length > 0) {
        setCarrierOrder(data.shared.carrierOrder);
      }
      if (data.server) {
        setReportPeriod(data.server.report.period);
        setServerLang(data.server.lang);
        setDailyAt(data.server.report.daily_at);
        if (data.server.clock === '12h' || data.server.clock === '24h') {
          setClock(data.server.clock);
        }
      }
      if (data.engineMode === 'native') {
        try {
          const ga = await api.getGlobalAlerts();
          setGlobalAlerts(ga.defaults);
        } catch {
          // ignore
        }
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
  }, [isAdmin, setClock]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const persistPreferences = async (patch: {
    refresh?: RefreshEvery;
    vatIncluded?: boolean;
    consolidate?: boolean;
    carrierOrder?: Carrier[];
    clock?: '24h' | '12h';
    lang?: 'en' | 'ar';
    period?: ReportPeriod;
    daily_at?: string;
  }) => {
    if (!canManage) return;
    setSavingPrefs(true);
    setPrefsMsg(null);
    try {
      await api.savePreferences({
        refresh: patch.refresh ?? refreshEvery,
        vatIncluded: patch.vatIncluded ?? vatIncluded,
        consolidate: patch.consolidate ?? consolidate,
        carrierOrder: patch.carrierOrder ?? carrierOrder,
        server: {
          lang: patch.lang ?? serverLang,
          clock: patch.clock ?? clock,
          report: {
            period: patch.period ?? reportPeriod,
            daily_at: patch.daily_at ?? dailyAt,
          },
        },
      });
      setPrefsMsg({ ok: true, text: t('settings.preferences.saved') });
      await onReload();
    } catch (err) {
      setPrefsMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save preferences',
      });
    } finally {
      setSavingPrefs(false);
    }
  };

  const moveCarrier = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= carrierOrder.length) return;
    const next = [...carrierOrder];
    [next[idx], next[target]] = [next[target], next[idx]];
    setCarrierOrder(next);
    void persistPreferences({ carrierOrder: next });
  };

  const updateGlobalAlerts = async (next: GlobalAlertDefaults) => {
    setGlobalAlerts(next);
    if (!canManage || !isNative) return;
    try {
      await api.saveGlobalAlerts(next);
    } catch {
      // ignore transient save errors
    }
  };

  const handleApplyAlertsToAll = async () => {
    if (!canManage || !isNative) return;
    setApplyingAlerts(true);
    setAlertsMsg(null);
    try {
      const res = await api.applyGlobalAlertsToAll(globalAlerts);
      setAlertsMsg({
        ok: true,
        text: t('settings.globalAlerts.appliedMsg', { count: res.updated }),
      });
      await onReload();
    } catch (err) {
      setAlertsMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to apply alert defaults',
      });
    } finally {
      setApplyingAlerts(false);
    }
  };

  const finishImport = async (parsed: unknown, passphrase?: string) => {
    setDataMsg(null);
    setImportPassError(null);
    try {
      const res = await api.importBackup(parsed, passphrase);
      setPendingImportPayload(null);
      setImportPassphrase('');
      setDataMsg({
        ok: true,
        text: t('settings.backup.importedMsg', {
          importedLines: res.importedLines,
          mergedLines: res.mergedLines,
          importedGroups: res.importedGroups,
        }),
      });
      await onReload();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import numbers file';
      if (passphrase !== undefined) {
        setImportPassError(msg);
      } else {
        setDataMsg({ ok: false, text: msg });
      }
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDataMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { seal?: unknown; lines?: Array<{ password?: string }> };
      const hasSealedPasswords =
        Boolean(parsed?.seal) &&
        Array.isArray(parsed?.lines) &&
        parsed.lines.some((l) => Boolean(l?.password));
      if (hasSealedPasswords) {
        setPendingImportPayload(parsed);
        setImportPassphrase('');
        setImportPassError(null);
        return;
      }
      await finishImport(parsed);
    } catch (err) {
      setDataMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to read export file',
      });
    }
  };

  const handleRestoreArchived = async (id: string) => {
    await api.updateLine(id, { archived: false });
    await onReload();
  };

  const handleRemoveArchived = async (id: string) => {
    if (confirmRemoveArchivedId !== id) {
      setConfirmRemoveArchivedId(id);
      return;
    }
    await api.deleteLine(id);
    setConfirmRemoveArchivedId(null);
    await onReload();
  };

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
        <Loader2 className="h-7 w-7 animate-spin" style={{ color: 'var(--brand-accent)' }} />
      </div>
    );
  }

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: t('settings.tabs.general'), icon: <SlidersHorizontal className="h-4 w-4" /> },
    ...(isNative
      ? [
          { id: 'alerts' as const, label: t('settings.tabs.alerts'), icon: <Bell className="h-4 w-4" /> },
          { id: 'channels' as const, label: t('settings.tabs.channels'), icon: <Send className="h-4 w-4" /> },
          { id: 'data' as const, label: t('settings.tabs.data'), icon: <ArrowLeftRight className="h-4 w-4" /> },
          ...(canManage
            ? [{ id: 'console' as const, label: t('settings.tabs.console'), icon: <Terminal className="h-4 w-4" /> }]
            : []),
        ]
      : []),
    { id: 'server', label: t('settings.tabs.server'), icon: <Server className="h-4 w-4" /> },
  ];

  return (
    <div className="space-y-5">
      <div>
        <div
          className="text-[11px] font-bold uppercase tracking-wider"
          style={{ color: 'var(--brand-accent)' }}
        >
          KLUE
        </div>
        <h2 className="text-2xl font-extrabold tracking-tight">{t('settings.title')}</h2>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          {t('settings.subtitle')}
        </p>
      </div>

      {/* Klue Left-Sidebar Tabbed Settings Container (Screenshots 4, 5, 6) */}
      <div
        className="grid grid-cols-1 overflow-hidden rounded-2xl lg:grid-cols-12"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        {/* Left Navigation Column */}
        <aside
          className="flex flex-row gap-1 overflow-x-auto p-3 lg:col-span-3 lg:flex-col lg:border-e lg:p-4"
          style={{ borderColor: 'var(--border-default)' }}
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className="flex shrink-0 items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--brand-primary-subtle)' : 'transparent',
                  color: active ? 'var(--brand-accent)' : 'var(--text-secondary)',
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </aside>

        {/* Right Content Pane */}
        <div className="p-6 lg:col-span-9 space-y-6">
          {/* ── 1. GENERAL TAB (Screenshot 4) ────────────────────────────────── */}
          {activeTab === 'general' && (
            <div className="space-y-6">
              {/* Theme Visual Cards: Light | Dark | Match carrier */}
              <div>
                <label className="mb-2.5 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.appearance.modeLabel')}
                </label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {/* Light Card */}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('light');
                      setMatchCarrier(false);
                    }}
                    className="overflow-hidden rounded-xl text-start transition cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: `2px solid ${
                        mode === 'light' && !matchCarrier
                          ? 'var(--brand-primary)'
                          : 'var(--border-default)'
                      }`,
                    }}
                  >
                    <div className="grid h-12 grid-cols-4">
                      <div style={{ backgroundColor: '#FFFFFF' }} />
                      <div style={{ backgroundColor: '#F1F5F9' }} />
                      <div style={{ backgroundColor: '#1E293B' }} />
                      <div style={{ backgroundColor: 'var(--brand-primary)' }} />
                    </div>
                    <div className="px-3 py-2 text-xs font-bold">{t('settings.appearance.light')}</div>
                  </button>

                  {/* Dark Card */}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('dark');
                      setMatchCarrier(false);
                    }}
                    className="overflow-hidden rounded-xl text-start transition cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: `2px solid ${
                        mode === 'dark' && !matchCarrier
                          ? 'var(--brand-primary)'
                          : 'var(--border-default)'
                      }`,
                    }}
                  >
                    <div className="grid h-12 grid-cols-4">
                      <div style={{ backgroundColor: '#18181B' }} />
                      <div style={{ backgroundColor: '#27272A' }} />
                      <div style={{ backgroundColor: '#F8FAFC' }} />
                      <div style={{ backgroundColor: 'var(--brand-primary)' }} />
                    </div>
                    <div className="px-3 py-2 text-xs font-bold">{t('settings.appearance.dark')}</div>
                  </button>

                  {/* Match Carrier Card (WE purple, Vodafone red, Orange orange, dark) */}
                  <button
                    type="button"
                    onClick={() => setMatchCarrier(!matchCarrier)}
                    className="overflow-hidden rounded-xl text-start transition cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: `2px solid ${
                        matchCarrier ? 'var(--brand-primary)' : 'var(--border-default)'
                      }`,
                    }}
                  >
                    <div className="grid h-12 grid-cols-4">
                      <div style={{ backgroundColor: '#6D28D9' }} />
                      <div style={{ backgroundColor: '#E60000' }} />
                      <div style={{ backgroundColor: '#FF7900' }} />
                      <div style={{ backgroundColor: '#18181B' }} />
                    </div>
                    <div className="px-3 py-2 text-xs font-bold">
                      {t('settings.appearance.matchCarrier')}
                    </div>
                  </button>
                </div>
                <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.appearance.matchCarrierHelp')}
                </p>
              </div>

              {/* Dual Brand System Switcher (Odoo | Paradigm) */}
              <div>
                <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.appearance.brandLabel')}
                </label>
                <div
                  className="inline-flex rounded-xl p-1"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {(['odoo', 'paradigm'] as const).map((b) => {
                    const active = brand === b;
                    return (
                      <button
                        key={b}
                        type="button"
                        onClick={() => setBrand(b)}
                        className="rounded-lg px-4 py-1.5 text-xs font-bold transition cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                          color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                        }}
                      >
                        {b === 'odoo' ? t('app.brandOdoo') : t('app.brandParadigm')}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Language & Time Format */}
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    {t('settings.appearance.languageLabel')}
                  </label>
                  <div
                    className="inline-flex rounded-xl p-1"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    {(
                      [
                        ['en', 'English'],
                        ['ar', 'العربية'],
                      ] as const
                    ).map(([code, label]) => {
                      const active = lang === code;
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() => setLang(code)}
                          className="rounded-lg px-4 py-1.5 text-xs font-bold transition cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                            color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    {t('settings.appearance.timeFormat')}
                  </label>
                  <div
                    className="inline-flex rounded-xl p-1"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    {(
                      [
                        ['24h', '21:51'],
                        ['12h', '9:51 PM'],
                      ] as const
                    ).map(([val, label]) => {
                      const active = clock === val;
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() => {
                            setClock(val);
                            void persistPreferences({ clock: val });
                          }}
                          className="rounded-lg px-4 py-1.5 text-xs font-bold tabular-nums transition cursor-pointer"
                          dir="ltr"
                          style={{
                            backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                            color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Check quotas every */}
              <div>
                <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.preferences.checkQuotasEvery')}
                </label>
                <div
                  className="inline-flex flex-wrap rounded-xl p-1"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {(
                    [
                      ['15m', t('settings.preferences.interval15mShort')],
                      ['1h', t('settings.preferences.interval1hShort')],
                      ['3h', t('settings.preferences.interval3hShort')],
                      ['6h', t('settings.preferences.interval6hShort')],
                    ] as const
                  ).map(([val, label]) => {
                    const active = refreshEvery === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        disabled={!canManage}
                        onClick={() => {
                          setRefreshEvery(val);
                          void persistPreferences({ refresh: val });
                        }}
                        className="rounded-lg px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-60"
                        style={{
                          backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                          color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.preferences.checkQuotasHelp')}
                </p>
              </div>

              {/* Recharge amounts: Without VAT | With VAT */}
              <div>
                <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.preferences.rechargeAmounts')}
                </label>
                <div
                  className="inline-flex rounded-xl p-1"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {(
                    [
                      [false, t('settings.preferences.withoutVat')],
                      [true, t('settings.preferences.withVat')],
                    ] as const
                  ).map(([val, label]) => {
                    const active = vatIncluded === val;
                    return (
                      <button
                        key={String(val)}
                        type="button"
                        disabled={!canManage}
                        onClick={() => {
                          setVatIncluded(val);
                          void persistPreferences({ vatIncluded: val });
                        }}
                        className="rounded-lg px-4 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-60"
                        style={{
                          backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                          color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.preferences.vatHelp')}
                </p>
              </div>

              {/* Related bundles: Together | Each on its own */}
              <div>
                <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.preferences.relatedBundles')}
                </label>
                <div
                  className="inline-flex rounded-xl p-1"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {(
                    [
                      [true, t('settings.preferences.together')],
                      [false, t('settings.preferences.eachOnItsOwn')],
                    ] as const
                  ).map(([val, label]) => {
                    const active = consolidate === val;
                    return (
                      <button
                        key={String(val)}
                        type="button"
                        disabled={!canManage}
                        onClick={() => {
                          setConsolidate(val);
                          void persistPreferences({ consolidate: val });
                        }}
                        className="rounded-lg px-4 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-60"
                        style={{
                          backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                          color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.preferences.consolidateHelp')}
                </p>
              </div>

              {/* Notification Sound Toggle */}
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <Volume2 className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                  <div>
                    <div className="text-xs font-semibold">{t('settings.appearance.alertSounds')}</div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('settings.appearance.alertSoundsHelp')}
                    </p>
                  </div>
                </div>
                <ToggleSwitch checked={soundEnabled} onChange={setSoundEnabled} />
              </div>

              {/* Carrier Display Order */}
              <div>
                <label className="mb-2 block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.preferences.carrierOrder')}
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {carrierOrder.map((c, idx) => (
                    <div
                      key={c}
                      className="flex items-center justify-between rounded-xl px-3 py-2 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-raised)',
                        border: '1px solid var(--border-default)',
                      }}
                    >
                      <div className="flex items-center gap-2.5">
                        <CarrierLogo carrier={c} size="sm" />
                        <span className="font-semibold">{t(`carriers.${c}`)}</span>
                      </div>
                      {canManage && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveCarrier(idx, -1)}
                            className="rounded p-1 transition hover:opacity-80 disabled:opacity-30 cursor-pointer"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === carrierOrder.length - 1}
                            onClick={() => moveCarrier(idx, 1)}
                            className="rounded p-1 transition hover:opacity-80 disabled:opacity-30 cursor-pointer"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {prefsMsg && (
                <div
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: prefsMsg.ok
                      ? 'var(--status-ok-bg)'
                      : 'var(--status-danger-bg)',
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
            </div>
          )}

          {/* ── 2. ALERTS TAB ("ALERTS FOR ALL NUMBERS", Screenshot 5) ───────── */}
          {activeTab === 'alerts' && isNative && (
            <div className="space-y-5">
              <div
                className="border-b pb-2 text-[11px] font-bold uppercase tracking-wider"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-muted)',
                }}
              >
                {t('settings.globalAlerts.header')}
              </div>

              {/* Main quota threshold row */}
              <div
                className="space-y-3 pb-4"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <ToggleSwitch
                      disabled={!canManage}
                      checked={globalAlerts.mainQuotaEnabled}
                      onChange={(v) => void updateGlobalAlerts({ ...globalAlerts, mainQuotaEnabled: v })}
                    />
                    <span className="text-sm font-semibold">
                      {t('settings.globalAlerts.alertMainQuota')}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={99}
                      dir="ltr"
                      disabled={!canManage || !globalAlerts.mainQuotaEnabled}
                      value={globalAlerts.mainQuotaValue}
                      onChange={(e) =>
                        void updateGlobalAlerts({
                          ...globalAlerts,
                          mainQuotaValue: Number(e.target.value) || 10,
                        })
                      }
                      className="w-16 rounded-lg px-2.5 py-1.5 text-sm font-semibold tabular-nums outline-none disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('settings.globalAlerts.pctLeft')}
                    </span>
                    {canManage && (
                      <button
                        type="button"
                        disabled={!globalAlerts.mainQuotaEnabled}
                        title={t('alertsEditor.addThreshold')}
                        onClick={() =>
                          void updateGlobalAlerts({
                            ...globalAlerts,
                            mainQuotaMore: [...globalAlerts.mainQuotaMore, 5],
                          })
                        }
                        className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer disabled:opacity-40"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                {globalAlerts.mainQuotaMore.length > 0 && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {globalAlerts.mainQuotaMore.map((val, idx) => (
                      <div key={idx} className="inline-flex items-center gap-1.5">
                        <input
                          type="number"
                          min={1}
                          max={99}
                          dir="ltr"
                          disabled={!canManage}
                          value={val}
                          onChange={(e) =>
                            void updateGlobalAlerts({
                              ...globalAlerts,
                              mainQuotaMore: globalAlerts.mainQuotaMore.map((item, i) =>
                                i === idx ? Number(e.target.value) || 5 : item,
                              ),
                            })
                          }
                          className="w-14 rounded-lg px-2 py-1 text-xs font-semibold tabular-nums outline-none"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            border: '1px solid var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>%</span>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() =>
                              void updateGlobalAlerts({
                                ...globalAlerts,
                                mainQuotaMore: globalAlerts.mainQuotaMore.filter((_, i) => i !== idx),
                              })
                            }
                            className="p-1 cursor-pointer"
                            style={{ color: 'var(--status-danger)' }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Other bundles row */}
              <div
                className="flex items-center gap-3 pb-4"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <ToggleSwitch
                  disabled={!canManage}
                  checked={globalAlerts.otherBundlesEnabled}
                  onChange={(v) =>
                    void updateGlobalAlerts({ ...globalAlerts, otherBundlesEnabled: v })
                  }
                />
                <span className="text-sm font-semibold">
                  {t('settings.globalAlerts.alsoOtherBundles')}
                </span>
              </div>

              {/* Renewal lead row */}
              <div
                className="flex flex-wrap items-center gap-3 pb-4"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <ToggleSwitch
                  disabled={!canManage}
                  checked={globalAlerts.renewalEnabled}
                  onChange={(v) => void updateGlobalAlerts({ ...globalAlerts, renewalEnabled: v })}
                />
                <span className="text-sm font-semibold">{t('alertsEditor.remindMe')}</span>
                <input
                  type="number"
                  min={1}
                  max={90}
                  dir="ltr"
                  disabled={!canManage || !globalAlerts.renewalEnabled}
                  value={globalAlerts.renewalValue}
                  onChange={(e) =>
                    void updateGlobalAlerts({
                      ...globalAlerts,
                      renewalValue: Number(e.target.value) || 2,
                    })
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
                    const active = globalAlerts.renewalUnit === u;
                    return (
                      <button
                        key={u}
                        type="button"
                        disabled={!canManage || !globalAlerts.renewalEnabled}
                        onClick={() =>
                          void updateGlobalAlerts({ ...globalAlerts, renewalUnit: u })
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

              {/* Renewal day row */}
              <div
                className="flex items-center gap-3 pb-4"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <ToggleSwitch
                  disabled={!canManage}
                  checked={globalAlerts.renewalDay}
                  onChange={(v) => void updateGlobalAlerts({ ...globalAlerts, renewalDay: v })}
                />
                <span className="text-sm font-semibold">{t('alertsEditor.renewalDay')}</span>
              </div>

              {/* Apply to all numbers footer */}
              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <p className="max-w-md text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.globalAlerts.applyHelp')}
                </p>
                {canManage && (
                  <button
                    type="button"
                    disabled={applyingAlerts}
                    onClick={() => void handleApplyAlertsToAll()}
                    className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  >
                    {applyingAlerts && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t('settings.globalAlerts.applyAllBtn')}
                  </button>
                )}
              </div>

              {alertsMsg && (
                <div
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: alertsMsg.ok
                      ? 'var(--status-ok-bg)'
                      : 'var(--status-danger-bg)',
                    color: alertsMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)',
                  }}
                >
                  {alertsMsg.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{alertsMsg.text}</span>
                </div>
              )}
            </div>
          )}

          {/* ── 3. CHANNELS TAB (Telegram, Email SMTP, Webhooks) ─────────────── */}
          {activeTab === 'channels' && isNative && (
            <ChannelsSection canManage={canManage} onBackupImported={onReload} hideBackup />
          )}

          {/* ── 4. DATA TAB ("YOUR NUMBERS", Screenshot 6) ───────────────────── */}
          {activeTab === 'data' && isNative && (
            <div className="space-y-5">
              <div
                className="border-b pb-2 text-[11px] font-bold uppercase tracking-wider"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-muted)',
                }}
              >
                {t('settings.data.header')}
              </div>

              {/* Export numbers row */}
              <div
                className="flex flex-wrap items-center justify-between gap-4 pb-5"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <div>
                  <div className="text-sm font-bold">{t('settings.data.exportTitle')}</div>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('settings.data.exportSubtitle')}
                  </p>
                </div>
                {canManage && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedExportIds(allLines.map((l) => l.id));
                      setExportModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t('settings.data.exportBtn')}
                  </button>
                )}
              </div>

              {/* Import numbers row */}
              <div
                className="flex flex-wrap items-center justify-between gap-4 pb-5"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <div>
                  <div className="text-sm font-bold">{t('settings.data.importTitle')}</div>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('settings.data.importSubtitle')}
                  </p>
                </div>
                {canManage && (
                  <label
                    className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {t('settings.data.importBtn')}
                    <input
                      type="file"
                      accept=".klue,application/json,.json"
                      onChange={handleImportFile}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {/* Archived Numbers Manager */}
              <div className="space-y-3 pt-2">
                <div
                  className="border-b pb-2 text-[11px] font-bold uppercase tracking-wider"
                  style={{
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {t('settings.data.archivedHeader')}
                </div>
                {allLines.filter((l) => l.archived).length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('settings.data.noArchived')}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {allLines
                      .filter((l) => l.archived)
                      .map((l) => (
                        <div
                          key={l.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-xs"
                          style={{
                            backgroundColor: 'var(--bg-raised)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <CarrierLogo carrier={l.carrier} size="sm" />
                            <div className="min-w-0">
                              <div className="truncate font-bold">{l.displayName}</div>
                              <div
                                className="font-mono text-[11px]"
                                dir="ltr"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {l.prettyNumber}
                              </div>
                            </div>
                          </div>
                          {canManage && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleRestoreArchived(l.id)}
                                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: 'var(--brand-primary)',
                                  color: 'var(--brand-primary-fg)',
                                }}
                              >
                                <ArchiveRestore className="h-3.5 w-3.5" />
                                {t('settings.data.restore')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRemoveArchived(l.id)}
                                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                                style={{
                                  backgroundColor: 'var(--status-danger-bg)',
                                  color: 'var(--status-danger)',
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {confirmRemoveArchivedId === l.id
                                  ? t('settings.data.confirmRemove')
                                  : t('card.delete')}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {dataMsg && (
                <div
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: dataMsg.ok
                      ? 'var(--status-ok-bg)'
                      : 'var(--status-danger-bg)',
                    color: dataMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)',
                  }}
                >
                  {dataMsg.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{dataMsg.text}</span>
                </div>
              )}
            </div>
          )}

          {/* ── 4b. LIVE DEBUG CONSOLE TAB ──────────────────────────────────── */}
          {activeTab === 'console' && isNative && canManage && <ConsolePanel />}

          {/* ── 5. SERVER, REPORTS & USERS TAB ───────────────────────────────── */}
          {activeTab === 'server' && (
            <div className="space-y-6">
              {/* Engine Status / Connection */}
              <div
                className="rounded-xl p-4 space-y-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">
                      {isNative
                        ? t('settings.connection.nativeTitle')
                        : t('settings.connection.title')}
                    </h3>
                    <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {isNative
                        ? t('settings.connection.nativeSubtitle')
                        : t('settings.connection.subtitle')}
                    </p>
                  </div>
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                    style={{
                      backgroundColor: 'var(--status-ok-bg)',
                      color: 'var(--status-ok)',
                    }}
                  >
                    <Lock className="h-3 w-3" />
                    {isNative ? 'Node.js + SQLite · AES-256-GCM' : t('settings.connection.encryptedBadge')}
                  </span>
                </div>

                {!isNative && (
                  <form onSubmit={handleSaveConnection} className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold">
                          {t('settings.connection.urlLabel')}
                        </label>
                        <input
                          type="text"
                          dir="ltr"
                          disabled={!canManage || Boolean(settings?.connection.envManagedUrl)}
                          value={klueUrl}
                          onChange={(e) => setKlueUrl(e.target.value)}
                          placeholder={t('settings.connection.urlPlaceholder')}
                          className="w-full rounded-lg px-3 py-2 text-xs outline-none disabled:opacity-60"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            border: '1px solid var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold">
                          {t('settings.connection.keyLabel')}
                        </label>
                        <input
                          type="password"
                          dir="ltr"
                          disabled={!canManage || Boolean(settings?.connection.envManagedKey)}
                          value={klueKey}
                          onChange={(e) => setKlueKey(e.target.value)}
                          placeholder={
                            settings?.connection.hasKey
                              ? t('settings.connection.keySetHint')
                              : t('settings.connection.keyPlaceholder')
                          }
                          className="w-full rounded-lg px-3 py-2 text-xs outline-none disabled:opacity-60"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            border: '1px solid var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                    </div>
                    {connMsg && (
                      <div
                        className="rounded-lg px-3 py-2 text-xs"
                        style={{
                          backgroundColor: connMsg.ok
                            ? 'var(--status-ok-bg)'
                            : 'var(--status-danger-bg)',
                          color: connMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)',
                        }}
                      >
                        {connMsg.text}
                      </div>
                    )}
                    {canManage &&
                      !(settings?.connection.envManagedUrl && settings?.connection.envManagedKey) && (
                        <button
                          type="submit"
                          disabled={savingConn}
                          className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer"
                          style={{
                            backgroundColor: 'var(--brand-primary)',
                            color: 'var(--brand-primary-fg)',
                          }}
                        >
                          {savingConn && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {savingConn
                            ? t('settings.connection.testing')
                            : t('settings.connection.saveAndTest')}
                        </button>
                      )}
                  </form>
                )}

                {status?.connected && (
                  <div className="grid grid-cols-2 gap-3 pt-2 text-xs md:grid-cols-4">
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {t('settings.connection.startedAt')}
                      </div>
                      <div className="mt-0.5 font-semibold">
                        {formatDateTime(status.startedAt, lang)}
                      </div>
                    </div>
                    {status.host && (
                      <>
                        <div>
                          <div className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                            <Cpu className="h-3 w-3" />
                            {t('settings.connection.cpu')}
                          </div>
                          <div className="mt-0.5 font-semibold tabular-nums" dir="ltr">
                            {status.host.cpu !== null ? `${status.host.cpu.toFixed(1)}%` : '—'} (
                            {status.host.cores}c)
                          </div>
                        </div>
                        <div>
                          <div className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                            <HardDrive className="h-3 w-3" />
                            {t('settings.connection.memory')}
                          </div>
                          <div className="mt-0.5 font-semibold tabular-nums" dir="ltr">
                            {formatBytes(status.host.ramUsed)} / {formatBytes(status.host.ramTotal)}
                          </div>
                        </div>
                      </>
                    )}
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {t('settings.connection.timeZone')}
                      </div>
                      <div className="mt-0.5 font-semibold" dir="ltr">
                        {status.timeZone || '—'}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Daily PDF Report Schedule */}
              <div
                className="rounded-xl p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold">
                    <FileDown className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                    <span>{t('settings.preferences.reportPeriod')}</span>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold">
                      {t('settings.preferences.reportPeriod')}
                    </label>
                    <select
                      disabled={!canManage}
                      value={reportPeriod}
                      onChange={(e) => {
                        const v = e.target.value as ReportPeriod;
                        setReportPeriod(v);
                        void persistPreferences({ period: v });
                      }}
                      className="w-full rounded-lg px-3 py-2 text-xs outline-none"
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
                  <div>
                    <label className="mb-1 block text-xs font-semibold">
                      {t('settings.preferences.reportLang')}
                    </label>
                    <select
                      disabled={!canManage}
                      value={serverLang}
                      onChange={(e) => {
                        const v = e.target.value as 'en' | 'ar';
                        setServerLang(v);
                        void persistPreferences({ lang: v });
                      }}
                      className="w-full rounded-lg px-3 py-2 text-xs outline-none"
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
                      onChange={(e) => {
                        setDailyAt(e.target.value);
                        void persistPreferences({ daily_at: e.target.value });
                      }}
                      className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        border: '1px solid var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </div>
                {savingPrefs && (
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('modals.saving')}
                  </div>
                )}
              </div>

              {/* Portal Access & Users */}
              <div
                className="rounded-xl p-4 space-y-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold">
                    <Users className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                    <span>{t('settings.users.title')}</span>
                  </div>
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase"
                    style={{
                      backgroundColor: 'var(--brand-primary-subtle)',
                      color: 'var(--brand-accent)',
                    }}
                  >
                    <Shield className="h-3 w-3" />
                    {t('settings.users.authMode', { mode: settings?.authMode || 'hybrid' })}
                  </span>
                </div>

                {isAdmin && settings?.authMode !== 'sso' && (
                  <>
                    <form
                      onSubmit={handleCreateUser}
                      className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5"
                    >
                      <input
                        type="text"
                        required
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder={t('settings.users.name')}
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
                        placeholder={t('settings.users.email')}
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
                        placeholder={t('settings.users.password')}
                        className="rounded-lg px-3 py-2 text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          border: '1px solid var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <select
                        value={newRole}
                        onChange={(e) => {
                          const next = e.target.value as 'admin' | 'viewer';
                          setNewRole(next);
                          if (next === 'admin') setNewCanManage(true);
                        }}
                        className="rounded-lg px-3 py-2 text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          border: '1px solid var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="viewer">{t('settings.users.roleViewer')}</option>
                        <option value="admin">{t('settings.users.roleAdmin')}</option>
                      </select>
                      <button
                        type="submit"
                        disabled={creatingUser}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold cursor-pointer"
                        style={{
                          backgroundColor: 'var(--brand-primary)',
                          color: 'var(--brand-primary-fg)',
                        }}
                      >
                        {creatingUser ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        {t('settings.users.createBtn')}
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

                    <div className="space-y-1.5">
                      {users.map((u) => (
                        <div
                          key={u.id}
                          className="flex items-center justify-between rounded-lg px-3 py-2 text-xs"
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          <div>
                            <span className="font-bold">{u.name}</span>{' '}
                            <span dir="ltr" style={{ color: 'var(--text-muted)' }}>
                              ({u.email})
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className="rounded px-2 py-0.5 text-[10px] font-semibold uppercase"
                              style={{
                                backgroundColor: 'var(--bg-raised)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              {u.role}
                            </span>
                            {u.id !== user?.id && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteUser(u.id)}
                                className="rounded p-1 cursor-pointer"
                                style={{ color: 'var(--status-danger)' }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {(!isAdmin || settings?.authMode === 'sso') && (
                  <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                    <KeyRound className="h-4 w-4" />
                    <span>
                      {user?.email} ({user?.role})
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Selective Export Numbers Modal (Screenshot 6) */}
      {exportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
          <div
            className="w-full max-w-md rounded-2xl shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div
              className="flex items-center justify-between px-5 py-4"
              style={{ borderBottom: '1px solid var(--border-default)' }}
            >
              <h3 className="text-base font-bold">{t('settings.data.exportTitle')}</h3>
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="rounded-lg p-1.5 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: 'var(--text-muted)' }}>{t('settings.data.pickExport')}</span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedExportIds(
                      selectedExportIds.length === allLines.length
                        ? []
                        : allLines.map((l) => l.id),
                    )
                  }
                  className="font-semibold underline cursor-pointer"
                  style={{ color: 'var(--brand-accent)' }}
                >
                  {selectedExportIds.length === allLines.length
                    ? t('settings.data.clearAll')
                    : t('settings.data.selectAll')}
                </button>
              </div>
              <div
                className="max-h-56 space-y-1.5 overflow-y-auto rounded-xl p-2.5"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {allLines.length === 0 ? (
                  <p className="py-3 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('dashboard.noLinesTitle')}
                  </p>
                ) : (
                  allLines.map((l) => {
                    const checked = selectedExportIds.includes(l.id);
                    return (
                      <label
                        key={l.id}
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setSelectedExportIds((prev) =>
                                e.target.checked
                                  ? [...prev, l.id]
                                  : prev.filter((id) => id !== l.id),
                              )
                            }
                            className="h-4 w-4 rounded accent-[var(--brand-accent)]"
                          />
                          <span className="truncate font-semibold">{l.displayName}</span>
                        </div>
                        <span className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--text-muted)' }}>
                          {l.prettyNumber}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>

              {/* Optional Passphrase to seal carrier passwords inside .klue */}
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-xs font-semibold">
                  <Lock className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                  <span>{t('settings.data.passphraseLabel')}</span>
                </label>
                <input
                  type="password"
                  value={exportPassphrase}
                  onChange={(e) => {
                    setExportPassphrase(e.target.value);
                    setExportError(null);
                  }}
                  placeholder={t('settings.data.passphrasePlaceholder')}
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.data.passphraseHelp')}
                </p>
                {exportError && (
                  <p className="text-xs font-medium" style={{ color: 'var(--status-danger)' }}>
                    {exportError}
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setExportModalOpen(false);
                    setExportPassphrase('');
                    setExportError(null);
                  }}
                  className="rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('modals.cancel')}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (exportPassphrase.length > 0 && exportPassphrase.length < 8) {
                      setExportError(t('settings.data.passphraseTooShort'));
                      return;
                    }
                    try {
                      await api.exportBackup({
                        ids:
                          selectedExportIds.length > 0 && selectedExportIds.length < allLines.length
                            ? selectedExportIds
                            : undefined,
                        passphrase: exportPassphrase || undefined,
                      });
                      setExportPassphrase('');
                      setExportError(null);
                      setExportModalOpen(false);
                    } catch (err) {
                      setExportError(err instanceof Error ? err.message : 'Export failed');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  {t('settings.data.exportNow')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Passphrase Unlock Modal for Sealed .klue Imports */}
      {Boolean(pendingImportPayload) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
          <div
            className="w-full max-w-md rounded-2xl shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div
              className="flex items-center justify-between px-5 py-4"
              style={{ borderBottom: '1px solid var(--border-default)' }}
            >
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                <h3 className="text-base font-bold">{t('settings.data.unlockTitle')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setPendingImportPayload(null)}
                className="rounded-lg p-1.5 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void finishImport(pendingImportPayload, importPassphrase);
              }}
              className="space-y-4 p-5"
            >
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('settings.data.unlockBody')}
              </p>
              <input
                type="password"
                required
                autoFocus
                value={importPassphrase}
                onChange={(e) => setImportPassphrase(e.target.value)}
                placeholder={t('settings.data.unlockPlaceholder')}
                className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              {importPassError && (
                <div
                  className="rounded-lg px-3 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger)',
                  }}
                >
                  {importPassError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingImportPayload(null)}
                  className="rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('modals.cancel')}
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  <Upload className="h-3.5 w-3.5" />
                  {t('settings.data.unlockBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
