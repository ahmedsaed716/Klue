import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Bell,
  FileDown,
  Home,
  Loader2,
  Pencil,
  Phone,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Server,
  Signal,
  Trash2,
  Wifi,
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
import { formatNumber, formatRelativeTime } from '../lib/format';
import { AddLineModal } from '../components/modals/AddLineModal';
import { EditLineModal } from '../components/modals/EditLineModal';
import { DeleteLineModal } from '../components/modals/DeleteLineModal';
import { LineAlertsModal } from '../components/modals/LineAlertsModal';

interface DashboardPageProps {
  linesData: TelecomLinesResponse | null;
  status: TelecomStatusResponse | null;
  loading: boolean;
  onReload: () => Promise<void>;
}

const CARRIER_BADGE: Record<Carrier, { bg: string; label: string; shape: string }> = {
  we: { bg: '#6D28D9', label: 'we', shape: 'rounded-full' },
  vodafone: { bg: '#E60000', label: 'VF', shape: 'rounded-full' },
  orange: { bg: '#FF7900', label: 'orange', shape: 'rounded-lg' },
  etisalat: { bg: '#16A34A', label: 'e&', shape: 'rounded-lg' },
};

function daysUntilRenewal(iso: string | null): number | null {
  if (!iso) return null;
  const diff = Date.parse(iso) - Date.now();
  if (Number.isNaN(diff)) return null;
  return Math.max(0, Math.ceil(diff / 86_400_000));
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
  const [alertsLine, setAlertsLine] = useState<NormalizedLine | null>(null);
  const [deletingLine, setDeletingLine] = useState<NormalizedLine | null>(null);

  // Custom Home Groups (create + edit existing group lines/name + delete)
  const [groups, setGroups] = useState<LineGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [groupModalMode, setGroupModalMode] = useState<'create' | 'edit' | null>(null);
  const [groupFormName, setGroupFormName] = useState('');
  const [groupFormLineIds, setGroupFormLineIds] = useState<string[]>([]);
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

  const openCreateGroupModal = () => {
    setGroupFormName('');
    setGroupFormLineIds([]);
    setGroupModalMode('create');
  };

  const openEditGroupModal = (group: LineGroup) => {
    setGroupFormName(group.name);
    setGroupFormLineIds(group.lineIds);
    setGroupModalMode('edit');
  };

  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupFormName.trim()) return;
    setSavingGroup(true);
    setActionError(null);
    try {
      if (groupModalMode === 'edit' && activeGroup) {
        await api.updateGroup(activeGroup.id, {
          name: groupFormName.trim(),
          lineIds: groupFormLineIds,
        });
      } else {
        const { group: created } = await api.createGroup(groupFormName.trim(), groupFormLineIds);
        setActiveGroupId(created.id);
      }
      await loadGroups();
      setGroupModalMode(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save group');
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async (id: string) => {
    setActionError(null);
    try {
      await api.deleteGroup(id);
      if (activeGroupId === id) setActiveGroupId(null);
      setGroupModalMode(null);
      await loadGroups();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete group');
    }
  };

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
    <div className="space-y-5">
      {/* Top Klue Home Group Tab Strip (matching Screenshot 1) */}
      {(status?.engineMode !== 'klue-server' || groups.length > 0) && (
        <div
          className="flex items-center gap-1 overflow-x-auto pb-1"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <button
            type="button"
            onClick={() => setActiveGroupId(null)}
            className="flex shrink-0 items-center gap-2 rounded-t-lg px-3.5 py-2 text-start transition cursor-pointer"
            style={{
              backgroundColor: activeGroupId === null ? 'var(--bg-card)' : 'transparent',
              borderBottom:
                activeGroupId === null
                  ? '2px solid var(--brand-primary)'
                  : '2px solid transparent',
              color: activeGroupId === null ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            <Home className="h-3.5 w-3.5 shrink-0" />
            <div>
              <div className="text-xs font-bold leading-tight">{t('groups.allLines')}</div>
              <div className="text-[10px] leading-tight opacity-75">
                {activeLines.length > 0
                  ? t('groups.linesCount', { count: activeLines.length })
                  : t('groups.noLines')}
              </div>
            </div>
          </button>

          {groups.map((group) => {
            const active = activeGroupId === group.id;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => setActiveGroupId(group.id)}
                className="flex shrink-0 items-center gap-2 rounded-t-lg px-3.5 py-2 text-start transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--bg-card)' : 'transparent',
                  borderBottom: active
                    ? '2px solid var(--brand-primary)'
                    : '2px solid transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                <Home className="h-3.5 w-3.5 shrink-0" />
                <div>
                  <div className="text-xs font-bold leading-tight">{group.name}</div>
                  <div className="text-[10px] leading-tight opacity-75">
                    {group.lineIds.length > 0
                      ? t('groups.linesCount', { count: group.lineIds.length })
                      : t('groups.noLines')}
                  </div>
                </div>
              </button>
            );
          })}

          {canManage && status?.engineMode !== 'klue-server' && (
            <button
              type="button"
              onClick={openCreateGroupModal}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold transition hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('groups.newTab')}
            </button>
          )}
        </div>
      )}

      {/* Active Home / Group Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div
            className="text-[11px] font-bold uppercase tracking-wider"
            style={{ color: 'var(--brand-accent)' }}
          >
            {t('groups.homeLabel')}
          </div>
          <h2 className="mt-0.5 text-2xl font-extrabold tracking-tight">
            {activeGroup ? activeGroup.name : t('dashboard.title')}
          </h2>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('groups.linesCount', { count: visibleLines.length })}
            {status?.lastRefresh
              ? ` · ${t('kpi.lastSync', { time: formatRelativeTime(status.lastRefresh, t) })}`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeGroup && canManage && (
            <button
              type="button"
              title={t('groups.editGroup')}
              onClick={() => openEditGroupModal(activeGroup)}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-card)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
              {t('groups.editGroup')}
            </button>
          )}

          <button
            type="button"
            disabled={!serverConnected || downloadingReport}
            onClick={() => void handleDownloadReport()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-card)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            {downloadingReport ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileDown className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
            )}
            {downloadingReport ? t('dashboard.downloadingReport') : t('dashboard.downloadReport')}
          </button>

          {canManage && (
            <>
              <button
                type="button"
                disabled={!serverConnected || Boolean(linesData?.refreshingAll)}
                onClick={() => void handleRefreshAll()}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${linesData?.refreshingAll ? 'animate-spin' : ''}`}
                  style={{ color: 'var(--brand-accent)' }}
                />
                {linesData?.refreshingAll ? t('dashboard.refreshing') : t('dashboard.refreshAll')}
              </button>

              <button
                type="button"
                disabled={!serverConnected}
                onClick={() => setAddOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold shadow-xs transition disabled:opacity-50 cursor-pointer"
                style={{
                  backgroundColor: 'var(--brand-primary)',
                  color: 'var(--brand-primary-fg)',
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                {t('dashboard.addLine')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Connection Banner when unconfigured or offline */}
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

      {/* Compact KPI Summary Strip */}
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div
          className="flex items-center justify-between rounded-xl px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.activeLines')}
            </div>
            <div className="mt-0.5 text-2xl font-bold tabular-nums">{activeLines.length}</div>
          </div>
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

        <div
          className="flex items-center justify-between rounded-xl px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: `1px solid ${
              lowQuotaCount > 0 ? 'var(--status-danger)' : 'var(--border-default)'
            }`,
          }}
        >
          <div>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.lowQuotaAlerts')}
            </div>
            <div
              className="mt-0.5 text-2xl font-bold tabular-nums"
              style={{ color: lowQuotaCount > 0 ? 'var(--status-danger)' : 'var(--text-primary)' }}
            >
              {lowQuotaCount}
            </div>
          </div>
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
          className="flex items-center justify-between rounded-xl px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.carriersConnected')}
            </div>
            <div className="mt-0.5 text-2xl font-bold tabular-nums">
              {carriersConnected.length}
            </div>
          </div>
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

        <div
          className="flex items-center justify-between rounded-xl px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('kpi.serverStatus')}
            </div>
            <div className="mt-0.5 text-base font-bold">
              {serverConnected
                ? t('kpi.serverOnline')
                : serverConfigured
                  ? t('kpi.serverOffline')
                  : t('kpi.serverNotSet')}
            </div>
          </div>
          <div
            className="flex h-8 w-8 items-center justify-center rounded-lg"
            style={{
              backgroundColor: serverConnected ? 'var(--status-ok-bg)' : 'var(--status-danger-bg)',
              color: serverConnected ? 'var(--status-ok)' : 'var(--status-danger)',
            }}
          >
            <Server className="h-4 w-4" />
          </div>
        </div>
      </section>

      {/* Filter & Search Bar */}
      <section
        className="flex flex-col gap-3 rounded-xl p-3 md:flex-row md:items-center md:justify-between"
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
                className="rounded-lg px-3 py-1 text-xs font-semibold transition cursor-pointer"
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
              className="pointer-events-none absolute top-1/2 start-3 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('dashboard.searchPlaceholder')}
              className="w-full rounded-lg py-1.5 ps-8 pe-3 text-xs outline-none"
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

      {/* Klue Compact 4-Column Line Cards Grid (Screenshot 1) */}
      {loading && allLines.length === 0 ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin" style={{ color: 'var(--brand-accent)' }} />
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {visibleLines.map((line) => {
            const badge = CARRIER_BADGE[line.carrier];
            const quota = line.mainQuota;
            const unitLabel = quota ? t(`units.${quota.unit}`, { defaultValue: quota.unit }) : '';
            const renewDays = daysUntilRenewal(line.renewsAt);
            const pkgLabel =
              lang === 'ar' && line.packageNameAr
                ? line.packageNameAr
                : line.packageName ||
                  (quota ? (lang === 'ar' && quota.nameAr ? quota.nameAr : quota.name) : null);

            const segments =
              quota && quota.total > 0
                ? quota.parts.length > 0
                  ? quota.parts.map((p, idx) => ({
                      key: p.key,
                      pct: Math.max(0, Math.min(100, (p.remaining / quota.total) * 100)),
                      isAddon: idx > 0 || p.kind === 'addon',
                    }))
                  : [{ key: quota.key, pct: Math.max(0, Math.min(100, quota.remainingPct)), isAddon: false }]
                : [];

            return (
              <div
                key={line.id}
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/lines/${encodeURIComponent(line.id)}`)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(`/lines/${encodeURIComponent(line.id)}`);
                  }
                }}
                className="group relative flex flex-col justify-between rounded-2xl p-4 text-start transition hover:shadow-md cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: `1px solid ${
                    line.isLowQuota ? 'var(--status-danger)' : 'var(--border-default)'
                  }`,
                }}
              >
                {/* Top Row: Carrier icon + Name/Number + subtle hover actions */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center text-[11px] font-extrabold text-white shadow-xs ${badge.shape}`}
                      style={{ backgroundColor: badge.bg }}
                    >
                      {badge.label}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold leading-snug">
                        {line.displayName}
                      </div>
                      <div
                        className="flex items-center gap-1 font-mono text-[11px]"
                        dir="ltr"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {line.lineType === 'mobile' ? (
                          <Phone className="h-3 w-3 shrink-0" />
                        ) : (
                          <Wifi className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">{line.prettyNumber}</span>
                      </div>
                    </div>
                  </div>

                  {canManage && (
                    <div
                      className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        title={t('card.refresh')}
                        disabled={line.refreshing}
                        onClick={() => void handleRefreshLine(line.id)}
                        className="rounded-md p-1 transition hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${line.refreshing ? 'animate-spin' : ''}`}
                        />
                      </button>
                      <button
                        type="button"
                        title={t('alertsEditor.title')}
                        onClick={() => setAlertsLine(line)}
                        className="rounded-md p-1 transition hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Bell className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title={t('card.edit')}
                        onClick={() => setEditingLine(line)}
                        className="rounded-md p-1 transition hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Big Quota Figure + % */}
                <div className="mt-4">
                  {quota ? (
                    <>
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex items-baseline gap-1.5">
                          <span
                            className="text-2xl font-extrabold tracking-tight tabular-nums"
                            style={{
                              color: quota.isLowQuota
                                ? 'var(--status-danger)'
                                : 'var(--text-primary)',
                            }}
                          >
                            {formatNumber(quota.remaining)}
                          </span>
                          <span
                            className="text-xs font-medium"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {unitLabel} {t('lineDetail.left')}
                          </span>
                        </div>
                        <span
                          className="text-xs font-bold tabular-nums"
                          style={{
                            color: quota.isLowQuota
                              ? 'var(--status-danger)'
                              : 'var(--text-muted)',
                          }}
                        >
                          {Math.round(quota.remainingPct)}%
                        </span>
                      </div>

                      {/* Segmented Quota Bar */}
                      <div
                        className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-raised)' }}
                      >
                        {segments.map((seg, i) => (
                          <div
                            key={seg.key}
                            className="h-full transition-all"
                            style={{
                              width: `${seg.pct}%`,
                              backgroundColor: quota.isLowQuota
                                ? 'var(--status-danger)'
                                : seg.isAddon
                                  ? 'var(--brand-accent)'
                                  : 'var(--brand-primary)',
                              opacity: i === 0 ? 1 : 0.8,
                              borderInlineEnd:
                                i < segments.length - 1 ? '1px solid var(--bg-card)' : undefined,
                            }}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {line.lastError ? line.lastError.message : t('card.noBundles')}
                    </div>
                  )}
                </div>

                {/* Footer summary line: Package · Renews in X days */}
                <div
                  className="mt-3 truncate text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {[
                    pkgLabel,
                    renewDays !== null
                      ? t('lineDetail.renewsInDays', { count: renewDays })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </div>
              </div>
            );
          })}

          {/* "+ Add lines" Card at the end of the grid (Screenshot 1!) */}
          {canManage && serverConnected && (
            <button
              type="button"
              onClick={() => {
                if (activeGroup) openEditGroupModal(activeGroup);
                else setAddOpen(true);
              }}
              className="flex min-h-[152px] flex-col items-center justify-center rounded-2xl p-6 text-center transition hover:opacity-90 cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-card)',
                border: '1px dashed var(--border-strong)',
              }}
            >
              <div
                className="flex h-9 w-9 items-center justify-center rounded-full"
                style={{
                  backgroundColor: 'var(--brand-primary-subtle)',
                  color: 'var(--brand-accent)',
                }}
              >
                <Plus className="h-5 w-5" />
              </div>
              <div className="mt-2.5 text-sm font-bold">{t('groups.addLinesCardTitle')}</div>
              <div className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {activeGroup ? t('groups.pickLinesHere') : t('dashboard.noLinesBody')}
              </div>
            </button>
          )}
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
      <LineAlertsModal
        line={alertsLine}
        onClose={() => setAlertsLine(null)}
        onSaved={() => void onReload()}
      />
      <DeleteLineModal
        line={deletingLine}
        onClose={() => setDeletingLine(null)}
        onDeleted={() => void onReload()}
      />

      {/* Create / Edit Group Modal */}
      {groupModalMode && (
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
              <h2 className="text-base font-bold">
                {groupModalMode === 'edit' ? t('groups.editGroup') : t('groups.createTab')}
              </h2>
              <button
                type="button"
                onClick={() => setGroupModalMode(null)}
                className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveGroup(e)} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-semibold">{t('groups.tabName')}</label>
                <input
                  type="text"
                  required
                  value={groupFormName}
                  onChange={(e) => setGroupFormName(e.target.value)}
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
                  className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg p-2.5"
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
                      const checked = groupFormLineIds.includes(l.id);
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
                                setGroupFormLineIds((prev) =>
                                  e.target.checked
                                    ? [...prev, l.id]
                                    : prev.filter((id) => id !== l.id),
                                );
                              }}
                              className="h-4 w-4 rounded accent-[var(--brand-accent)]"
                            />
                            <span className="truncate font-medium">{l.displayName}</span>
                          </div>
                          <span
                            className="font-mono text-[11px]"
                            dir="ltr"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {l.prettyNumber}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                {groupModalMode === 'edit' && activeGroup ? (
                  <button
                    type="button"
                    onClick={() => void handleDeleteGroup(activeGroup.id)}
                    className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--status-danger-bg)',
                      color: 'var(--status-danger)',
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('groups.deleteTab')}
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setGroupModalMode(null)}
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
                    disabled={savingGroup || !groupFormName.trim()}
                    className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold disabled:opacity-60 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--brand-primary)',
                      color: 'var(--brand-primary-fg)',
                    }}
                  >
                    {savingGroup && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {groupModalMode === 'edit' ? t('modals.save') : t('groups.createTab')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
