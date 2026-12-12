import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, Calendar, Flame, TrendingDown, TrendingUp } from 'lucide-react';
import type { TelecomLinesResponse } from '../../shared/types';
import { useTheme } from '../context/ThemeContext';
import { formatAmount, formatDateTime, formatShortDate } from '../lib/format';
import { CarrierBadge, LineTypeBadge } from '../components/CarrierBadge';

type ChartView = 'daily' | 'hourly' | 'monthly' | 'remaining';

interface AnalyticsPageProps {
  linesData: TelecomLinesResponse | null;
}

export function AnalyticsPage({ linesData }: AnalyticsPageProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const [searchParams, setSearchParams] = useSearchParams();

  const lines = useMemo(
    () => (linesData?.lines ?? []).filter((l) => !l.archived),
    [linesData],
  );

  const requestedId = searchParams.get('line');
  const [selectedLineId, setSelectedLineId] = useState<string>(requestedId || '');
  const [selectedBundleKey, setSelectedBundleKey] = useState<string>('');
  const [view, setView] = useState<ChartView>('daily');

  useEffect(() => {
    if (requestedId && lines.some((l) => l.id === requestedId)) {
      setSelectedLineId(requestedId);
    } else if (!selectedLineId && lines.length > 0) {
      setSelectedLineId(lines[0].id);
    }
  }, [requestedId, lines, selectedLineId]);

  const selectedLine = useMemo(
    () => lines.find((l) => l.id === selectedLineId) ?? lines[0] ?? null,
    [lines, selectedLineId],
  );

  const availableBundles = useMemo(() => {
    if (!selectedLine) return [];
    return selectedLine.bundles;
  }, [selectedLine]);

  useEffect(() => {
    if (!selectedLine) return;
    if (
      !selectedBundleKey ||
      !selectedLine.bundles.some((b) => b.key === selectedBundleKey)
    ) {
      setSelectedBundleKey(selectedLine.mainQuota?.key ?? selectedLine.bundles[0]?.key ?? '');
    }
  }, [selectedLine, selectedBundleKey]);

  const history = selectedLine ? selectedLine.usageHistory[selectedBundleKey] : undefined;
  const activeBundle = selectedLine?.bundles.find((b) => b.key === selectedBundleKey);
  const unitLabel = activeBundle ? t(`units.${activeBundle.unit}`) : '';

  const dailyData = useMemo(() => {
    if (!history) return [];
    return history.daily.map((d) => ({
      label: formatShortDate(`${d.date}T12:00:00Z`, lang),
      rawDate: d.date,
      used: d.used,
    }));
  }, [history, lang]);

  const hourlyData = useMemo(() => {
    if (!history) return [];
    return (history.hourly ?? []).map((h) => ({
      label: `${h.date.slice(5)} ${h.label}`,
      used: h.used,
    }));
  }, [history]);

  const monthlyData = useMemo(() => {
    if (!history) return [];
    return history.monthly.map((m) => ({
      label: m.month,
      used: m.used,
    }));
  }, [history]);

  const remainingData = useMemo(() => {
    if (!history) return [];
    return history.samples.map((s) => ({
      label: formatShortDate(s.at, lang),
      fullAt: formatDateTime(s.at, lang),
      remaining: s.remaining,
    }));
  }, [history, lang]);

  const statsSummary = useMemo(() => {
    const series =
      view === 'monthly' ? monthlyData : view === 'hourly' ? hourlyData : dailyData;
    const total = series.reduce((sum, item) => sum + item.used, 0);
    let peak = { label: '—', used: 0 };
    for (const d of dailyData) {
      if (d.used > peak.used) peak = { label: d.label, used: d.used };
    }
    return { total, peak };
  }, [view, dailyData, hourlyData, monthlyData]);

  const handleSelectLine = (id: string) => {
    setSelectedLineId(id);
    setSearchParams({ line: id });
  };

  if (lines.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center rounded-2xl px-6 py-20 text-center"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px dashed var(--border-strong)',
        }}
      >
        <BarChart3 className="h-10 w-10" style={{ color: 'var(--brand-accent)' }} />
        <h3 className="mt-3 text-base font-bold">{t('dashboard.noLinesTitle')}</h3>
        <p className="mt-1 max-w-md text-xs" style={{ color: 'var(--text-muted)' }}>
          {t('dashboard.noLinesBody')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-xl font-bold tracking-tight">{t('analytics.title')}</h2>
        <p className="mt-0.5 text-sm" style={{ color: 'var(--text-muted)' }}>
          {t('analytics.subtitle')}
        </p>
      </div>

      {/* Controls */}
      <section
        className="flex flex-col gap-3 rounded-xl p-4 lg:flex-row lg:items-center lg:justify-between"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label
              className="mb-1 block text-[11px] font-semibold"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('analytics.selectLine')}
            </label>
            <select
              value={selectedLine?.id ?? ''}
              onChange={(e) => handleSelectLine(e.target.value)}
              className="rounded-lg px-3 py-2 text-xs font-semibold outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {lines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.displayName} ({l.prettyNumber})
                </option>
              ))}
            </select>
          </div>

          {availableBundles.length > 0 && (
            <div>
              <label
                className="mb-1 block text-[11px] font-semibold"
                style={{ color: 'var(--text-muted)' }}
              >
                {t('analytics.selectBundle')}
              </label>
              <select
                value={selectedBundleKey}
                onChange={(e) => setSelectedBundleKey(e.target.value)}
                className="rounded-lg px-3 py-2 text-xs font-semibold outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {availableBundles.map((b) => (
                  <option key={b.key} value={b.key}>
                    {lang === 'ar' && b.nameAr ? b.nameAr : b.name} ({t(`units.${b.unit}`)})
                  </option>
                ))}
              </select>
            </div>
          )}

          {selectedLine && (
            <div className="flex items-center gap-1.5 pt-4">
              <CarrierBadge carrier={selectedLine.carrier} />
              <LineTypeBadge lineType={selectedLine.lineType} />
            </div>
          )}
        </div>

        {/* Chart View Tabs */}
        <div
          className="inline-flex rounded-lg p-1 self-start lg:self-end"
          style={{
            backgroundColor: 'var(--bg-raised)',
            border: '1px solid var(--border-default)',
          }}
        >
          {(
            [
              { id: 'daily', label: t('analytics.dailyView') },
              { id: 'hourly', label: t('analytics.hourlyView') },
              { id: 'monthly', label: t('analytics.monthlyView') },
              { id: 'remaining', label: t('analytics.remainingTrend') },
            ] as const
          ).map((tab) => {
            const active = view === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setView(tab.id)}
                className="rounded-md px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                  color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Summary KPI Row */}
      {activeBundle && (
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              <TrendingUp className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              {t('analytics.avgPerDay')}
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums">
              {history?.avgPerDay !== null && history?.avgPerDay !== undefined
                ? `${formatAmount(history.avgPerDay, activeBundle.unit)} ${unitLabel}`
                : '—'}
            </div>
          </div>

          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              <Calendar className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              {t('analytics.totalPeriod')}
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums">
              {formatAmount(statsSummary.total, activeBundle.unit)} {unitLabel}
            </div>
          </div>

          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              <Flame className="h-4 w-4" style={{ color: 'var(--status-warn)' }} />
              {t('analytics.peakDay')}
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums">
              {statsSummary.peak.used > 0
                ? `${formatAmount(statsSummary.peak.used, activeBundle.unit)} ${unitLabel}`
                : '—'}
            </div>
            {statsSummary.peak.used > 0 && (
              <div className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {statsSummary.peak.label}
              </div>
            )}
          </div>

          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              <TrendingDown className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              {t('analytics.estimatedRunOut')}
            </div>
            <div className="mt-2 text-xl font-bold">
              {history?.estimatedRunsOutAt
                ? formatShortDate(history.estimatedRunsOutAt, lang)
                : t('analytics.onTrack')}
            </div>
          </div>
        </section>
      )}

      {/* Recharts Panel */}
      <section
        className="rounded-2xl p-5"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-bold">
            {view === 'daily'
              ? t('analytics.dailyView')
              : view === 'hourly'
                ? t('analytics.hourlyView')
                : view === 'monthly'
                  ? t('analytics.monthlyView')
                  : t('analytics.remainingTrend')}
          </h3>
          {activeBundle && (
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              {lang === 'ar' && activeBundle.nameAr ? activeBundle.nameAr : activeBundle.name} ·{' '}
              {unitLabel}
            </span>
          )}
        </div>

        {(view === 'daily' && dailyData.length === 0) ||
        (view === 'hourly' && hourlyData.length === 0) ||
        (view === 'monthly' && monthlyData.length === 0) ||
        (view === 'remaining' && remainingData.length === 0) ? (
          <div
            className="flex h-72 items-center justify-center rounded-xl px-6 text-center text-xs"
            style={{
              backgroundColor: 'var(--bg-raised)',
              color: 'var(--text-muted)',
            }}
          >
            {t('analytics.noHistory')}
          </div>
        ) : (
          <div className="h-80 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              {view === 'remaining' ? (
                <AreaChart data={remainingData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="klueAreaFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--chart-secondary)" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="var(--chart-secondary)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                  <XAxis dataKey="label" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} />
                  <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border-strong)',
                      borderRadius: 10,
                      fontSize: 12,
                      color: 'var(--text-primary)',
                    }}
                    formatter={(val: number) => [
                      `${formatAmount(val, activeBundle?.unit ?? 'gb')} ${unitLabel}`,
                      t('analytics.remainingLabel'),
                    ]}
                  />
                  <Area
                    type="monotone"
                    dataKey="remaining"
                    stroke="var(--chart-secondary)"
                    strokeWidth={2.2}
                    fill="url(#klueAreaFill)"
                  />
                </AreaChart>
              ) : (
                <BarChart
                  data={
                    view === 'daily'
                      ? dailyData
                      : view === 'hourly'
                        ? hourlyData
                        : monthlyData
                  }
                  margin={{ top: 10, right: 16, left: 0, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                  <XAxis dataKey="label" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} />
                  <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border-strong)',
                      borderRadius: 10,
                      fontSize: 12,
                      color: 'var(--text-primary)',
                    }}
                    formatter={(val: number) => [
                      `${formatAmount(val, activeBundle?.unit ?? 'gb')} ${unitLabel}`,
                      t('analytics.usedLabel'),
                    ]}
                  />
                  <Bar
                    dataKey="used"
                    fill="var(--chart-primary)"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={42}
                  />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
