import nodemailer from 'nodemailer';
import type { EmailConfig, EmailDestinationConfig, NormalizedLine } from '../../../shared/types.js';
import {
  type ChannelAlertPayload,
  carrierLabel,
  escapeHtml,
  formatAlertMessage,
} from './format.js';

function createTransporter(email: EmailConfig, password: string | null) {
  const secure = email.security === 'tls';
  const requireTLS = email.security === 'starttls';
  return nodemailer.createTransport({
    host: email.host,
    port: email.port || (secure ? 465 : 587),
    secure,
    requireTLS,
    ignoreTLS: email.security === 'none',
    auth: email.username
      ? {
          user: email.username,
          pass: password ?? '',
        }
      : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
  });
}

export async function sendEmailAlert(
  email: EmailConfig,
  password: string | null,
  dest: EmailDestinationConfig,
  alert: ChannelAlertPayload,
  lang: 'en' | 'ar',
  serverName: string,
): Promise<void> {
  if (!email.enabled || !email.host || dest.to.length === 0) return;
  const formatted = formatAlertMessage(alert, lang, serverName);
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const html = `
    <div dir="${dir}" style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e2e8f0;border-radius:12px;">
      <h2 style="margin:0 0 8px;color:${formatted.critical ? '#dc2626' : '#0f8a79'};">${escapeHtml(formatted.title)}</h2>
      <p style="font-size:15px;font-weight:600;margin:0 0 12px;">${escapeHtml(formatted.headline)}</p>
      ${formatted.lines.map((l) => `<p style="margin:4px 0;color:#334155;">${escapeHtml(l)}</p>`).join('')}
    </div>
  `;

  const transporter = createTransporter(email, password);
  await transporter.sendMail({
    from: email.from || email.username || 'klue-portal@localhost',
    to: dest.to.join(', '),
    subject: `[Klue] ${formatted.title} — ${formatted.headline}`,
    text: `${formatted.title}\n${formatted.headline}\n\n${formatted.lines.join('\n')}`,
    html,
    priority: formatted.critical ? 'high' : 'normal',
  });
}

export async function sendEmailDailyReport(
  email: EmailConfig,
  password: string | null,
  dest: EmailDestinationConfig,
  lines: NormalizedLine[],
  lang: 'en' | 'ar',
  serverName: string,
  pdf: Buffer,
): Promise<void> {
  if (!email.enabled || !email.host || dest.to.length === 0) return;
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const rowsHtml = lines
    .map((l) => {
      const m = l.mainQuota;
      const quota = m
        ? `${m.remaining.toFixed(1)} / ${m.total.toFixed(1)} ${m.unit.toUpperCase()} (${Math.round(m.remainingPct)}%)`
        : '—';
      const bal = l.balanceEgp !== null ? `${l.balanceEgp.toFixed(2)} EGP` : '—';
      const renews = l.renewsAt ? l.renewsAt.slice(0, 10) : '—';
      return `<tr>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;"><b>${escapeHtml(carrierLabel(l.carrier, lang))}</b> · ${escapeHtml(l.displayName)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(quota)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(bal)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(renews)}</td>
      </tr>`;
    })
    .join('');

  const html = `
    <div dir="${dir}" style="font-family:Segoe UI,Arial,sans-serif;max-width:680px;margin:0 auto;padding:20px;">
      <h2 style="margin:0 0 12px;">${lang === 'ar' ? 'التقرير اليومي لخطوط الاتصالات' : 'Daily Telecom Report'}</h2>
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="padding:8px;text-align:start;">${lang === 'ar' ? 'الخط' : 'Line'}</th>
            <th style="padding:8px;text-align:start;">${lang === 'ar' ? 'الباقة' : 'Quota'}</th>
            <th style="padding:8px;text-align:start;">${lang === 'ar' ? 'الرصيد' : 'Balance'}</th>
            <th style="padding:8px;text-align:start;">${lang === 'ar' ? 'التجديد' : 'Renews'}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p style="margin-top:16px;font-size:12px;color:#64748b;">${escapeHtml(serverName)}</p>
    </div>
  `;

  const transporter = createTransporter(email, password);
  await transporter.sendMail({
    from: email.from || email.username || 'klue-portal@localhost',
    to: dest.to.join(', '),
    subject:
      lang === 'ar'
        ? `[Klue] التقرير اليومي (${lines.length} خط)`
        : `[Klue] Daily Telecom Report (${lines.length} lines)`,
    text: lines
      .map(
        (l) =>
          `${l.carrier.toUpperCase()} ${l.displayName}: ${l.mainQuota ? `${l.mainQuota.remaining.toFixed(1)}/${l.mainQuota.total.toFixed(1)} ${l.mainQuota.unit.toUpperCase()}` : 'No quota'}`,
      )
      .join('\n'),
    html,
    attachments: [
      {
        filename: `klue-report-${new Date().toISOString().slice(0, 10)}.pdf`,
        content: pdf,
        contentType: 'application/pdf',
      },
    ],
  });
}

export async function sendEmailTest(
  email: EmailConfig,
  password: string | null,
  dest: EmailDestinationConfig,
  lang: 'en' | 'ar',
  serverName: string,
): Promise<void> {
  if (!email.host || dest.to.length === 0) {
    throw new Error('SMTP host and at least one recipient email are required');
  }
  const transporter = createTransporter(email, password);
  await transporter.sendMail({
    from: email.from || email.username || 'klue-portal@localhost',
    to: dest.to.join(', '),
    subject: lang === 'ar' ? '✅ رسالة تجربة من بوابة كلو' : '✅ Test Email from Klue Portal',
    text:
      lang === 'ar'
        ? `تم إعداد البريد الإلكتروني بنجاح. ستصل التنبيهات والتقارير اليومية من ${serverName}.`
        : `SMTP email is configured properly. Alerts and daily reports from ${serverName} will arrive here.`,
  });
}
