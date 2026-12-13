import type { GatewayFailoverOverride, NormalizedLine } from '../../shared/types.js';

export type QuotaDecision = { state: 'healthy' | 'low' | 'unknown'; remainingGb: number | null; reason: string };

export interface GatewayQuotaOptions {
  thresholdGb?: number;
  maxStaleMs?: number;
  /** When true, allows any carrier data line (WE, Orange, Vodafone) instead of WE landline only. */
  allowAllDataCarriers?: boolean;
  override?: GatewayFailoverOverride;
}

/** Read-only quota evaluation. It does not alter Sophos or start a listener. */
export function evaluateGatewayQuota(
  line: NormalizedLine | undefined,
  now = Date.now(),
  options: GatewayQuotaOptions = {},
): QuotaDecision {
  const thresholdGb =
    typeof options.thresholdGb === 'number' && Number.isFinite(options.thresholdGb) && options.thresholdGb >= 0
      ? options.thresholdGb
      : 1;
  const maxStaleMs =
    typeof options.maxStaleMs === 'number' && Number.isFinite(options.maxStaleMs) && options.maxStaleMs > 0
      ? options.maxStaleMs
      : 2 * 60 * 60 * 1000;

  if (options.override === 'force_healthy') {
    const rem = extractRemainingGb(line);
    return { state: 'healthy', remainingGb: rem, reason: 'Manual override: forced healthy' };
  }
  if (options.override === 'force_low') {
    const rem = extractRemainingGb(line);
    return { state: 'low', remainingGb: rem, reason: 'Manual override: forced failover' };
  }

  const unknown = (reason: string): QuotaDecision => ({ state: 'unknown', remainingGb: null, reason });
  if (!line || line.archived) return unknown('No matching WE internet line');
  if (!options.allowAllDataCarriers) {
    if (line.carrier !== 'we' || line.lineType !== 'landline') {
      return unknown('No matching WE internet line');
    }
  } else if (line.lineType === 'voice') {
    return unknown('Voice-only line has no internet quota');
  }
  if (line.lastError) return unknown('Carrier refresh failed');
  const timestamp = line.fetchedAt ? Date.parse(line.fetchedAt) : NaN;
  if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > maxStaleMs) return unknown('Quota data is stale');
  const bundle = line.mainQuota;
  if (!bundle || bundle.kind !== 'data' || (bundle.unit !== 'gb' && bundle.unit !== 'mb') || !Number.isFinite(bundle.remaining) || bundle.remaining < 0) return unknown('Internet quota is unavailable');
  if (bundle.expiresAt && (!Number.isFinite(Date.parse(bundle.expiresAt)) || Date.parse(bundle.expiresAt) <= now)) return unknown('Internet quota has expired');
  const remainingGb = bundle.unit === 'mb' ? bundle.remaining / 1024 : bundle.remaining;
  const label = Number.isInteger(thresholdGb) ? `${thresholdGb} GB` : `${thresholdGb.toFixed(1)} GB`;
  return {
    state: remainingGb <= thresholdGb ? 'low' : 'healthy',
    remainingGb,
    reason: remainingGb <= thresholdGb ? `At or below ${label}` : `Above ${label}`,
  };
}

function extractRemainingGb(line: NormalizedLine | undefined): number | null {
  const b = line?.mainQuota;
  if (!b || !Number.isFinite(b.remaining)) return null;
  if (b.unit === 'gb') return b.remaining;
  if (b.unit === 'mb') return b.remaining / 1024;
  return null;
}
