import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Gauge,
  Pencil,
  PhoneCall,
  RefreshCw,
  Trash2,
  Wallet,
} from 'lucide-react';
import type { NormalizedLine } from '../../shared/types';
import { useTheme } from '../context/ThemeContext';
import {
  daysUntil,
  formatAmount,
  formatCurrency,
  formatRelativeTime,
  formatShortDate,
} from '../lib/format';
import { CarrierBadge, LineTypeBadge } from './CarrierBadge';

interface LineCardProps {
  line: NormalizedLine;
  vatIncluded: boolean;
  canManage: boolean;
  onRefresh: (id: string) => void;
  onEdit: (line: NormalizedLine) => void;
  onDelete: (line: NormalizedLine) => void;
  onOpenCharts: (lineId: string) => void;
}

export function LineCard({
  line,
  vatIncluded,
  canManage,
  onRefresh,
  onEdit,
  onDelete,
  onOpenCharts,
}: LineCardProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const [expanded, setExpanded] = useState(false);

  const main = line.mainQuota;
  const packageLabel =
    lang === 'ar' && line.packageNameAr ? line.packageNameAr : line.packageName || line.plan;
  const mainName = main ? (lang === 'ar' && main.nameAr ? main.nameAr : main.name) : null;
  const renewDays = daysUntil(line.renewsAt);
  const recharge = vatIncluded ? line.rechargeNeededWithVatEgp : line.rechargeNeededEgp;

  const mainHistory = main ? line.usageHistory[main.key] : undefined;
  const hasDetails =
    line.bundles.length > 1 ||
    (main && main.parts.length > 1) ||
    line.payments.length > 0 ||
    Boolean(line.consumption);

  // Quota bar fill color based on remaining state
  const barColor = !main
    ? 'var(--border-strong)'
    : main.isLowQuota || main.remainingPct <= 15
      ? 'var(--status-danger)'
      : main.remainingPct <= 35
        ? 'var(--status-warn)'
        : 'var(--brand-accent)';

  // Compute consolidated add-on share for dual-tone progress bar
  let baseSegmentPct = main?.remainingPct ?? 0;
  let addonSegmentPct = 0;
  if (main && main.parts.length > 1 && main.total > 0) {
    const basePart = main.parts[0];
    const addonRemaining = main.parts
      .slice(1)
      .reduce((acc, p) => acc + Math.max(0, p.remaining), 0);
    baseSegmentPct = Math.min(100, (Math.max(0, basePart.remaining) / main.total) * 100);
    addonSegmentPct = Math.min(
      100 - baseSegmentPct,
      (addonRemaining / main.total) * 100,
    );
  }

  return (
    <article
      className={`flex flex-col rounded-xl transition-shadow hover:shadow-md ${
        line.archived ? 'opacity-75' : ''
      }`}
      style={{
        backgroundColor: 'var(--bg-card)',
        border: `1px solid ${
          line.isLowQuota ? 'var(--status-danger)' : 'var(--border-default)'
        }`,
      }}
    >
      {/* Top Header Row */}
      <div className="p-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <CarrierBadge carrier={line.carrier} />
            <LineTypeBadge lineType={line.lineType} />
            {line.speed && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--brand-accent-subtle)',
                  color: 'var(--brand-accent)',
                }}
              >
                <Gauge className="h-3 w-3" />
                {t('card.speedDown', { mbps: Math.round(line.speed.downKbps / 1024) })}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {line.archived && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--text-muted)',
                }}
              >
                <Archive className="h-3 w-3" />
                {t('card.archivedBadge')}
              </span>
            )}
            {line.isLowQuota && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  color: 'var(--status-danger)',
                }}
              >
                <AlertTriangle className="h-3 w-3" />
                {t('card.lowQuotaBadge')}
              </span>
            )}
            {!line.isLowQuota && line.isRenewalSoon && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--status-warn-bg)',
                  color: 'var(--status-warn)',
                }}
              >
                {t('card.renewalSoonBadge')}
              </span>
            )}
          </div>
        </div>

        {/* Name, Number & Package */}
        <div className="mt-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="truncate text-base font-bold tracking-tight">
              {line.displayName}
            </h3>
            <span
              className="shrink-0 font-mono text-xs"
              dir="ltr"
              style={{ color: 'var(--text-muted)' }}
            >
              {line.prettyNumber}
            </span>
          </div>
          {packageLabel && (
            <p className="mt-0.5 truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
              {packageLabel}
            </p>
          )}
        </div>

        {/* Last Refresh Error Notice */}
        {line.lastError && (
          <div
            className="mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger)',
            }}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-snug">{line.lastError.message}</span>
          </div>
        )}

        {/* Main Quota Section */}
        <div className="mt-4">
          {main ? (
            <>
              <div className="flex items-end justify-between gap-2">
                <div className="min-w-0">
                  <div
                    className="truncate text-[11px] font-medium uppercase tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {mainName}
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-1.5">
                    <span className="text-2xl font-bold tabular-nums tracking-tight">
                      {formatAmount(main.remaining, main.unit)}
                    </span>
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      {t(`units.${main.unit}`)}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('card.of')} {formatAmount(main.total, main.unit)}{' '}
                      {t(`units.${main.unit}`)}
                    </span>
                  </div>
                </div>
                <span
                  className="text-sm font-bold tabular-nums"
                  style={{ color: barColor }}
                >
                  {Math.round(main.remainingPct)}%
                </span>
              </div>

              {/* Quota Progress Bar */}
              <div
                className="relative mt-2 h-2.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-raised)' }}
              >
                <div className="flex h-full w-full">
                  <div
                    className="h-full transition-all duration-300"
                    style={{
                      width: `${baseSegmentPct}%`,
                      backgroundColor: barColor,
                    }}
                  />
                  {addonSegmentPct > 0 && (
                    <div
                      className="h-full opacity-70 transition-all duration-300"
                      style={{
                        width: `${addonSegmentPct}%`,
                        backgroundColor: 'var(--brand-primary)',
                      }}
                    />
                  )}
                </div>
              </div>

              {/* Rate / Run-out / Consolidated Hint */}
              <div
                className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                <span>
                  {mainHistory?.avgPerDay
                    ? t('card.avgDaily', {
                        value: formatAmount(mainHistory.avgPerDay, main.unit),
                        unit: t(`units.${main.unit}`),
                      })
                    : main.parts.length > 1
                      ? t('card.includesParts', { count: main.parts.length })
                      : `${t('card.used')}: ${formatAmount(main.used, main.unit)} ${t(`units.${main.unit}`)}`}
                </span>
                {mainHistory?.estimatedRunsOutAt && (
                  <span style={{ color: 'var(--status-warn)' }}>
                    {t('card.runsOut', {
                      date: formatShortDate(mainHistory.estimatedRunsOutAt, lang),
                    })}
                  </span>
                )}
              </div>
            </>
          ) : (
            <div
              className="rounded-lg px-3 py-4 text-center text-xs"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-muted)',
              }}
            >
              {t('card.noQuota')}
            </div>
          )}
        </div>

        {/* Key Metrics Row: EGP Balance + Renewal Date */}
        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <div
            className="rounded-lg px-3 py-2"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div
              className="flex items-center gap-1.5 text-[11px] font-medium"
              style={{ color: 'var(--text-muted)' }}
            >
              <Wallet className="h-3.5 w-3.5" />
              {t('card.balance')}
            </div>
            <div className="mt-0.5 text-sm font-bold tabular-nums">
              {formatCurrency(line.balanceEgp, lang)}
            </div>
            {recharge !== null && recharge > 0 && (
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--status-warn)' }}>
                {t('card.rechargeNeeded')}: {formatCurrency(recharge, lang)}
              </div>
            )}
            {line.owedEgp !== null && line.owedEgp > 0 && (
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--status-danger)' }}>
                {t('card.owed')}: {formatCurrency(line.owedEgp, lang)}
              </div>
            )}
          </div>

          <div
            className="rounded-lg px-3 py-2"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div
              className="flex items-center gap-1.5 text-[11px] font-medium"
              style={{ color: 'var(--text-muted)' }}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              {t('card.renews')}
            </div>
            <div className="mt-0.5 text-sm font-bold">
              {formatShortDate(line.renewsAt, lang)}
            </div>
            <div
              className="mt-0.5 text-[11px]"
              style={{
                color:
                  renewDays !== null && renewDays <= 2
                    ? 'var(--status-warn)'
                    : 'var(--text-muted)',
              }}
            >
              {renewDays === null
                ? '—'
                : renewDays < 0
                  ? t('card.expired')
                  : renewDays === 0
                    ? t('card.renewsToday')
                    : t('card.renewsInDays', { count: renewDays })}
            </div>
          </div>
        </div>
      </div>

      {/* Expandable Bundles, Add-ons, Payments & Consumption */}
      {hasDetails && (
        <div style={{ borderTop: '1px solid var(--border-default)' }}>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-2 text-xs font-semibold transition cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span>
              {t('card.bundlesAndAddons', {
                count: Math.max(line.rawBundles.length, line.bundles.length),
              })}
            </span>
            {expanded ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>

          {expanded && (
            <div
              className="space-y-3 px-4 pb-4 pt-1 text-xs"
              style={{ backgroundColor: 'var(--bg-raised)' }}
            >
              {/* All Raw Bundles & Add-ons */}
              <div className="space-y-2">
                {line.rawBundles.map((b) => {
                  const bName = lang === 'ar' && b.nameAr ? b.nameAr : b.name;
                  return (
                    <div
                      key={b.key}
                      className="rounded-lg p-2.5"
                      style={{
                        backgroundColor: 'var(--bg-card)',
                        border: '1px solid var(--border-default)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold">{bName}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {b.state !== 'active' && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor:
                                  b.state === 'frozen'
                                    ? 'var(--status-danger-bg)'
                                    : 'var(--status-warn-bg)',
                                color:
                                  b.state === 'frozen'
                                    ? 'var(--status-danger)'
                                    : 'var(--status-warn)',
                              }}
                            >
                              {t(`bundleStates.${b.state}`)}
                            </span>
                          )}
                          <span className="font-mono font-semibold tabular-nums">
                            {formatAmount(b.remaining, b.unit)} / {formatAmount(b.total, b.unit)}{' '}
                            {t(`units.${b.unit}`)}
                          </span>
                        </div>
                      </div>
                      <div
                        className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-raised)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${b.remainingPct}%`,
                            backgroundColor: b.isLowQuota
                              ? 'var(--status-danger)'
                              : 'var(--brand-accent)',
                          }}
                        />
                      </div>
                      {b.expiresAt && (
                        <div
                          className="mt-1 text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {t('card.renews')}: {formatShortDate(b.expiresAt, lang)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Vodafone Calls & SMS Consumption */}
              {line.consumption && (
                <div
                  className="rounded-lg p-2.5"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <div
                    className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <PhoneCall className="h-3.5 w-3.5" />
                    {t('card.consumption')}
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {line.consumption.calls !== null && (
                      <span
                        className="rounded px-2 py-0.5"
                        style={{ backgroundColor: 'var(--bg-raised)' }}
                      >
                        {t('card.callsMinutes', { count: Math.round(line.consumption.calls) })}
                      </span>
                    )}
                    {line.consumption.callsOnnet !== null && (
                      <span
                        className="rounded px-2 py-0.5"
                        style={{ backgroundColor: 'var(--bg-raised)' }}
                      >
                        {t('card.onnetMinutes', {
                          count: Math.round(line.consumption.callsOnnet),
                        })}
                      </span>
                    )}
                    {line.consumption.sms !== null && (
                      <span
                        className="rounded px-2 py-0.5"
                        style={{ backgroundColor: 'var(--bg-raised)' }}
                      >
                        {t('card.smsCount', { count: Math.round(line.consumption.sms) })}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Recent Payments */}
              {line.payments.length > 0 && (
                <div
                  className="rounded-lg p-2.5"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <div
                    className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    {t('card.paymentsHistory')}
                  </div>
                  <div className="space-y-1">
                    {line.payments.slice(0, 3).map((p, idx) => (
                      <div
                        key={`${p.at}-${idx}`}
                        className="flex items-center justify-between text-[11px]"
                      >
                        <span style={{ color: 'var(--text-muted)' }}>
                          {formatShortDate(p.at, lang)}
                          {p.method ? ` · ${p.method}` : ''}
                        </span>
                        <span className="font-semibold tabular-nums">
                          {formatCurrency(p.amountEgp, lang)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Card Footer */}
      <div
        className="mt-auto flex items-center justify-between gap-2 px-4 py-2.5 text-[11px]"
        style={{
          borderTop: '1px solid var(--border-default)',
          color: 'var(--text-muted)',
        }}
      >
        <span className="truncate">
          {line.fetchedAt
            ? t('card.lastUpdated', { time: formatRelativeTime(line.fetchedAt, t) })
            : t('card.neverUpdated')}
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onOpenCharts(line.id)}
            className="rounded-md p-1.5 transition hover:opacity-80 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-raised)',
              color: 'var(--text-primary)',
            }}
            title={t('card.charts')}
          >
            <BarChart3 className="h-3.5 w-3.5" />
          </button>

          {canManage && (
            <>
              <button
                type="button"
                disabled={line.refreshing}
                onClick={() => onRefresh(line.id)}
                className="rounded-md p-1.5 transition hover:opacity-80 disabled:opacity-50 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--brand-accent)',
                }}
                title={t('card.refresh')}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${line.refreshing ? 'animate-spin' : ''}`}
                />
              </button>
              <button
                type="button"
                onClick={() => onEdit(line)}
                className="rounded-md p-1.5 transition hover:opacity-80 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--text-primary)',
                }}
                title={t('card.edit')}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onDelete(line)}
                className="rounded-md p-1.5 transition hover:opacity-80 cursor-pointer"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  color: 'var(--status-danger)',
                }}
                title={t('card.delete')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
