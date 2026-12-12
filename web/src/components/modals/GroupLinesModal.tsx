import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronUp,
  Phone,
  Router,
  Smartphone,
  Star,
  X,
} from 'lucide-react';
import type {
  Carrier,
  GroupPinnedBundle,
  LineGroup,
  NormalizedLine,
} from '../../../shared/types';
import { useTheme } from '../../context/ThemeContext';
import { formatNumber } from '../../lib/format';
import { CarrierLogo } from '../CarrierLogo';

interface GroupLinesModalProps {
  open: boolean;
  group: LineGroup | null;
  lines: NormalizedLine[];
  carrierOrder: Carrier[];
  onClose: () => void;
  onUpdate: (patch: { lineIds: string[]; extraBundles: GroupPinnedBundle[] }) => Promise<void>;
}

function PillSwitch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors cursor-pointer disabled:opacity-50"
      style={{
        backgroundColor: checked ? 'var(--brand-primary)' : 'var(--bg-raised)',
        border: `1px solid ${checked ? 'var(--brand-primary)' : 'var(--border-strong)'}`,
      }}
    >
      <span
        className="inline-block h-4 w-4 rounded-full shadow-xs transition-transform"
        style={{
          backgroundColor: checked ? 'var(--brand-primary-fg)' : 'var(--text-muted)',
          transform: checked ? 'translateX(1.25rem)' : 'translateX(0.125rem)',
        }}
      />
    </button>
  );
}

export function GroupLinesModal({
  open,
  group,
  lines,
  carrierOrder,
  onClose,
  onUpdate,
}: GroupLinesModalProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const [expandedLineIds, setExpandedLineIds] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  const groupedByCarrier = useMemo(() => {
    const active = lines.filter((l) => !l.archived);
    const map = new Map<Carrier, NormalizedLine[]>();
    for (const l of active) {
      const arr = map.get(l.carrier) ?? [];
      arr.push(l);
      map.set(l.carrier, arr);
    }
    const ordered: Array<{ carrier: Carrier; items: NormalizedLine[] }> = [];
    const seen = new Set<Carrier>();
    for (const c of carrierOrder) {
      const items = map.get(c);
      if (items && items.length > 0) {
        ordered.push({ carrier: c, items });
        seen.add(c);
      }
    }
    for (const [c, items] of map.entries()) {
      if (!seen.has(c) && items.length > 0) {
        ordered.push({ carrier: c, items });
      }
    }
    return ordered;
  }, [lines, carrierOrder]);

  if (!open || !group) return null;

  const currentLineIds = group.lineIds ?? [];
  const currentExtras = group.extraBundles ?? [];

  const hasExtra = (lineId: string, bundleKey: string) =>
    currentExtras.some((b) => b.lineId === lineId && b.bundleKey === bundleKey);

  const toggleMainLine = async (lineId: string, on: boolean) => {
    setBusy(true);
    try {
      const nextLineIds = on
        ? Array.from(new Set([...currentLineIds, lineId]))
        : currentLineIds.filter((id) => id !== lineId);
      await onUpdate({ lineIds: nextLineIds, extraBundles: currentExtras });
    } finally {
      setBusy(false);
    }
  };

  const toggleExtraBundle = async (lineId: string, bundleKey: string, on: boolean) => {
    setBusy(true);
    try {
      const nextExtras = on
        ? [...currentExtras.filter((b) => !(b.lineId === lineId && b.bundleKey === bundleKey)), { lineId, bundleKey }]
        : currentExtras.filter((b) => !(b.lineId === lineId && b.bundleKey === bundleKey));
      await onUpdate({ lineIds: currentLineIds, extraBundles: nextExtras });
    } finally {
      setBusy(false);
    }
  };

  const renderLineIcon = (lineType: NormalizedLine['lineType']) => {
    if (lineType === 'mobile') return <Smartphone className="h-3.5 w-3.5 shrink-0" />;
    if (lineType === 'voice') return <Phone className="h-3.5 w-3.5 shrink-0" />;
    return <Router className="h-3.5 w-3.5 shrink-0" />;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-lg flex-col rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between px-6 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <div
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--brand-accent)' }}
            >
              {group.name}
            </div>
            <h2 className="mt-0.5 text-lg font-extrabold tracking-tight">
              {t('groups.linesOnTabTitle')}
            </h2>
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

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t('groups.linesOnTabSubtitle')}
          </p>

          {groupedByCarrier.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.noLinesTitle')}
            </div>
          ) : (
            groupedByCarrier.map(({ carrier, items }) => (
              <div key={carrier} className="space-y-1">
                {/* Carrier Section Header */}
                <div
                  className="pb-1.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{
                    color: 'var(--text-muted)',
                    borderBottom: '1px solid var(--border-default)',
                  }}
                >
                  {t(`carriers.${carrier}`)}
                </div>

                {/* Lines under this carrier */}
                <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {items.map((line) => {
                    const checked = currentLineIds.includes(line.id);
                    const mainBundleLabel =
                      (lang === 'ar' && line.packageNameAr) ||
                      line.packageName ||
                      (line.mainQuota
                        ? (lang === 'ar' && line.mainQuota.nameAr) || line.mainQuota.name
                        : null);
                    const otherBundles = line.bundles.filter((b) => b.key !== line.mainQuota?.key);
                    const isExpanded = Boolean(expandedLineIds[line.id]);
                    const pinnedOtherCount = otherBundles.filter((b) =>
                      hasExtra(line.id, b.key),
                    ).length;

                    return (
                      <div
                        key={line.id}
                        className="py-3"
                        style={{ borderColor: 'var(--border-default)' }}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <CarrierLogo carrier={line.carrier} size="md" />
                            <div className="min-w-0">
                              <div className="truncate text-sm font-bold leading-snug">
                                {line.displayName}
                              </div>
                              <div
                                className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <span className="inline-flex items-center gap-1 font-mono" dir="ltr">
                                  {renderLineIcon(line.lineType)}
                                  <span>{line.prettyNumber}</span>
                                </span>
                                {mainBundleLabel && (
                                  <>
                                    <span>·</span>
                                    <span className="inline-flex items-center gap-1 truncate">
                                      <Star
                                        className="h-3 w-3 shrink-0 fill-current"
                                        style={{ color: 'var(--brand-accent)' }}
                                      />
                                      <span className="truncate">{mainBundleLabel}</span>
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div dir="ltr">
                            <PillSwitch
                              checked={checked}
                              disabled={busy}
                              onChange={(next) => void toggleMainLine(line.id, next)}
                              label={line.displayName}
                            />
                          </div>
                        </div>

                        {/* Expandable "Other bundles (N)" */}
                        {otherBundles.length > 0 && (
                          <div className="mt-2 ps-12">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLineIds((prev) => ({
                                  ...prev,
                                  [line.id]: !prev[line.id],
                                }))
                              }
                              className="inline-flex items-center gap-1 text-xs font-semibold transition hover:opacity-80 cursor-pointer"
                              style={{ color: 'var(--brand-accent)' }}
                            >
                              <span>
                                {t('groups.otherBundlesCount', { count: otherBundles.length })}
                                {pinnedOtherCount > 0 ? ` · ${pinnedOtherCount} ${t('groups.pinnedOnTab')}` : ''}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>

                            {isExpanded && (
                              <div
                                className="mt-2 space-y-2 rounded-xl p-3"
                                style={{
                                  backgroundColor: 'var(--bg-raised)',
                                  border: '1px solid var(--border-default)',
                                }}
                              >
                                {otherBundles.map((b) => {
                                  const bName = (lang === 'ar' && b.nameAr) || b.name;
                                  const unit = t(`units.${b.unit}`, { defaultValue: b.unit });
                                  const pinned = hasExtra(line.id, b.key);
                                  return (
                                    <div
                                      key={b.key}
                                      className="flex items-center justify-between gap-3"
                                    >
                                      <div className="min-w-0">
                                        <div className="truncate text-xs font-semibold">
                                          {bName}
                                        </div>
                                        <div
                                          className="text-[11px] tabular-nums"
                                          dir="ltr"
                                          style={{ color: 'var(--text-muted)' }}
                                        >
                                          {formatNumber(b.remaining)} / {formatNumber(b.total)}{' '}
                                          {unit}
                                        </div>
                                      </div>
                                      <div dir="ltr">
                                        <PillSwitch
                                          checked={pinned}
                                          disabled={busy}
                                          onChange={(next) =>
                                            void toggleExtraBundle(line.id, b.key, next)
                                          }
                                          label={bName}
                                        />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end px-6 py-3.5"
          style={{ borderTop: '1px solid var(--border-default)' }}
        >
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-5 py-2 text-xs font-bold shadow-xs transition hover:opacity-90 cursor-pointer"
            style={{
              backgroundColor: 'var(--brand-primary)',
              color: 'var(--brand-primary-fg)',
            }}
          >
            {t('groups.done')}
          </button>
        </div>
      </div>
    </div>
  );
}
