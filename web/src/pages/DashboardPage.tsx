import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  FileDown,
  FolderKanban,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Server,
  Signal,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  Carrier,
  LineGroup,
  NormalizedLine,
  TelecomLinesResponse,
  TelecomStatusResponse,
} from '../../shared/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { api } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { LineCard } from '../components/LineCard';
import { AddLineModal } from '../components/modals/AddLineModal';
import { EditLineModal } from '../components/modals/EditLineModal';
import { DeleteLineModal } from '../components/modals/DeleteLineModal';

interface DashboardPageProps {
  linesData: TelecomLinesResponse | null;
  status: TelecomStatusResponse | null;
  loading: boolean;
  onReload: () => Promise<void>;
}

export function DashboardPage({
  linesData,
  status,
  loading,
  onReload,
}: DashboardPageProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const { canManage } = useAuth();
  const navigate = useNavigate();

  const [carrierFilter, setCarrierFilter] = useState<'all' | Carrier>('all');
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [downloadingReport, setDownloadingReport] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [editingLine, setEditingLine] = useState<NormalizedLine | null>(null);
  const [deletingLine, setDeletingLine] = useState<NormalizedLine | null>(null);

  // Custom Home Tabs / Groups
  const [groups, setGroups] = useState<LineGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupLineIds, setNewGroupLineIds] = useState<string[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);

  const loadGroups = async () => {
    try {
      const { groups: list } = await api.listGroups();
      setGroups(list);
      setActiveGroupId((prev) => (prev && !list.some((g) => g.id === prev) ? null : prev));
    } catch {
      // Groups are optional in klue-server proxy mode
    }
  };

  useEffect(() => {
    if (status?.engineMode === 'native' || !status) {
      void loadGroups();
    }
  }, [status?.engineMode, linesData?.rev]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setSavingGroup(true);
    setActionError(null);
    try {
      const { group: created } = await api.createGroup(newGroupName.trim(), newGroupLineIds);
      await loadGroups();
      setActiveGroupId(created.id);
      setNewGroupName('');
      setNewGroupLineIds([]);
      setGroupModalOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create tab');
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async (id: string) => {
    setActionError(null);
    try {
      await api.deleteGroup(id);
      if (activeGroupId === id) setActiveGroupId(null);
      await loadGroups();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete tab');
    }
  };

  const allLines = linesData?.lines ?? [];
  const activeLines = useMemo(() => allLines.filter((l) => !l.archived), [allLines]);
  const archivedCount = allLines.length - activeLines.length;
  const lowQuotaCount = useMemo(
    () => activeLines.filter((l) => l.isLowQuota).length,
    [activeLines],
  );
  const carriersConnected = useMemo(() => {
    const set = new Set<Carrier>();
    for (const l of activeLines) set.add(l.carrier);
    return Array.from(set);
  }, [activeLines]);

  const activeGroup = useMemo(
    () => (activeGroupId ? groups.find((g) => g.id === activeGroupId) ?? null : null),
    [groups, activeGroupId],
  );

  const visibleLines = useMemo(() => {
    const q = search.trim().toLowerCase();
    const allowedIds = activeGroup ? new Set(activeGroup.lineIds) : null;
    return allLines.filter((l) => {
      if (allowedIds && !allowedIds.has(l.id)) return false;
      if (!showArchived && l.archived) return false;
      if (carrierFilter !== 'all' && l.carrier !== carrierFilter) return false;
      if (!q) return true;
      return (
        l.displayName.toLowerCase().includes(q) ||
        l.number.toLowerCase().includes(q) ||
        l.prettyNumber.toLowerCase().includes(q) ||
        (l.packageName ?? '').toLowerCase().includes(q) ||
        (l.packageNameAr ?? '').toLowerCase().includes(q)
      );
    });
  }, [allLines, activeGroup, showArchived, carrierFilter, search]);

  const handleRefreshAll = async () => {
    setActionError(null);
    try {
      await api.refreshAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to start refresh');
    }
  };

  const handleRefreshLine = async (id: string) => {
    setActionError(null);
    try {
      await api.refreshLine(id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to refresh line');
    }
  };

  const handleDownloadReport = async () => {
    setDownloadingReport(true);
    setActionError(null);
    try {
      await api.downloadReport({ lang });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to download PDF report');
    } finally {
      setDownloadingReport(false);
    }
  };

  const serverConnected = Boolean(status?.connected);
  const serverConfigured = status ? status.configured : true;

  return (
    <div className="space-y-6">
      {/* Page Intro */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold tracking-tight">{t('dashboard.title')}</h2>
          <p className="mt-0.5 text-sm" style={{ color: 'var(--text-muted)' }}>
            {t('dashboard.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!serverConnected || downloadingReport}
            onClick={() => void handleDownloadReport()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-card)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            {downloadingReport ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileDown className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            )}
            {downloadingReport
              ? t('dashboard.downloadingReport')
              : t('dashboard.downloadReport')}
          </button>

          {canManage && (
            <>
              <button
                type="button"
                disabled={!serverConnected || Boolean(linesData?.refreshingAll)}
                onClick={() => void handleRefreshAll()}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <RefreshCw
                  className={`h-4 w-4 ${linesData?.refreshingAll ? 'animate-spin' : ''}`}
                  style={{ color: 'var(--brand-accent)' }}
                />
                {linesData?.refreshingAll
                  ? t('dashboard.refreshing')
                  : t('dashboard.refreshAll')}
              </button>

              <button
                type="button"
                disabled={!serverConnected}
                onClick={() => setAddOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold shadow-xs transition disabled:opacity-50 cursor-pointer"
                style={{
                  backgroundColor: 'var(--brand-primary)',
                  color: 'var(--brand-primary-fg)',
                }}
              >
                <Plus className="h-4 w-4" />
                {t('dashboard.addLine')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Connection Banner when Klue Server is unconfigured or offline */}
      {status && !status.connected && (
        <div
          className="flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between"
          style={{
            backgroundColor: status.configured
              ? 'var(--status-danger-bg)'
              : 'var(--status-warn-bg)',
            border: `1px solid ${
              status.configured ? 'var(--status-danger)' : 'var(--status-warn)'
            }`,
          }}
        >
          <div className="flex items-start gap-3">
            <WifiOff
              className="mt-0.5 h-5 w-5 shrink-0"
              style={{
                color: status.configured ? 'var(--status-danger)' : 'var(--status-warn)',
              }}
            />
            <div className="text-xs sm:text-sm font-medium">
              {status.configured
                ? t('dashboard.serverBannerOffline', {
                    error: status.error || t('kpi.serverOffline'),
                  })
                : t('dashboard.serverBannerUnconfigured')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="shrink-0 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-card)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            {t('dashboard.openSettings')}
          </button>
        </div>
      )}

      {actionError && (
        <div
          className="flex items-center justify-between gap-2 rounded-xl px-4 py-3 text-xs font-medium"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            color: 'var(--status-danger)',
          }}
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="underline cursor-pointer"
          >
            {t('modals.close')}
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {/* 1. Active Lines */}
        <div
          className="rounded-xl p-4"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.activeLines')}
            </span>
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--brand-primary-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Signal className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums">{activeLines.length}</div>
          <div className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('kpi.activeLinesSub', { archived: archivedCount })}
          </div>
        </div>

        {/* 2. Low-Quota Alerts */}
        <div
          className="rounded-xl p-4"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: `1px solid ${
              lowQuotaCount > 0 ? 'var(--status-danger)' : 'var(--border-default)'
            }`,
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.lowQuotaAlerts')}
            </span>
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor:
                  lowQuotaCount > 0 ? 'var(--status-danger-bg)' : 'var(--status-ok-bg)',
                color: lowQuotaCount > 0 ? 'var(--status-danger)' : 'var(--status-ok)',
              }}
            >
              <AlertTriangle className="h-4 w-4" />
            </div>
          </div>
          <div
            className="mt-2 text-3xl font-bold tabular-nums"
            style={{
              color: lowQuotaCount > 0 ? 'var(--status-danger)' : 'var(--text-primary)',
            }}
          >
            {lowQuotaCount}
          </div>
          <div className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            {lowQuotaCount > 0 ? t('kpi.lowQuotaAttention') : t('kpi.lowQuotaAllClear')}
          </div>
        </div>

        {/* 3. Carriers Connected */}
        <div
          className="rounded-xl p-4"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.carriersConnected')}
            </span>
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--brand-accent-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Radio className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums">
            {carriersConnected.length}
          </div>
          <div className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            {carriersConnected.length > 0
              ? carriersConnected.map((c) => t(`carriers.${c}`)).join(' · ')
              : t('kpi.carriersOf')}
          </div>
        </div>

        {/* 4. Klue Server Status */}
        <div
          className="rounded-xl p-4"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.serverStatus')}
            </span>
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor: serverConnected
                  ? 'var(--status-ok-bg)'
                  : serverConfigured
                    ? 'var(--status-danger-bg)'
                    : 'var(--status-warn-bg)',
                color: serverConnected
                  ? 'var(--status-ok)'
                  : serverConfigured
                    ? 'var(--status-danger)'
                    : 'var(--status-warn)',
              }}
            >
              <Server className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-bold">
              {serverConnected
                ? t('kpi.serverOnline')
                : serverConfigured
                  ? t('kpi.serverOffline')
                  : t('kpi.serverNotSet')}
            </span>
            {status?.version && (
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--text-secondary)',
                }}
              >
                {t('kpi.serverVersion', { version: status.version })}
              </span>
            )}
          </div>
          <div className="mt-1 truncate text-xs" style={{ color: 'var(--text-muted)' }}>
            {status?.lastRefresh
              ? t('kpi.lastSync', { time: formatRelativeTime(status.lastRefresh, t) })
              : status?.klueHost || 'klue-server'}
          </div>
        </div>
      </section>

      {/* Custom Home Tabs / Groups */}
      {(status?.engineMode !== 'klue-server' || groups.length > 0) && (
        <section className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveGroupId(null)}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
            style={{
              backgroundColor: activeGroupId === null ? 'var(--brand-accent)' : 'var(--bg-card)',
              color: activeGroupId === null ? 'var(--brand-accent-fg)' : 'var(--text-secondary)',
              border: `1px solid ${
                activeGroupId === null ? 'var(--brand-accent)' : 'var(--border-default)'
              }`,
            }}
          >
            <FolderKanban className="h-3.5 w-3.5" />
            <span>{t('groups.allLines')}</span>
            <span className="opacity-75">({activeLines.length})</span>
          </button>

          {groups.map((group) => {
            const active = activeGroupId === group.id;
            return (
              <div
                key={group.id}
                className="inline-flex items-center rounded-lg text-xs font-semibold transition"
                style={{
                  backgroundColor: active ? 'var(--brand-accent)' : 'var(--bg-card)',
                  color: active ? 'var(--brand-accent-fg)' : 'var(--text-secondary)',
                  border: `1px solid ${active ? 'var(--brand-accent)' : 'var(--border-default)'}`,
                }}
              >
                <button
                  type="button"
                  onClick={() => setActiveGroupId(group.id)}
                  className="px-3 py-1.5 cursor-pointer"
                >
                  {group.name} <span className="opacity-75">({group.lineIds.length})</span>
                </button>
                {canManage && (
                  <button
                    type="button"
                    title={t('groups.deleteTab')}
                    onClick={() => void handleDeleteGroup(group.id)}
                    className="pe-2 ps-0.5 py-1.5 opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}

          {canManage && status?.engineMode !== 'klue-server' && (
            <button
              type="button"
              onClick={() => {
                setNewGroupName('');
                setNewGroupLineIds([]);
                setGroupModalOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-secondary)',
                border: '1px dashed var(--border-strong)',
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('groups.newTab')}
            </button>
          )}
        </section>
      )}

      {/* Filter & Search Bar */}
      <section
        className="flex flex-col gap-3 rounded-xl p-3.5 md:flex-row md:items-center md:justify-between"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'we', 'vodafone', 'orange'] as const).map((c) => {
            const active = carrierFilter === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setCarrierFilter(c)}
                className="rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-raised)',
                  color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                }}
              >
                {c === 'all' ? t('dashboard.allCarriers') : t(`carriers.${c}`)}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 sm:w-64 sm:flex-initial">
            <Search
              className="pointer-events-none absolute top-1/2 start-3 h-4 w-4 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('dashboard.searchPlaceholder')}
              className="w-full rounded-lg py-1.5 ps-9 pe-3 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {archivedCount > 0 && (
            <label className="flex items-center gap-1.5 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--brand-accent)]"
              />
              <span style={{ color: 'var(--text-secondary)' }}>
                {t('dashboard.showArchived')}
              </span>
            </label>
          )}
        </div>
      </section>

      {/* Lines Grid or Empty/Loading State */}
      {loading && allLines.length === 0 ? (
        <div className="flex items-center justify-center py-20">
          <Loader2
            className="h-8 w-8 animate-spin"
            style={{ color: 'var(--brand-accent)' }}
          />
        </div>
      ) : visibleLines.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center rounded-2xl px-6 py-16 text-center"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px dashed var(--border-strong)',
          }}
        >
          <div
            className="flex h-12 w-12 items-center justify-center rounded-xl"
            style={{
              backgroundColor: 'var(--brand-accent-subtle)',
              color: 'var(--brand-accent)',
            }}
          >
            <Activity className="h-6 w-6" />
          </div>
          <h3 className="mt-4 text-base font-bold">
            {allLines.length === 0
              ? t('dashboard.noLinesTitle')
              : t('dashboard.noMatchingLines')}
          </h3>
          {allLines.length === 0 && (
            <p className="mt-1 max-w-md text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.noLinesBody')}
            </p>
          )}
          {allLines.length === 0 && canManage && serverConnected && (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              <Plus className="h-4 w-4" />
              {t('dashboard.addLine')}
            </button>
          )}
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visibleLines.map((line) => (
            <LineCard
              key={line.id}
              line={line}
              vatIncluded={Boolean(linesData?.settings.vatIncluded)}
              canManage={canManage}
              onRefresh={(id) => void handleRefreshLine(id)}
              onEdit={setEditingLine}
              onDelete={setDeletingLine}
              onOpenCharts={(id) => navigate(`/analytics?line=${encodeURIComponent(id)}`)}
            />
          ))}
        </section>
      )}

      {/* Modals */}
      <AddLineModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={() => void onReload()}
      />
      <EditLineModal
        line={editingLine}
        defaultRefresh={linesData?.settings.refresh ?? '1h'}
        onClose={() => setEditingLine(null)}
        onSaved={() => void onReload()}
      />
      <DeleteLineModal
        line={deletingLine}
        onClose={() => setDeletingLine(null)}
        onDeleted={() => void onReload()}
      />

      {/* Create Home Tab Modal */}
      {groupModalOpen && (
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
              <h2 className="text-base font-bold">{t('groups.createTab')}</h2>
              <button
                type="button"
                onClick={() => setGroupModalOpen(false)}
                className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateGroup(e)} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-semibold">{t('groups.tabName')}</label>
                <input
                  type="text"
                  required
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder={t('groups.tabName')}
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold">
                  {t('groups.pickLines')}
                </label>
                <div
                  className="max-h-48 space-y-1.5 overflow-y-auto rounded-lg p-2.5"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {allLines.length === 0 ? (
                    <p className="py-2 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('dashboard.noLinesTitle')}
                    </p>
                  ) : (
                    allLines.map((l) => {
                      const checked = newGroupLineIds.includes(l.id);
                      return (
                        <label
                          key={l.id}
                          className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setNewGroupLineIds((prev) =>
                                  e.target.checked
                                    ? [...prev, l.id]
                                    : prev.filter((id) => id !== l.id),
                                );
                              }}
                              className="h-4 w-4 rounded accent-[var(--brand-accent)]"
                            />
                            <span className="truncate font-medium">{l.displayName}</span>
                          </div>
                          <span className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--text-muted)' }}>
                            {l.prettyNumber}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setGroupModalOpen(false)}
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
                  disabled={savingGroup || !newGroupName.trim()}
                  className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-60 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {savingGroup && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('groups.createTab')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
