import type { Carrier } from '../../shared/types';

const CARRIER_META: Record<Carrier, { src: string; bg: string; shape: string; label: string }> = {
  we: { src: '/logos/we.svg', bg: '#6D28D9', shape: 'rounded-full', label: 'WE' },
  vodafone: { src: '/logos/vf.svg', bg: '#E60000', shape: 'rounded-full', label: 'Vodafone' },
  orange: { src: '/logos/orange.svg', bg: '#FF7900', shape: 'rounded-lg', label: 'Orange' },
  etisalat: { src: '/logos/eand.svg', bg: '#16A34A', shape: 'rounded-lg', label: 'e&' },
};

export function CarrierLogo({
  carrier,
  size = 'md',
}: {
  carrier: Carrier;
  size?: 'sm' | 'md' | 'lg';
}) {
  const meta = CARRIER_META[carrier] ?? CARRIER_META.we;
  const dims =
    size === 'sm' ? 'h-6 w-6 p-1' : size === 'lg' ? 'h-11 w-11 p-2' : 'h-9 w-9 p-1.5';

  return (
    <div
      className={`flex shrink-0 items-center justify-center shadow-xs overflow-hidden ${dims} ${meta.shape}`}
      style={{ backgroundColor: meta.bg }}
      title={meta.label}
    >
      <img
        src={meta.src}
        alt={meta.label}
        className="h-full w-full object-contain brightness-0 invert"
        loading="lazy"
      />
    </div>
  );
}
