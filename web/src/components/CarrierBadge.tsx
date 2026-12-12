import { Globe, Phone, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Carrier, LineType } from '../../shared/types';

const CARRIER_META: Record<
  Carrier,
  { bg: string; text: string; dot: string; short: string }
> = {
  we: { bg: 'rgba(92, 45, 145, 0.14)', text: '#8B5CF6', dot: '#6D28D9', short: 'WE' },
  vodafone: { bg: 'rgba(230, 0, 0, 0.14)', text: '#EF4444', dot: '#E60000', short: 'VF' },
  orange: { bg: 'rgba(255, 121, 0, 0.16)', text: '#F97316', dot: '#FF7900', short: 'OR' },
  etisalat: { bg: 'rgba(224, 8, 0, 0.14)', text: '#F43F5E', dot: '#E00800', short: 'e&' },
};

export function CarrierBadge({
  carrier,
  size = 'sm',
}: {
  carrier: Carrier;
  size?: 'sm' | 'md';
}) {
  const { t } = useTranslation();
  const meta = CARRIER_META[carrier] ?? CARRIER_META.we;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-semibold ${
        size === 'md' ? 'px-3 py-1 text-xs' : 'px-2.5 py-0.5 text-[11px]'
      }`}
      style={{ backgroundColor: meta.bg, color: meta.text }}
    >
      <span
        className="h-2 w-2 rounded-full shrink-0"
        style={{ backgroundColor: meta.dot }}
      />
      {t(`carriers.${carrier}`)}
    </span>
  );
}

export function LineTypeBadge({ lineType }: { lineType: LineType }) {
  const { t } = useTranslation();
  const Icon =
    lineType === 'landline' ? Globe : lineType === 'voice' ? Phone : Smartphone;

  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
      style={{
        backgroundColor: 'var(--bg-raised)',
        color: 'var(--text-secondary)',
        border: '1px solid var(--border-default)',
      }}
    >
      <Icon className="h-3 w-3 shrink-0" />
      {t(`lineTypes.${lineType}`)}
    </span>
  );
}
