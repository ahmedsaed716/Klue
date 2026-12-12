import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Info,
  Layers,
  MessageSquare,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  Receipt,
  RefreshCw,
  Star,
  Trash2,
  TrendingDown,
  Wallet,
  Wifi,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { NormalizedBundle, NormalizedLine, TelecomLinesResponse } from '../../shared/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { api } from '../lib/api';
import { formatDate, formatEgp, formatNumber } from '../lib/format';
import { AddLineModal } from '../components/modals/AddLineModal';
import { EditLineModal } from '../components/modals/EditLineModal';
import { DeleteLineModal } from '../components/modals/DeleteLineModal';
import { LineAlertsModal } from '../components/modals/LineAlertsModal';
import { CarrierLogo } from '../components/CarrierLogo';

interface LineDetailPageProps {
  linesData: TelecomLinesResponse | null;
  onReload: () => Promise<void>;
}

type UsageViewTab = 'cycle' | 'cycles' | 'months';
type CycleGranularity = 'days' | 'hours';

function formatSpeedKbps(kbps: number | null | undefined): string {
  if (!kbps || kbps <= 0) return '—';
  if (kbps >= 1000) {
    const mbps = kbps / 1000;
    return `${Number.isInteger(mbps) ? mbps : mbps.toFixed(1)} Mbps`;
  }
  return `${Math.round(kbps)} Kbps`;
}

function formatRateAmount(
  value: number,
  unit: string,
  unitLabel: string,
  mbLabel: string,
): string {
  if (unit === 'gb' && value > 0 && value < 1) {
    return `${Math.round(value * 1024)} ${mbLabel}`;
  }
  return `${formatNumber(value)} ${unitLabel}`;
}

function formatCountdown(iso: string | null, t: (k: string, o?: Record<string, unknown>) => string): string | null {
  if (!iso) return null;
  const diffMs = Date.parse(iso) - Date.now();
  if (Number.isNaN(diffMs)) return null;
  if (diffMs <= 0) return t('lineDetail.today');
  const totalHours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days > 0) {
    return t('lineDetail.inDaysHours', { days, hours });
  }
  return t('lineDetail.inHours', { hours: Math.max(1, hours) });
}

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const diffMs = Date.parse(iso) - Date.now();
  if (Number.isNaN(diffMs)) return null;
  return Math.max(0, Math.ceil(diffMs / 86_400_000));
}

function buildSegmentedBar(bundle: NormalizedBundle): Array<{
  key: string;
  name: string;
  nameAr: string | null;
  remaining: number;
  total: number;
  pctWidth: number;
  expiresAt: string | null;
  isAddon: boolean;
}> {
  if (bundle.total <= 0) return [];
  if (bundle.parts.length > 0) {
    return bundle.parts.map((p, idx) => ({
      key: p.key,
      name: p.name,
      nameAr: p.nameAr,
      remaining: p.remaining,
      total: p.total,
      pctWidth: Math.max(0, Math.min(100, (p.remaining / bundle.total) * 100)),
      expiresAt: p.expiresAt,
      isAddon: idx > 0 || p.kind === 'addon',
    }));
  }
  return [
    {
      key: bundle.key,
      name: bundle.name,
      nameAr: bundle.nameAr,
      remaining: bundle.remaining,
      total: bundle.total,
      pctWidth: Math.max(0, Math.min(100, bundle.remainingPct)),
      expiresAt: bundle.expiresAt,
      isAddon: false,
    },
  ];
}

export function LineDetailPage({ linesData, onReload }: LineDetailPageProps) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { lang, clock } = useTheme();
  const { canManage } = useAuth();

  const [usageTab, setUsageTab] = useState<UsageViewTab>('cycle');
  const [granularity, setGranularity] = useState<CycleGranularity>('hours');
  const [selectedPeriodIdx, setSelectedPeriodIdx] = useState<number>(-1); // -1 = latest
  const [hoveredHeatCell, setHoveredHeatCell] = useState<{
    date: string;
    hour: number;
    used: number;
  } | null>(null);
  const [selectedBundleKey, setSelectedBundleKey] = useState<string>('');
  const [addOpen, setAddOpen] = useState(false);
  const [editingLine, setEditingLine] = useState<NormalizedLine | null>(null);
  const [alertsLine, setAlertsLine] = useState<NormalizedLine | null>(null);
  const [deletingLine, setDeletingLine] = useState<NormalizedLine | null>(null);
  const [togglingReminder, setTogglingReminder] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const allLines = linesData?.lines ?? [];
  const line = useMemo(() => allLines.find((l) => l.id === id) ?? null, [allLines, id]);
  // Show sibling lines for the current carrier in the top switcher strip (matching Klue)
  const switcherLines = useMemo(
    () =>
      allLines.filter(
        (l) => !l.archived && (!line || l.carrier === line.carrier),
      ),
    [allLines, line],
  );
  const vatIncluded = Boolean(linesData?.settings.vatIncluded);

  // Reset selected bundle & period index when switching lines or tab
  useEffect(() => {
    if (line) {
      setSelectedBundleKey(line.mainQuota?.key ?? line.bundles[0]?.key ?? '');
      setSelectedPeriodIdx(-1);
    }
  }, [line?.id]);

  useEffect(() => {
    setSelectedPeriodIdx(-1);
  }, [usageTab, selectedBundleKey]);

  const activeBundle = useMemo(() => {
    if (!line) return null;
    return (
      line.bundles.find((b) => b.key === selectedBundleKey) ??
      line.mainQuota ??
      line.bundles[0] ??
      null
    );
  }, [line, selectedBundleKey]);

  // Billing cycle computation (Day X of Y)
  const cycleStats = useMemo(() => {
    if (!line?.renewsAt) return null;
    const endMs = Date.parse(line.renewsAt);
    if (Number.isNaN(endMs)) return null;
    const startMs = line.subscribedAt
      ? Date.parse(line.subscribedAt)
      : endMs - 30 * 86_400_000;
    if (Number.isNaN(startMs) || endMs <= startMs) return null;
    const nowMs = Date.now();
    const totalDays = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
    const elapsedMs = Math.max(0, Math.min(endMs - startMs, nowMs - startMs));
    const elapsedDays = Math.max(1, Math.round(elapsedMs / 86_400_000));
    const pct = Math.max(0, Math.min(100, (elapsedMs / (endMs - startMs)) * 100));
    return {
      totalDays,
      elapsedDays: Math.min(totalDays, elapsedDays),
      pct,
      startIso: new Date(startMs).toISOString(),
    };
  }, [line?.subscribedAt, line?.renewsAt]);

  // Usage metrics (TODAY, PER DAY, PER HOUR, AT THIS RATE) + Dual-Stacked Graphs matching Klue
  const usageMetrics = useMemo(() => {
    if (!line || !activeBundle) return null;
    const hist = line.usageHistory[activeBundle.key];
    const dailyPoints = hist?.daily ?? [];
    const hourlyPoints = hist?.hourly ?? [];
    const cyclePoints = hist?.cycles ?? [];
    const monthlyPoints = hist?.monthly ?? [];
    const samples = hist?.samples ?? [];

    const todayKey = new Date().toISOString().slice(0, 10);
    const todayDaily = dailyPoints.find((d) => d.date === todayKey)?.used ?? null;
    let todayUsed: number | null = todayDaily;
    if (todayUsed === null) {
      const todaySamples = samples.filter((s) => s.at.slice(0, 10) === todayKey);
      if (todaySamples.length >= 2) {
        let sum = 0;
        for (let i = 1; i < todaySamples.length; i++) {
          const diff = todaySamples[i - 1].remaining - todaySamples[i].remaining;
          if (diff > 0) sum += diff;
        }
        todayUsed = Math.round(sum * 100) / 100;
      } else if (hourlyPoints.some((h) => h.date === todayKey && h.used > 0)) {
        todayUsed = Math.round(
          hourlyPoints
            .filter((h) => h.date === todayKey)
            .reduce((s, h) => s + h.used, 0) * 100,
        ) / 100;
      }
    }

    let perDay = hist?.avgPerDay ?? null;
    let overDays = dailyPoints.length > 0 ? dailyPoints.length : cycleStats?.elapsedDays ?? 0;
    if (perDay === null && activeBundle.used > 0 && cycleStats) {
      overDays = Math.max(1, cycleStats.elapsedDays);
      perDay = activeBundle.used / overDays;
    }
    const perHour = perDay !== null ? perDay / 24 : null;

    let runsOutAt = hist?.estimatedRunsOutAt ?? null;
    if (!runsOutAt && perDay && perDay > 0 && activeBundle.remaining > 0) {
      const daysLeft = activeBundle.remaining / perDay;
      runsOutAt = new Date(Date.now() + daysLeft * 86_400_000).toISOString();
    }
    const runsOutBeforeRenewal =
      Boolean(runsOutAt && line.renewsAt) &&
      Date.parse(runsOutAt!) < Date.parse(line.renewsAt!);

    // Format refresh samples for top "WHAT WAS LEFT" AreaChart (with dots at each refresh)
    const fmtSampleLabel = (iso: string) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
      if (granularity === 'days') {
        return d.toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
          day: 'numeric',
          month: 'short',
        });
      }
      return d.toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: clock === '12h',
      });
    };

    const cutoffMs =
      granularity === 'hours' ? Date.now() - 48 * 3_600_000 : Date.now() - 35 * 86_400_000;
    const filteredSamples = samples.filter((s) => Date.parse(s.at) >= cutoffMs);
    const activeSamples = (filteredSamples.length >= 2 ? filteredSamples : samples).map((s) => ({
      at: s.at,
      label: fmtSampleLabel(s.at),
      remaining: Math.round(s.remaining * 100) / 100,
    }));

    // Build bottom "USED PER HOUR" (trimmed to active range so bars look sharp like Klue) or "USED PER DAY"
    let usedHourlySeries: Array<{ label: string; value: number }> = [];
    if (hourlyPoints.length > 0) {
      const firstNonZero = hourlyPoints.findIndex((p) => p.used > 0);
      const lastNonZero = [...hourlyPoints].reverse().findIndex((p) => p.used > 0);
      if (firstNonZero !== -1 && lastNonZero !== -1) {
        const endIdx = hourlyPoints.length - lastNonZero;
        const startIdx = Math.max(0, firstNonZero - 1);
        const slice = hourlyPoints.slice(startIdx, Math.min(hourlyPoints.length, endIdx + 1));
        usedHourlySeries = slice.map((p) => ({
          label: p.label,
          value: Math.round(p.used * 100) / 100,
        }));
      }
    }
    // If no hourly bucket exists yet but we have >= 2 refresh samples, derive per-hour buckets from samples
    if (usedHourlySeries.length === 0 && activeSamples.length >= 2) {
      const bucketMap = new Map<string, number>();
      for (let i = 1; i < activeSamples.length; i++) {
        const prev = activeSamples[i - 1];
        const curr = activeSamples[i];
        const delta = Math.max(0, prev.remaining - curr.remaining);
        const d = new Date(curr.at);
        const hrLabel = `${String(d.getHours()).padStart(2, '0')}:00`;
        bucketMap.set(hrLabel, Math.round(((bucketMap.get(hrLabel) ?? 0) + delta) * 100) / 100);
      }
      usedHourlySeries = Array.from(bucketMap.entries()).map(([label, value]) => ({
        label,
        value,
      }));
    }

    const usedDailySeries = dailyPoints.map((p) => ({
      label: p.date.slice(5),
      value: Math.round(p.used * 100) / 100,
    }));

    // Build period list for Cycles or Months drill-down
    type PeriodDescriptor = {
      label: string;
      rangeText: string;
      startDate: string;
      endDate: string;
      used: number;
      isCurrent: boolean;
    };
    const fmtMonthShort = (ym: string) => {
      const d = new Date(`${ym}-01T12:00:00Z`);
      return Number.isNaN(d.getTime())
        ? ym
        : d.toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
            month: 'short',
            year: 'numeric',
          });
    };
    const fmtMonthLong = (ym: string) => {
      const d = new Date(`${ym}-01T12:00:00Z`);
      return Number.isNaN(d.getTime())
        ? ym
        : d.toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
            month: 'long',
            year: 'numeric',
          });
    };

    const periods: PeriodDescriptor[] =
      usageTab === 'cycles'
        ? (cyclePoints.length > 0
            ? cyclePoints
            : [
                {
                  label: 'Current',
                  startDate:
                    cycleStats?.startIso.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
                  endDate: line.renewsAt?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
                  used: 0,
                },
              ]
          ).map((c, idx, arr) => ({
            label:
              c.label === 'Current'
                ? formatDate(c.startDate, lang).replace(/^[^,]+,\s*/, '').slice(0, 6)
                : c.label,
            rangeText:
              c.startDate && c.endDate
                ? `${formatDate(c.startDate, lang).replace(/^[^,]+,\s*/, '')} – ${formatDate(c.endDate, lang).replace(/^[^,]+,\s*/, '')}`
                : c.label,
            startDate: c.startDate,
            endDate: c.endDate || '9999-99-99',
            used: Math.round(c.used * 1000) / 1000,
            isCurrent: idx === arr.length - 1,
          }))
        : (monthlyPoints.length > 0
            ? monthlyPoints
            : [{ month: new Date().toISOString().slice(0, 7), used: 0 }]
          ).map((m, idx, arr) => {
            const [yr, mo] = m.month.split('-').map(Number);
            const lastDay = yr && mo ? new Date(Date.UTC(yr, mo, 0)).getUTCDate() : 31;
            return {
              label: fmtMonthShort(m.month),
              rangeText: fmtMonthLong(m.month),
              startDate: `${m.month}-01`,
              endDate: `${m.month}-${String(lastDay).padStart(2, '0')}`,
              used: Math.round(m.used * 1000) / 1000,
              isCurrent: idx === arr.length - 1,
            };
          });

    const maxPeriodUsed = Math.max(0, ...periods.map((p) => p.used));
    const useMonthMbScale =
      usageTab === 'months' &&
      activeBundle.unit === 'gb' &&
      maxPeriodUsed > 0 &&
      maxPeriodUsed < 1;
    const overviewPeriods = periods.map((p) => ({
      ...p,
      displayUsed: useMonthMbScale
        ? Math.round(p.used * 1024)
        : Math.round(p.used * 100) / 100,
    }));

    const clampedIdx =
      periods.length === 0
        ? 0
        : selectedPeriodIdx < 0 || selectedPeriodIdx >= periods.length
          ? periods.length - 1
          : selectedPeriodIdx;
    const selectedPeriod = periods[clampedIdx] ?? null;

    // Filter daily & hourly data inside selected period for drill-down metrics & breakdown chart
    const periodDaily = selectedPeriod
      ? dailyPoints.filter(
          (d) => d.date >= selectedPeriod.startDate && d.date <= selectedPeriod.endDate,
        )
      : [];
    const periodHourly = selectedPeriod
      ? hourlyPoints.filter(
          (h) => h.date >= selectedPeriod.startDate && h.date <= selectedPeriod.endDate,
        )
      : [];

    const periodUsedTotal =
      periodDaily.length > 0
        ? Math.round(periodDaily.reduce((s, d) => s + d.used, 0) * 1000) / 1000
        : selectedPeriod?.used ?? 0;

    // Fill full calendar day range from period start up to today (if current) or period end
    const todayIso = new Date().toISOString().slice(0, 10);
    const spanEndIso = selectedPeriod
      ? selectedPeriod.isCurrent
        ? todayIso < selectedPeriod.endDate
          ? todayIso
          : selectedPeriod.endDate
        : selectedPeriod.endDate
      : todayIso;
    const calendarDays: Array<{ date: string; label: string; used: number }> = [];
    if (selectedPeriod) {
      const dailyMap = new Map(periodDaily.map((d) => [d.date, d.used]));
      const startTs = Date.parse(`${selectedPeriod.startDate}T00:00:00Z`);
      const endTs = Date.parse(`${spanEndIso}T00:00:00Z`);
      if (!Number.isNaN(startTs) && !Number.isNaN(endTs) && endTs >= startTs) {
        const spanDays = Math.min(35, Math.floor((endTs - startTs) / 86_400_000) + 1);
        for (let i = 0; i < spanDays; i++) {
          const d = new Date(startTs + i * 86_400_000);
          const iso = d.toISOString().slice(0, 10);
          const dayNum = d.getUTCDate();
          const label =
            i === 0
              ? d.toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
                  day: 'numeric',
                  month: 'short',
                })
              : String(dayNum);
          calendarDays.push({ date: iso, label, used: dailyMap.get(iso) ?? 0 });
        }
      }
    }

    const periodDaysCount =
      calendarDays.length > 0
        ? calendarDays.length
        : periodDaily.length > 0
          ? periodDaily.length
          : selectedPeriod?.isCurrent && cycleStats
            ? cycleStats.elapsedDays
            : 1;
    const periodPerDay = periodDaysCount > 0 ? periodUsedTotal / periodDaysCount : 0;

    let busiestDay: { date: string; used: number } | null = null;
    for (const d of periodDaily) {
      if (d.used > 0 && (!busiestDay || d.used > busiestDay.used)) {
        busiestDay = { date: d.date, used: d.used };
      }
    }

    // Aggregate hour-of-day (0..23) across the selected period for Busiest Hour & Hours breakdown
    const hourOfDayTotals = new Array<number>(24).fill(0);
    for (const h of periodHourly) {
      if (h.hour >= 0 && h.hour < 24) {
        hourOfDayTotals[h.hour] = Math.round((hourOfDayTotals[h.hour] + h.used) * 1000) / 1000;
      }
    }
    let busiestHourIdx = -1;
    let busiestHourVal = 0;
    hourOfDayTotals.forEach((v, hr) => {
      if (v > busiestHourVal) {
        busiestHourVal = v;
        busiestHourIdx = hr;
      }
    });
    const busiestHourRange =
      busiestHourIdx >= 0
        ? `${String(busiestHourIdx).padStart(2, '0')}:00–${String((busiestHourIdx + 1) % 24).padStart(2, '0')}:00`
        : null;

    const rawBreakdown =
      granularity === 'days'
        ? (calendarDays.length > 0
            ? calendarDays
            : periodDaily.map((d) => ({
                label: d.date.slice(8).replace(/^0/, ''),
                used: d.used,
              }))
          ).map((d) => ({ label: d.label, value: d.used }))
        : hourOfDayTotals.map((val, hr) => ({
            label: `${String(hr).padStart(2, '0')}:00`,
            value: val,
          }));
    const maxBreakdown = Math.max(0, ...rawBreakdown.map((b) => b.value));
    const useMbScale = activeBundle.unit === 'gb' && maxBreakdown > 0 && maxBreakdown < 1;
    const periodBreakdown = rawBreakdown.map((b) => ({
      label: b.label,
      value: useMbScale ? Math.round(b.value * 1024) : Math.round(b.value * 100) / 100,
    }));

    // Build 24-row x calendarDays heatmap lookup for Cycles/Months + Hours view
    const heatMapLookup = new Map<string, number>();
    let heatMax = 0;
    for (const h of periodHourly) {
      if (h.used > 0) {
        const k = `${h.date}:${h.hour}`;
        const v = Math.round(((heatMapLookup.get(k) ?? 0) + h.used) * 1000) / 1000;
        heatMapLookup.set(k, v);
        if (v > heatMax) heatMax = v;
      }
    }

    const hasThisCycleGraph =
      activeSamples.length >= 2 ||
      (granularity === 'hours' ? usedHourlySeries.length >= 1 : usedDailySeries.length >= 2);

    return {
      todayUsed,
      perDay,
      perHour,
      overDays,
      runsOutAt,
      runsOutBeforeRenewal,
      activeSamples,
      usedBars: granularity === 'hours' ? usedHourlySeries : usedDailySeries,
      periods: overviewPeriods,
      useMonthMbScale,
      selectedPeriodIdx: clampedIdx,
      selectedPeriod,
      periodUsedTotal,
      periodDaysCount,
      periodPerDay,
      busiestDay,
      busiestHourRange,
      calendarDays,
      heatMapLookup,
      heatMax,
      periodBreakdown,
      useMbScale,
      hasThisCycleGraph,
    };
  }, [line, activeBundle, cycleStats, usageTab, granularity, selectedPeriodIdx, lang, clock]);

  if (!line) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" />
          {t('lineDetail.backHome')}
        </button>
        <div
          className="rounded-2xl p-10 text-center"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <p className="text-sm font-semibold">{t('dashboard.noMatchingLines')}</p>
        </div>
      </div>
    );
  }

  const mainQuota = activeBundle;
  const segments = mainQuota ? buildSegmentedBar(mainQuota) : [];
  const mainAlertPref = mainQuota ? line.alerts.bundles[mainQuota.key] : undefined;
  const thresholdPct =
    mainQuota && mainQuota.total > 0 && mainAlertPref?.enabled
      ? mainAlertPref.mode === 'percent'
        ? Math.max(0, Math.min(100, mainAlertPref.value))
        : Math.max(0, Math.min(100, (mainAlertPref.value / mainQuota.total) * 100))
      : null;

  const pkgDisplay =
    lang === 'ar' && line.packageNameAr
      ? line.packageNameAr
      : line.packageName || (mainQuota ? (lang === 'ar' && mainQuota.nameAr ? mainQuota.nameAr : mainQuota.name) : null);
  const planDisplay = lang === 'ar' && line.planAr ? line.planAr : line.plan;
  const unitLabel = mainQuota ? t(`units.${mainQuota.unit}`, { defaultValue: mainQuota.unit }) : '';
  const rechargeAmt = vatIncluded ? line.rechargeNeededWithVatEgp : line.rechargeNeededEgp;

  const handleRefresh = async () => {
    setActionError(null);
    try {
      await api.refreshLine(line.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Refresh failed');
    }
  };

  const handleSetMainBundle = async (bundleKey: string) => {
    if (!canManage) return;
    setActionError(null);
    try {
      await api.updateLine(line.id, { mainBundle: bundleKey });
      setSelectedBundleKey(bundleKey);
      await onReload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to set main bundle');
    }
  };

  const otherBundles = line.bundles.filter((b) => b.key !== mainQuota?.key);
  const specialStateBundles = line.bundles.filter(
    (b) => b.state === 'borrowed' || b.state === 'frozen' || b.state === 'inactive',
  );
  const hasConsumption = Boolean(
    line.consumption &&
      (line.consumption.calls !== null ||
        line.consumption.callsOnnet !== null ||
        line.consumption.callsEgp !== null ||
        line.consumption.sms !== null),
  );

  const handleQuickToggleReminder = async () => {
    if (!canManage || togglingReminder) return;
    setTogglingReminder(true);
    try {
      await api.updateLine(line.id, {
        reminderOn: !line.alerts.renewal.enabled,
      });
      await onReload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update reminder');
    } finally {
      setTogglingReminder(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Line Switcher Strip (matching Klue desktop line tabs) */}
      <div
        className="flex items-center gap-1 overflow-x-auto pb-1"
        style={{ borderBottom: '1px solid var(--border-default)' }}
      >
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-t-lg px-3 py-2 text-xs font-semibold transition cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
        >
          <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" />
          {t('nav.dashboard')}
        </button>

        {switcherLines.map((item) => {
          const isCurrent = item.id === line.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(`/lines/${encodeURIComponent(item.id)}`)}
              className="flex shrink-0 items-center gap-2 rounded-t-lg px-3.5 py-2 text-start transition cursor-pointer"
              style={{
                backgroundColor: isCurrent ? 'var(--bg-card)' : 'transparent',
                borderBottom: isCurrent
                  ? '2px solid var(--brand-primary)'
                  : '2px solid transparent',
                color: isCurrent ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {item.lineType === 'mobile' ? (
                <Phone className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Wifi className="h-3.5 w-3.5 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="max-w-[140px] truncate text-xs font-bold leading-tight">
                  {item.displayName}
                </div>
                <div className="font-mono text-[10px] leading-tight opacity-75" dir="ltr">
                  {item.prettyNumber}
                </div>
              </div>
            </button>
          );
        })}

        {canManage && (
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold transition hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            {t('lineDetail.addNumber')}
          </button>
        )}
      </div>

      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <CarrierLogo carrier={line.carrier} size="lg" />
          <div>
            <div
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--brand-accent)' }}
            >
              {t(`lineTypes.${line.lineType}`)} · {t(`carriers.${line.carrier}`)}
            </div>
            <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight">{line.displayName}</h1>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('lineDetail.registeredTo', {
                name: line.ownerName || t('lineDetail.notProvidedByCarrier'),
              })}{' '}
              ·{' '}
              <span dir="ltr" className="font-mono">
                {line.prettyNumber}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canManage && (
            <>
              <button
                type="button"
                title={t('card.refresh')}
                disabled={line.refreshing}
                onClick={() => void handleRefresh()}
                className="flex h-9 w-9 items-center justify-center rounded-lg transition hover:opacity-80 cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <RefreshCw className={`h-4 w-4 ${line.refreshing ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                title={t('card.edit')}
                onClick={() => setEditingLine(line)}
                className="flex h-9 w-9 items-center justify-center rounded-lg transition hover:opacity-80 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                type="button"
                title={t('alertsEditor.title')}
                onClick={() => setAlertsLine(line)}
                className="flex h-9 w-9 items-center justify-center rounded-lg transition hover:opacity-80 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--brand-accent)',
                }}
              >
                <Bell className="h-4 w-4" />
              </button>
              <button
                type="button"
                title={t('card.delete')}
                onClick={() => setDeletingLine(line)}
                className="flex h-9 w-9 items-center justify-center rounded-lg transition hover:opacity-80 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--status-danger)',
                }}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Carrier Fetch Error Banner (matching Klue dashboard.rs notice) */}
      {line.lastError && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            border: '1px solid var(--status-danger)',
            color: 'var(--status-danger)',
          }}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-bold">{t('lineDetail.lastErrorTitle')}</div>
              <div className="mt-0.5 opacity-90">{line.lastError.message}</div>
            </div>
          </div>
          {canManage && (
            <div className="flex items-center gap-2">
              {(line.lastError.type === 'bad_credentials' ||
                line.lastError.type === 'no_password') && (
                <button
                  type="button"
                  onClick={() => setEditingLine(line)}
                  className="rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('lineDetail.updatePassword')}
                </button>
              )}
              <button
                type="button"
                disabled={line.refreshing}
                onClick={() => void handleRefresh()}
                className="rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {t('common.retry')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bundle State Notices (Borrowed / Frozen / Inactive — e.g. Vodafone Flex Borrowed) */}
      {specialStateBundles.map((sb) => {
        const bName = lang === 'ar' && sb.nameAr ? sb.nameAr : sb.name;
        return (
          <div
            key={`state-${sb.key}`}
            className="flex items-start gap-2.5 rounded-xl px-4 py-3 text-xs"
            style={{
              backgroundColor: 'var(--status-warn-bg)',
              border: '1px solid var(--status-warn)',
              color: 'var(--status-warn)',
            }}
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-bold">
                {sb.state === 'borrowed'
                  ? t('lineDetail.borrowedTitle', { bundle: bName })
                  : sb.state === 'frozen'
                    ? t('lineDetail.frozenTitle', { bundle: bName })
                    : t('lineDetail.inactiveTitle', { bundle: bName })}
              </div>
              <div className="mt-0.5 opacity-90">
                {sb.state === 'borrowed' && sb.settleBy
                  ? t('lineDetail.settleByDate', { date: formatDate(sb.settleBy, lang) })
                  : sb.state === 'frozen'
                    ? t('lineDetail.frozenBody')
                    : t('lineDetail.inactiveBody')}
              </div>
            </div>
          </div>
        );
      })}

      {actionError && (
        <div
          className="rounded-xl px-4 py-2.5 text-xs font-medium"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            color: 'var(--status-danger)',
          }}
        >
          {actionError}
        </div>
      )}

      {/* Multi-bundle selector pills when a line has more than 1 consolidated bundle */}
      {line.bundles.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {line.bundles.map((b) => {
            const active = activeBundle?.key === b.key;
            return (
              <button
                key={b.key}
                type="button"
                onClick={() => setSelectedBundleKey(b.key)}
                className="rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-card)',
                  color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                  border: `1px solid ${active ? 'var(--brand-primary)' : 'var(--border-default)'}`,
                }}
              >
                {lang === 'ar' && b.nameAr ? b.nameAr : b.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Hero Split Card: PACKAGE (left) + NEXT RENEWAL (right) */}
      <section
        className="grid grid-cols-1 overflow-hidden rounded-2xl lg:grid-cols-12"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        {/* PACKAGE PANEL */}
        <div
          className="flex flex-col justify-between p-6 lg:col-span-7"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <div
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('lineDetail.package')}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-base font-bold">{pkgDisplay || '—'}</h2>
                {line.speed ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('lineDetail.upToSpeed', { speed: formatSpeedKbps(line.speed.downKbps) })}
                  </p>
                ) : mainQuota &&
                  (lang === 'ar' && mainQuota.nameAr ? mainQuota.nameAr : mainQuota.name) !==
                    pkgDisplay ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {lang === 'ar' && mainQuota.nameAr ? mainQuota.nameAr : mainQuota.name}
                  </p>
                ) : null}
              </div>
            </div>

            {mainQuota ? (
              <>
                <div className="mt-5 flex items-baseline justify-between gap-4">
                  <div className="flex items-baseline gap-2">
                    <span
                      className="text-4xl font-extrabold tracking-tight tabular-nums sm:text-5xl"
                      style={{
                        color: mainQuota.isLowQuota
                          ? 'var(--status-danger)'
                          : 'var(--text-primary)',
                      }}
                    >
                      {formatNumber(mainQuota.remaining)}
                    </span>
                    <div className="flex flex-col leading-tight">
                      <span className="text-sm font-semibold">
                        {unitLabel} {t('card.remaining').toLowerCase()}
                      </span>
                      <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {t('lineDetail.ofTotal', {
                          total: formatNumber(mainQuota.total),
                          unit: unitLabel,
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="text-end">
                    <div className="text-2xl font-bold tabular-nums">
                      {mainQuota.remainingPct.toFixed(1)}%
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('card.remaining').toLowerCase()}
                    </div>
                  </div>
                </div>

                {/* Segmented Bar + Alert Threshold Tick */}
                <div className="relative mt-4">
                  <div
                    className="flex h-3 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--bg-raised)' }}
                  >
                    {segments.map((seg, i) => (
                      <div
                        key={seg.key}
                        className="h-full transition-all"
                        style={{
                          width: `${seg.pctWidth}%`,
                          backgroundColor: mainQuota.isLowQuota
                            ? 'var(--status-danger)'
                            : seg.isAddon
                              ? 'var(--brand-accent)'
                              : 'var(--brand-primary)',
                          opacity: i === 0 ? 1 : 0.82,
                          borderInlineEnd:
                            i < segments.length - 1 ? '1px solid var(--bg-card)' : undefined,
                        }}
                      />
                    ))}
                  </div>
                  {thresholdPct !== null && (
                    <div
                      className="pointer-events-none absolute -top-1 h-5 w-0.5 rounded-full"
                      style={{
                        insetInlineStart: `${thresholdPct}%`,
                        backgroundColor: 'var(--text-primary)',
                      }}
                    />
                  )}
                </div>

                <div
                  className="mt-2 flex items-center justify-between text-xs tabular-nums"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span>
                    {formatNumber(mainQuota.used)} {unitLabel} {t('card.used').toLowerCase()}
                  </span>
                  {mainAlertPref?.enabled && (
                    <span>
                      {t('lineDetail.alertAt', {
                        value:
                          mainAlertPref.mode === 'percent'
                            ? `${mainAlertPref.value}%`
                            : `${formatNumber(mainAlertPref.value)} ${unitLabel}`,
                      })}
                    </span>
                  )}
                </div>

                {/* Bundle parts breakdown legend (matching Klue dots) */}
                {segments.length > 0 && (
                  <div className="mt-4 space-y-1.5">
                    {segments.map((seg) => {
                      const dLeft = daysUntil(seg.expiresAt);
                      return (
                        <div
                          key={seg.key}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: seg.isAddon
                                  ? 'var(--brand-accent)'
                                  : 'var(--brand-primary)',
                              }}
                            />
                            <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                              {lang === 'ar' && seg.nameAr ? seg.nameAr : seg.name}
                              {dLeft !== null
                                ? ` · ${t('lineDetail.endsInDays', { count: dLeft })}`
                                : ''}
                            </span>
                          </div>
                          <span
                            className="shrink-0 font-mono tabular-nums"
                            dir="ltr"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {formatNumber(seg.remaining)} / {formatNumber(seg.total)} {unitLabel}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <p className="mt-6 text-sm" style={{ color: 'var(--text-muted)' }}>
                {t('card.noBundles')}
              </p>
            )}
          </div>

          {/* Inline quota alert row */}
          <div
            className="mt-6 flex items-center justify-between gap-2 pt-4 text-xs"
            style={{ borderTop: '1px solid var(--border-default)' }}
          >
            <div className="flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
              <Bell className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
              <span>
                {mainAlertPref?.enabled
                  ? t('lineDetail.notifyWhenRemain', {
                      value:
                        mainAlertPref.mode === 'percent'
                          ? `${mainAlertPref.value}%`
                          : `${formatNumber(mainAlertPref.value)} ${unitLabel}`,
                    })
                  : t('lineDetail.quotaAlertOff')}
              </span>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={() => setAlertsLine(line)}
                className="font-bold transition hover:underline cursor-pointer"
                style={{ color: 'var(--brand-accent)' }}
              >
                {t('lineDetail.change')}
              </button>
            )}
          </div>
        </div>

        {/* NEXT RENEWAL PANEL */}
        <div
          className="flex flex-col justify-between p-6 lg:col-span-5 lg:border-s"
          style={{ borderColor: 'var(--border-default)' }}
        >
          <div>
            <div
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('lineDetail.nextRenewal')}
            </div>

            {line.renewsAt ? (
              <>
                <div className="mt-2 flex items-center gap-2 text-2xl font-extrabold tracking-tight">
                  <Calendar className="h-5 w-5 shrink-0" style={{ color: 'var(--brand-accent)' }} />
                  <span>{formatDate(line.renewsAt, lang)}</span>
                </div>
                <div
                  className="mt-1 text-sm font-semibold"
                  style={{
                    color: line.isRenewalSoon ? 'var(--status-warn)' : 'var(--brand-accent)',
                  }}
                >
                  {formatCountdown(line.renewsAt, t)}
                </div>

                {cycleStats && (
                  <div className="mt-6 space-y-2">
                    <div
                      className="flex items-center justify-between text-xs"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>{t('lineDetail.billingCycle')}</span>
                      <span className="font-semibold tabular-nums">
                        {t('lineDetail.dayOfCycle', {
                          day: cycleStats.elapsedDays,
                          total: cycleStats.totalDays,
                        })}
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-raised)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${cycleStats.pct}%`,
                          backgroundColor: 'var(--text-primary)',
                        }}
                      />
                    </div>
                    <div
                      className="flex items-center justify-between text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <div>
                        <div>{t('lineDetail.subscribed')}</div>
                        <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          {formatDate(cycleStats.startIso, lang)}
                        </div>
                      </div>
                      <div className="text-end">
                        <div>{t('card.renews')}</div>
                        <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          {formatDate(line.renewsAt, lang)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
                —
              </p>
            )}
          </div>

          {/* Inline renewal reminder switch + Change */}
          <div
            className="mt-6 flex items-center justify-between gap-2 pt-4 text-xs"
            style={{ borderTop: '1px solid var(--border-default)' }}
          >
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={line.alerts.renewal.enabled}
                disabled={!canManage || togglingReminder}
                onClick={() => void handleQuickToggleReminder()}
                className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: line.alerts.renewal.enabled
                    ? 'var(--brand-primary)'
                    : 'var(--bg-raised)',
                  border: `1px solid ${
                    line.alerts.renewal.enabled ? 'var(--brand-primary)' : 'var(--border-strong)'
                  }`,
                }}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                    line.alerts.renewal.enabled
                      ? 'translate-x-4 rtl:-translate-x-4'
                      : 'translate-x-0.5 rtl:-translate-x-0.5'
                  }`}
                  style={{
                    backgroundColor: line.alerts.renewal.enabled
                      ? 'var(--brand-primary-fg)'
                      : 'var(--text-muted)',
                  }}
                />
              </button>
              <span style={{ color: 'var(--text-secondary)' }}>
                {t('lineDetail.remindBefore', {
                  value: line.alerts.renewal.value,
                  unit:
                    line.alerts.renewal.unit === 'hours'
                      ? t('alertsEditor.hours').toLowerCase()
                      : t('alertsEditor.days').toLowerCase(),
                })}
              </span>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={() => setAlertsLine(line)}
                className="font-bold transition hover:underline cursor-pointer"
                style={{ color: 'var(--brand-accent)' }}
              >
                {t('lineDetail.change')}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Middle Split Card: BALANCE (left) + LINE METADATA (right) */}
      <section
        className="grid grid-cols-1 overflow-hidden rounded-2xl lg:grid-cols-12"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        {/* BALANCE */}
        <div
          className="p-6 lg:col-span-5"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div
            className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            <Wallet className="h-3.5 w-3.5" />
            <span>{t('card.balance')}</span>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-3xl font-extrabold tabular-nums">
              {line.balanceEgp !== null ? formatEgp(line.balanceEgp) : '—'}
            </span>
            {line.balanceEgp !== null && (
              <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                {t('units.egp')}
              </span>
            )}
          </div>
          {line.owedEgp !== null && line.owedEgp > 0 && (
            <div
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold tabular-nums"
              style={{
                backgroundColor: 'var(--status-warn-bg)',
                color: 'var(--status-warn)',
              }}
            >
              <span>{t('lineDetail.owedAmount')}:</span>
              <span dir="ltr">
                {formatEgp(line.owedEgp)} {t('units.egp')}
              </span>
            </div>
          )}
          {rechargeAmt !== null && rechargeAmt > 0 && (
            <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {vatIncluded
                ? t('lineDetail.rechargeWithVat', { amount: formatEgp(rechargeAmt) })
                : t('lineDetail.rechargePlusVat', { amount: formatEgp(rechargeAmt) })}
            </p>
          )}
        </div>

        {/* LINE INFO */}
        <div
          className="p-6 lg:col-span-7 lg:border-s"
          style={{ borderColor: 'var(--border-default)' }}
        >
          <div
            className="text-[11px] font-bold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            {t('lineDetail.lineInfo')}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 text-xs">
            <div>
              <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.plan')}</div>
              <div className="mt-0.5 font-semibold">{planDisplay || pkgDisplay || '—'}</div>
            </div>
            <div>
              <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.type')}</div>
              <div className="mt-0.5 font-semibold capitalize">
                {line.paymentKind
                  ? t(`lineDetail.${line.paymentKind}`, { defaultValue: line.paymentKind })
                  : '—'}
              </div>
            </div>
            {line.status && (
              <div>
                <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.status')}</div>
                <div className="mt-0.5 font-semibold">{line.status}</div>
              </div>
            )}
            {line.since && (
              <div>
                <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.since')}</div>
                <div className="mt-0.5 font-semibold">{formatDate(line.since, lang)}</div>
              </div>
            )}
            {line.validUntil && (
              <div>
                <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.validUntil')}</div>
                <div className="mt-0.5 font-semibold">{formatDate(line.validUntil, lang)}</div>
              </div>
            )}
            {line.speed && (
              <div>
                <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.speed')}</div>
                <div className="mt-0.5 font-semibold" dir="ltr">
                  {`${formatSpeedKbps(line.speed.downKbps)} down${
                    line.speed.upKbps ? `, ${formatSpeedKbps(line.speed.upKbps)} up` : ''
                  }`}
                </div>
              </div>
            )}
            {line.speed?.throttledKbps && (
              <div>
                <div style={{ color: 'var(--text-muted)' }}>{t('lineDetail.afterQuota')}</div>
                <div className="mt-0.5 font-semibold" dir="ltr">
                  {formatSpeedKbps(line.speed.throttledKbps)}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Usage Card matching Klue: Header + 4-Col Metrics + Dual-Stacked Graph */}
      <section
        className="space-y-5 rounded-2xl p-6"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <TrendingDown className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            <span>
              {t('lineDetail.usage')}
              {mainQuota
                ? ` · ${lang === 'ar' && mainQuota.nameAr ? mainQuota.nameAr : mainQuota.name}`
                : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Group 1: This cycle | Cycles | Months */}
            <div
              className="inline-flex rounded-lg p-0.5"
              style={{
                backgroundColor: 'var(--bg-raised)',
                border: '1px solid var(--border-default)',
              }}
            >
              {(
                [
                  ['cycle', t('lineDetail.thisCycle')],
                  ['cycles', t('lineDetail.cycles')],
                  ['months', t('lineDetail.months')],
                ] as const
              ).map(([key, label]) => {
                const active = usageTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setUsageTab(key)}
                    className="rounded-md px-3 py-1 text-xs font-semibold transition cursor-pointer"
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

            {/* Group 2: Days | Hours (always visible across This cycle, Cycles, Months) */}
            <div
              className="inline-flex rounded-lg p-0.5"
              style={{
                backgroundColor: 'var(--bg-raised)',
                border: '1px solid var(--border-default)',
              }}
            >
              {(
                [
                  ['days', t('alertsEditor.days')],
                  ['hours', t('alertsEditor.hours')],
                ] as const
              ).map(([key, label]) => {
                const active = granularity === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setGranularity(key)}
                    className="rounded-md px-3 py-1 text-xs font-semibold transition cursor-pointer"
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

        {/* Rate Row ABOVE Graph (only on This cycle tab; Cycles/Months have their own 4-col drill-down row below) */}
        {usageTab === 'cycle' && usageMetrics && (
          <div
            className={`grid grid-cols-2 gap-4 ${
              usageMetrics.todayUsed !== null ? 'lg:grid-cols-4' : 'sm:grid-cols-3'
            }`}
          >
            {usageMetrics.todayUsed !== null && (
              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.todayLabel')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatRateAmount(
                    usageMetrics.todayUsed,
                    mainQuota?.unit ?? 'gb',
                    unitLabel,
                    t('units.mb'),
                  )}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('lineDetail.soFar')}
                </div>
              </div>
            )}

            <div>
              <div
                className="text-[11px] font-bold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                {t('lineDetail.perDay')}
              </div>
              <div className="mt-1 text-xl font-extrabold tabular-nums">
                {usageMetrics.perDay !== null
                  ? formatRateAmount(
                      usageMetrics.perDay,
                      mainQuota?.unit ?? 'gb',
                      unitLabel,
                      t('units.mb'),
                    )
                  : '—'}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {usageMetrics.overDays > 0
                  ? t('lineDetail.overDays', { count: usageMetrics.overDays })
                  : '—'}
              </div>
            </div>

            <div>
              <div
                className="text-[11px] font-bold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                {t('lineDetail.perHour')}
              </div>
              <div className="mt-1 text-xl font-extrabold tabular-nums">
                {usageMetrics.perHour !== null
                  ? formatRateAmount(
                      usageMetrics.perHour,
                      mainQuota?.unit ?? 'gb',
                      unitLabel,
                      t('units.mb'),
                    )
                  : '—'}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('lineDetail.cycleAverage')}
              </div>
            </div>

            <div>
              <div
                className="text-[11px] font-bold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                {t('lineDetail.atThisRate')}
              </div>
              <div
                className="mt-1 text-xl font-extrabold"
                style={{
                  color: usageMetrics.runsOutBeforeRenewal
                    ? 'var(--status-danger)'
                    : 'var(--status-ok)',
                }}
              >
                {usageMetrics.runsOutAt
                  ? t('lineDetail.runsOutDate', { date: formatDate(usageMetrics.runsOutAt, lang) })
                  : '—'}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {usageMetrics.runsOutAt ? formatCountdown(usageMetrics.runsOutAt, t) : '—'}
              </div>
            </div>
          </div>
        )}

        {/* Dual-Stacked Graph (This cycle) or Period Bar Chart (Cycles / Months) */}
        {usageTab === 'cycle' ? (
          usageMetrics && usageMetrics.hasThisCycleGraph ? (
            <div className="space-y-4">
              {/* Top Chart: WHAT WAS LEFT · UNIT (Area + dots at each refresh) */}
              {usageMetrics.activeSamples.length >= 2 && (
                <div className="space-y-1.5">
                  <div
                    className="text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t('lineDetail.whatWasLeft', { unit: unitLabel })}
                  </div>
                  <div className="h-44 w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={usageMetrics.activeSamples}>
                        <defs>
                          <linearGradient id="klueLeftGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--chart-primary)" stopOpacity={0.32} />
                            <stop offset="100%" stopColor="var(--chart-primary)" stopOpacity={0.02} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--chart-grid)"
                        />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          domain={['auto', 'auto']}
                          tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                          axisLine={false}
                          tickLine={false}
                          width={42}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'var(--bg-card)',
                            borderColor: 'var(--border-default)',
                            borderRadius: '10px',
                            color: 'var(--text-primary)',
                            fontSize: '12px',
                          }}
                          formatter={(v: number) => [
                            `${formatNumber(v, 2)} ${unitLabel}`,
                            t('card.remaining'),
                          ]}
                        />
                        <Area
                          type="monotone"
                          dataKey="remaining"
                          stroke="var(--chart-primary)"
                          strokeWidth={2}
                          fill="url(#klueLeftGrad)"
                          dot={{ r: 3.5, fill: 'var(--chart-primary)', strokeWidth: 0 }}
                          activeDot={{ r: 5 }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Bottom Chart: USED PER HOUR / USED PER DAY · UNIT */}
              {usageMetrics.usedBars.length >= 1 && (
                <div className="space-y-1.5">
                  <div
                    className="text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {granularity === 'hours'
                      ? t('lineDetail.usedPerHour', { unit: unitLabel })
                      : t('lineDetail.usedPerDay', { unit: unitLabel })}
                  </div>
                  <div className="h-32 w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={usageMetrics.usedBars} barSize={16}>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--chart-grid)"
                        />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                          axisLine={false}
                          tickLine={false}
                          width={42}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'var(--bg-card)',
                            borderColor: 'var(--border-default)',
                            borderRadius: '10px',
                            color: 'var(--text-primary)',
                            fontSize: '12px',
                          }}
                          formatter={(v: number) => [
                            `${formatNumber(v, 2)} ${unitLabel}`,
                            t('card.used'),
                          ]}
                        />
                        <Bar dataKey="value" fill="var(--chart-primary)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('lineDetail.graphCaption')}
              </p>
            </div>
          ) : (
            <div
              className="flex items-start gap-3 rounded-xl px-4 py-3.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-raised)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('lineDetail.notEnoughGraphTitle')}
                </div>
                <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {t('lineDetail.notEnoughGraphBody')}
                </p>
              </div>
            </div>
          )
        ) : usageMetrics && usageMetrics.selectedPeriod ? (
          /* ── CYCLES / MONTHS DRILL-DOWN VIEW (matching Klue Screenshot) ─── */
          <div className="space-y-5">
            {/* Top Overview Bar Chart: USED PER CYCLE / MONTH · UNIT + quota dotted line */}
            <div className="space-y-1.5">
              <div
                className="text-[10px] font-bold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                {usageTab === 'cycles'
                  ? t('lineDetail.usedPerCycle', { unit: unitLabel })
                  : t('lineDetail.usedPerMonth', {
                      unit: usageMetrics.useMonthMbScale ? t('units.mb') : unitLabel,
                    })}
              </div>
              <div className="h-40 w-full" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={usageMetrics.periods}
                    barSize={24}
                    onClick={(state) => {
                      if (typeof state?.activeTooltipIndex === 'number') {
                        setSelectedPeriodIdx(state.activeTooltipIndex);
                      }
                    }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--chart-grid)"
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                      axisLine={false}
                      tickLine={false}
                      width={42}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--bg-card)',
                        borderColor: 'var(--border-default)',
                        borderRadius: '10px',
                        color: 'var(--text-primary)',
                        fontSize: '12px',
                      }}
                      formatter={(v: number) => [
                        `${formatNumber(v)} ${usageMetrics.useMonthMbScale ? t('units.mb') : unitLabel}`,
                        t('card.used'),
                      ]}
                    />
                    {usageTab === 'cycles' && mainQuota && mainQuota.total > 0 && (
                      <ReferenceLine
                        y={mainQuota.total}
                        stroke="var(--text-muted)"
                        strokeDasharray="3 3"
                      />
                    )}
                    <Bar dataKey="displayUsed" fill="var(--chart-primary)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Period Navigator Row (< 8 Dec 2026 – 8 Jan 2027 > · So far) */}
            <div
              className="flex flex-wrap items-center gap-2 pt-3"
              style={{ borderTop: '1px solid var(--border-default)' }}
            >
              <button
                type="button"
                disabled={usageMetrics.selectedPeriodIdx <= 0}
                onClick={() => setSelectedPeriodIdx(Math.max(0, usageMetrics.selectedPeriodIdx - 1))}
                className="rounded-lg p-1 transition hover:opacity-80 disabled:opacity-30 cursor-pointer"
                style={{ color: 'var(--text-primary)' }}
              >
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
              </button>
              <span className="text-sm font-bold">{usageMetrics.selectedPeriod.rangeText}</span>
              <button
                type="button"
                disabled={usageMetrics.selectedPeriodIdx >= usageMetrics.periods.length - 1}
                onClick={() =>
                  setSelectedPeriodIdx(
                    Math.min(usageMetrics.periods.length - 1, usageMetrics.selectedPeriodIdx + 1),
                  )
                }
                className="rounded-lg p-1 transition hover:opacity-80 disabled:opacity-30 cursor-pointer"
                style={{ color: 'var(--text-primary)' }}
              >
                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              </button>
              {usageMetrics.selectedPeriod.isCurrent && (
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  · {t('lineDetail.soFar')}
                </span>
              )}
            </div>

            {/* 4-Column Selected Period Metrics: USED | PER DAY | BUSIEST DAY | BUSIEST HOUR */}
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('card.used')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatRateAmount(
                    usageMetrics.periodUsedTotal,
                    mainQuota?.unit ?? 'gb',
                    unitLabel,
                    t('units.mb'),
                  )}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {usageTab === 'months'
                    ? t('lineDetail.overDays', { count: usageMetrics.periodDaysCount })
                    : mainQuota && mainQuota.total > 0
                      ? `${Math.round((usageMetrics.periodUsedTotal / mainQuota.total) * 100)}% ${t(
                          'lineDetail.ofTotal',
                          { total: formatNumber(mainQuota.total), unit: unitLabel },
                        )}`
                      : '—'}
                </div>
              </div>

              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.perDay')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatRateAmount(
                    usageMetrics.periodPerDay,
                    mainQuota?.unit ?? 'gb',
                    unitLabel,
                    t('units.mb'),
                  )}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('lineDetail.overDays', { count: usageMetrics.periodDaysCount })}
                </div>
              </div>

              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.busiestDay')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {usageMetrics.busiestDay
                    ? formatRateAmount(
                        usageMetrics.busiestDay.used,
                        mainQuota?.unit ?? 'gb',
                        unitLabel,
                        t('units.mb'),
                      )
                    : '—'}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {usageMetrics.busiestDay ? formatDate(usageMetrics.busiestDay.date, lang) : '—'}
                </div>
              </div>

              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.busiestHour')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums" dir="ltr">
                  {usageMetrics.busiestHourRange || '—'}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {usageMetrics.busiestHourRange ? t('lineDetail.ofTheDayAllTold') : '—'}
                </div>
              </div>
            </div>

            {/* Bottom Breakdown: Daily BarChart (Days) OR 24xN Hourly Heatmap Grid (Hours) */}
            {granularity === 'hours' ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    className="text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t('lineDetail.usedPerHour', { unit: unitLabel })}
                  </div>
                  <div
                    className="flex items-center gap-1.5 text-[10px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {hoveredHeatCell ? (
                      <span
                        className="rounded px-2 py-0.5 font-semibold"
                        style={{
                          backgroundColor: 'var(--bg-raised)',
                          color: 'var(--text-primary)',
                        }}
                        dir="ltr"
                      >
                        {formatDate(hoveredHeatCell.date, lang)} ·{' '}
                        {String(hoveredHeatCell.hour).padStart(2, '0')}:00–
                        {String((hoveredHeatCell.hour + 1) % 24).padStart(2, '0')}:00 ·{' '}
                        {formatRateAmount(
                          hoveredHeatCell.used,
                          mainQuota?.unit ?? 'gb',
                          unitLabel,
                          t('units.mb'),
                        )}
                      </span>
                    ) : (
                      <>
                        <span>{t('lineDetail.less')}</span>
                        {[0, 0.25, 0.5, 0.75, 1].map((op, i) => (
                          <span
                            key={i}
                            className="inline-block h-2.5 w-2.5 rounded-[2px]"
                            style={{
                              backgroundColor: op === 0 ? 'var(--bg-raised)' : 'var(--chart-primary)',
                              opacity: op === 0 ? 1 : op,
                              border: op === 0 ? '1px solid var(--border-default)' : undefined,
                            }}
                          />
                        ))}
                        <span>{t('lineDetail.more')}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* 24-row x N-day Heatmap Grid */}
                {usageMetrics.calendarDays.length > 0 && (
                  <div className="overflow-x-auto" dir="ltr">
                    <div className="min-w-[460px]">
                      <div className="flex gap-2">
                        {/* Left Y-axis labels (00:00, 06:00, 12:00, 18:00) */}
                        <div
                          className="flex w-10 shrink-0 flex-col justify-between py-0.5 text-end font-mono text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span>00:00</span>
                          <span>06:00</span>
                          <span>12:00</span>
                          <span>18:00</span>
                        </div>

                        {/* 24 rows x N columns matrix */}
                        <div
                          className="flex-1 overflow-hidden rounded-lg"
                          style={{ border: '1px solid var(--border-default)' }}
                          onMouseLeave={() => setHoveredHeatCell(null)}
                        >
                          {Array.from({ length: 24 }, (_, hr) => (
                            <div
                              key={hr}
                              className="grid"
                              style={{
                                gridTemplateColumns: `repeat(${usageMetrics.calendarDays.length}, minmax(0, 1fr))`,
                              }}
                            >
                              {usageMetrics.calendarDays.map((day) => {
                                const val =
                                  usageMetrics.heatMapLookup.get(`${day.date}:${hr}`) ?? 0;
                                const ratio =
                                  val > 0 && usageMetrics.heatMax > 0
                                    ? Math.max(0.22, Math.min(1, val / usageMetrics.heatMax))
                                    : 0;
                                return (
                                  <div
                                    key={`${day.date}-${hr}`}
                                    onMouseEnter={() =>
                                      setHoveredHeatCell({ date: day.date, hour: hr, used: val })
                                    }
                                    className="h-[7px] transition-opacity"
                                    style={{
                                      backgroundColor:
                                        ratio > 0 ? 'var(--chart-primary)' : 'var(--bg-raised)',
                                      opacity: ratio > 0 ? ratio : 0.65,
                                      borderRight: '1px solid var(--bg-card)',
                                      borderBottom:
                                        hr % 6 === 5
                                          ? '1px solid var(--border-default)'
                                          : '1px solid var(--bg-card)',
                                    }}
                                  />
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Bottom Day Labels aligned under columns */}
                      <div
                        className="mt-1.5 grid ps-12 text-center font-mono text-[10px]"
                        style={{
                          gridTemplateColumns: `repeat(${usageMetrics.calendarDays.length}, minmax(0, 1fr))`,
                          color: 'var(--text-muted)',
                        }}
                      >
                        {usageMetrics.calendarDays.map((day, i) => (
                          <span key={day.date} className="truncate">
                            {usageMetrics.calendarDays.length > 20 &&
                            i > 0 &&
                            i < usageMetrics.calendarDays.length - 1 &&
                            i % 2 === 1
                              ? ''
                              : day.label}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              usageMetrics.periodBreakdown.some((b) => b.value > 0) && (
                <div className="space-y-1.5">
                  <div
                    className="text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t('lineDetail.usedPerDay', {
                      unit: usageMetrics.useMbScale ? t('units.mb') : unitLabel,
                    })}
                  </div>
                  <div className="h-36 w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={usageMetrics.periodBreakdown} barSize={16}>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--chart-grid)"
                        />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                          axisLine={false}
                          tickLine={false}
                          width={42}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'var(--bg-card)',
                            borderColor: 'var(--border-default)',
                            borderRadius: '10px',
                            color: 'var(--text-primary)',
                            fontSize: '12px',
                          }}
                          formatter={(v: number) => [
                            `${formatNumber(v)} ${usageMetrics.useMbScale ? t('units.mb') : unitLabel}`,
                            t('card.used'),
                          ]}
                        />
                        <Bar dataKey="value" fill="var(--chart-primary)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )
            )}

            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('lineDetail.cycleRetentionNote')}
            </p>
          </div>
        ) : (
          <div
            className="flex items-start gap-3 rounded-xl px-4 py-3.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
            <div>
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('lineDetail.notEnoughGraphTitle')}
              </div>
              <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('lineDetail.notEnoughGraphBody')}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Other Bundles Grid (Secondary / Social / Minutes / Add-ons) */}
      {otherBundles.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Layers className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            <span>{t('lineDetail.otherBundles')}</span>
          </div>
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
            {otherBundles.map((b) => {
              const bName = lang === 'ar' && b.nameAr ? b.nameAr : b.name;
              const bUnit = t(`units.${b.unit}`, { defaultValue: b.unit });
              const pct = Math.max(0, Math.min(100, b.remainingPct));
              const dLeft = daysUntil(b.expiresAt);
              return (
                <div
                  key={b.key}
                  className="flex flex-col justify-between rounded-2xl p-4"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    border: `1px solid ${
                      b.isLowQuota ? 'var(--status-danger)' : 'var(--border-default)'
                    }`,
                  }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold">{bName}</div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t(`bundleKinds.${b.kind}`, { defaultValue: b.kind })}
                          {dLeft !== null ? ` · ${t('lineDetail.endsInDays', { count: dLeft })}` : ''}
                        </div>
                      </div>
                      {b.state !== 'active' && (
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase"
                          style={{
                            backgroundColor: 'var(--status-warn-bg)',
                            color: 'var(--status-warn)',
                          }}
                        >
                          {b.state}
                        </span>
                      )}
                    </div>

                    <div className="mt-3 flex items-baseline justify-between gap-2">
                      <div className="text-lg font-extrabold tabular-nums">
                        {formatNumber(b.remaining)}{' '}
                        <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          / {formatNumber(b.total)} {bUnit}
                        </span>
                      </div>
                      <span
                        className="text-xs font-bold tabular-nums"
                        style={{ color: b.isLowQuota ? 'var(--status-danger)' : 'var(--text-muted)' }}
                      >
                        {Math.round(pct)}%
                      </span>
                    </div>

                    <div
                      className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-raised)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: b.isLowQuota
                            ? 'var(--status-danger)'
                            : 'var(--brand-primary)',
                        }}
                      />
                    </div>
                  </div>

                  {canManage && (
                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleSetMainBundle(b.key)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold transition hover:underline cursor-pointer"
                        style={{ color: 'var(--brand-accent)' }}
                      >
                        <Star className="h-3 w-3" />
                        {t('lineDetail.setAsMain')}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Calls & SMS Consumption Card (Vodafone) */}
      {hasConsumption && line.consumption && (
        <section
          className="rounded-2xl p-6"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex items-center gap-2 text-sm font-bold">
            <PhoneCall className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            <span>{t('lineDetail.callsAndSms')}</span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {line.consumption.calls !== null && (
              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.callsTotal')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatNumber(line.consumption.calls)} {t('units.minutes')}
                </div>
              </div>
            )}
            {line.consumption.callsOnnet !== null && (
              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.callsOnnet')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatNumber(line.consumption.callsOnnet)} {t('units.minutes')}
                </div>
              </div>
            )}
            {line.consumption.callsEgp !== null && (
              <div>
                <div
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('lineDetail.callsCost')}
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatEgp(line.consumption.callsEgp)} {t('units.egp')}
                </div>
              </div>
            )}
            {line.consumption.sms !== null && (
              <div>
                <div
                  className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <MessageSquare className="h-3 w-3" />
                  <span>{t('units.sms')}</span>
                </div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">
                  {formatNumber(line.consumption.sms, 0)}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Payments Table Card */}
      <section
        className="overflow-hidden rounded-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div
          className="flex items-center gap-2 px-6 py-4 text-sm font-bold"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <Receipt className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
          <span>{t('lineDetail.payments')}</span>
        </div>

        {line.payments.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('lineDetail.noPayments')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead>
                <tr
                  className="text-[11px] uppercase tracking-wider"
                  style={{
                    borderBottom: '1px solid var(--border-default)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <th className="px-6 py-3 text-start font-semibold">{t('lineDetail.payDate')}</th>
                  <th className="px-6 py-3 text-start font-semibold">{t('lineDetail.payMethod')}</th>
                  <th className="px-6 py-3 text-end font-semibold">{t('lineDetail.payAmount')}</th>
                  <th className="px-6 py-3 text-end font-semibold">{t('lineDetail.payBalanceAfter')}</th>
                </tr>
              </thead>
              <tbody>
                {line.payments.map((p, idx) => (
                  <tr
                    key={`${p.at}-${idx}`}
                    style={{ borderBottom: '1px solid var(--border-default)' }}
                  >
                    <td className="px-6 py-3 font-medium">{formatDate(p.at, lang)}</td>
                    <td className="px-6 py-3" style={{ color: 'var(--text-secondary)' }}>
                      {p.method || '—'}
                    </td>
                    <td className="px-6 py-3 text-end font-bold tabular-nums" dir="ltr">
                      {formatEgp(p.amountEgp)} {t('units.egp')}
                    </td>
                    <td
                      className="px-6 py-3 text-end tabular-nums"
                      dir="ltr"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {p.balanceAfter !== null ? `${formatEgp(p.balanceAfter)} ${t('units.egp')}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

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
        onDeleted={() => {
          void onReload();
          navigate('/');
        }}
      />
    </div>
  );
}
