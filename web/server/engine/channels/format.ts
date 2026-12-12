import type { NormalizedLine } from '../../../shared/types.js';

export type ChannelAlertKind = 'quota_low' | 'renewal_soon' | 'renewal_today';

export interface ChannelAlertPayload {
  kind: ChannelAlertKind;
  line: NormalizedLine;
  bundleName?: string;
  remaining?: number;
  total?: number;
  unit?: string;
  pct?: number;
  threshold?: number;
  renewsAt?: string | null;
}

export function quotaBar(pct: number): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round(clamped / 10);
  return '▰'.repeat(filled) + '▱'.repeat(10 - filled);
}

export function carrierLabel(carrier: string, lang: 'en' | 'ar'): string {
  if (carrier === 'we') return 'WE';
  if (carrier === 'vodafone') return lang === 'ar' ? 'فودافون' : 'Vodafone';
  if (carrier === 'orange') return lang === 'ar' ? 'أورنج' : 'Orange';
  return 'e&';
}

export function formatAlertMessage(
  alert: ChannelAlertPayload,
  lang: 'en' | 'ar',
  serverName: string,
): { title: string; headline: string; lines: string[]; critical: boolean } {
  const carrier = carrierLabel(alert.line.carrier, lang);
  const title = `${carrier} · ${alert.line.displayName}`;

  if (alert.kind === 'quota_low') {
    const pct = Math.round(alert.pct ?? alert.line.mainQuota?.remainingPct ?? 0);
    const rem = (alert.remaining ?? alert.line.mainQuota?.remaining ?? 0).toFixed(1);
    const tot = (alert.total ?? alert.line.mainQuota?.total ?? 0).toFixed(1);
    const unit = (alert.unit ?? alert.line.mainQuota?.unit ?? 'gb').toUpperCase();
    const headline =
      lang === 'ar'
        ? `⚠️ انخفاض الباقة: ${alert.bundleName ?? alert.line.mainQuota?.name ?? ''}`
        : `⚠️ Low Quota: ${alert.bundleName ?? alert.line.mainQuota?.name ?? ''}`;
    const lines = [
      `${quotaBar(pct)} ${pct}%`,
      lang === 'ar'
        ? `المتبقي: ${rem} من ${tot} ${unit}`
        : `Remaining: ${rem} of ${tot} ${unit}`,
      alert.line.balanceEgp !== null
        ? lang === 'ar'
          ? `الرصيد: ${alert.line.balanceEgp.toFixed(2)} ج.م`
          : `Balance: ${alert.line.balanceEgp.toFixed(2)} EGP`
        : '',
      lang === 'ar' ? `بواسطة ${serverName}` : `Sent by ${serverName}`,
    ].filter(Boolean);
    return { title, headline, lines, critical: pct <= 15 };
  }

  const renewDate = (alert.renewsAt ?? alert.line.renewsAt)?.slice(0, 10) ?? '—';
  const headline =
    alert.kind === 'renewal_today'
      ? lang === 'ar'
        ? '📅 موعد تجديد الباقة اليوم'
        : '📅 Package renews today'
      : lang === 'ar'
        ? `📅 موعد التجديد قريب (${renewDate})`
        : `📅 Renewal coming up (${renewDate})`;

  const lines = [
    alert.line.packageName ? `${alert.line.packageName}` : '',
    alert.line.balanceEgp !== null
      ? lang === 'ar'
        ? `الرصيد الحالي: ${alert.line.balanceEgp.toFixed(2)} ج.م`
        : `Current balance: ${alert.line.balanceEgp.toFixed(2)} EGP`
      : '',
    alert.line.rechargeNeededEgp && alert.line.rechargeNeededEgp > 0
      ? lang === 'ar'
        ? `المطلوب شحنه: ${alert.line.rechargeNeededEgp.toFixed(2)} ج.م`
        : `Recharge needed: ${alert.line.rechargeNeededEgp.toFixed(2)} EGP`
      : '',
    lang === 'ar' ? `بواسطة ${serverName}` : `Sent by ${serverName}`,
  ].filter(Boolean);

  return { title, headline, lines, critical: alert.kind === 'renewal_today' };
}

export function formatLineSummaryRow(line: NormalizedLine, lang: 'en' | 'ar'): string {
  const carrier = carrierLabel(line.carrier, lang);
  const m = line.mainQuota;
  const quota = m
    ? `${quotaBar(m.remainingPct)} ${m.remaining.toFixed(1)}/${m.total.toFixed(1)} ${m.unit.toUpperCase()} (${Math.round(m.remainingPct)}%)`
    : lang === 'ar'
      ? 'لا توجد بيانات'
      : 'No quota';
  const bal =
    line.balanceEgp !== null
      ? lang === 'ar'
        ? `${line.balanceEgp.toFixed(2)} ج.م`
        : `${line.balanceEgp.toFixed(2)} EGP`
      : '—';
  const renews = line.renewsAt ? line.renewsAt.slice(0, 10) : '—';
  const warn = line.isLowQuota ? ' ⚠️' : '';
  return `<b>${escapeHtml(carrier)} · ${escapeHtml(line.displayName)}</b>${warn}\n${quota}\n${
    lang === 'ar' ? 'الرصيد' : 'Balance'
  }: ${bal} · ${lang === 'ar' ? 'التجديد' : 'Renews'}: ${renews}`;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function pickLinesForFilter(
  lines: NormalizedLine[],
  filter: string[] | null,
): NormalizedLine[] {
  const active = lines.filter((l) => !l.archived);
  if (!filter) return active;
  const set = new Set(filter);
  return active.filter((l) => set.has(l.id));
}
