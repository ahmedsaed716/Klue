import crypto from 'node:crypto';
import type { NormalizedLine, WebhookConfig } from '../../../shared/types.js';
import {
  type ChannelAlertPayload,
  carrierLabel,
  formatAlertMessage,
} from './format.js';

const LOGO_URL = 'https://klue.wkar.im/assets/klue-256.png';

interface WebhookMessage {
  event: 'quota_low' | 'renewal_soon' | 'renewal_today' | 'daily_report' | 'test';
  title: string;
  headline: string;
  lines: string[];
  fields: Array<{ name: string; value: string }>;
  color: number;
  critical: boolean;
  serverName: string;
  account?: Record<string, unknown>;
}

function buildPayload(kind: WebhookConfig['kind'], msg: WebhookMessage): Record<string, unknown> {
  if (kind === 'discord') {
    return {
      username: 'Klue Portal',
      avatar_url: LOGO_URL,
      allowed_mentions: { parse: [] },
      embeds: [
        {
          author: { name: msg.title, icon_url: LOGO_URL },
          title: msg.headline,
          description: msg.lines.join('\n'),
          color: msg.color,
          fields: msg.fields.slice(0, 25).map((f) => ({
            name: f.name,
            value: f.value,
            inline: true,
          })),
          footer: { text: msg.serverName },
          timestamp: new Date().toISOString(),
        },
      ],
    };
  }

  if (kind === 'slack') {
    const blocks: Array<Record<string, unknown>> = [
      {
        type: 'header',
        text: { type: 'plain_text', text: `${msg.title} — ${msg.headline}`.slice(0, 150) },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: msg.lines.join('\n') || msg.headline },
      },
    ];
    if (msg.fields.length > 0) {
      blocks.push({
        type: 'section',
        fields: msg.fields.slice(0, 10).map((f) => ({
          type: 'mrkdwn',
          text: `*${f.name}*\n${f.value}`,
        })),
      });
    }
    return { text: `${msg.title}: ${msg.headline}`, blocks };
  }

  if (kind === 'google_chat') {
    const widgets: Array<Record<string, unknown>> = [
      { textParagraph: { text: msg.lines.join('<br>') || msg.headline } },
      ...msg.fields.slice(0, 15).map((f) => ({
        decoratedText: { topLabel: f.name, text: f.value },
      })),
    ];
    return {
      cardsV2: [
        {
          cardId: `klue-${Date.now()}`,
          card: {
            header: { title: msg.title, subtitle: msg.headline, imageUrl: LOGO_URL },
            sections: [{ widgets }],
          },
        },
      ],
    };
  }

  if (kind === 'teams') {
    const body: Array<Record<string, unknown>> = [
      { type: 'TextBlock', text: `${msg.title} · ${msg.headline}`, weight: 'Bolder', size: 'Medium', wrap: true },
      ...msg.lines.map((line) => ({ type: 'TextBlock', text: line, wrap: true })),
    ];
    if (msg.fields.length > 0) {
      body.push({
        type: 'FactSet',
        facts: msg.fields.slice(0, 15).map((f) => ({ title: f.name, value: f.value })),
      });
    }
    return {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body,
          },
        },
      ],
    };
  }

  // Generic JSON webhook (Klue-compatible shape)
  return {
    event: msg.event,
    title: msg.title,
    headline: msg.headline,
    lines: msg.lines,
    fields: msg.fields,
    critical: msg.critical,
    server: msg.serverName,
    account: msg.account ?? null,
    sent_at: new Date().toISOString(),
  };
}

async function deliverWebhook(
  webhook: WebhookConfig,
  url: string,
  signingSecret: string | null,
  msg: WebhookMessage,
  pdfAttachment?: Buffer,
): Promise<void> {
  if (webhook.kind === 'ntfy') {
    const headers: Record<string, string> = {
      Title: `${msg.title} - ${msg.headline}`.replace(/[^\x20-\x7E]/g, '').slice(0, 120),
      Priority: msg.critical ? 'high' : 'default',
      Tags: msg.critical ? 'warning,signal_strength' : 'signal_strength',
    };
    const bodyText = [
      ...msg.lines,
      ...msg.fields.map((f) => `${f.name}: ${f.value}`),
    ].join('\n');
    const res = await fetch(url, { method: 'POST', headers, body: bodyText });
    if (!res.ok) {
      throw new Error(`ntfy returned HTTP ${res.status}`);
    }
    return;
  }

  const payload = buildPayload(webhook.kind, msg);

  // Discord multipart attachment for daily PDF report
  if (webhook.kind === 'discord' && pdfAttachment) {
    const form = new FormData();
    form.set('payload_json', JSON.stringify(payload));
    form.set(
      'files[0]',
      new Blob([new Uint8Array(pdfAttachment)], { type: 'application/pdf' }),
      'klue-report.pdf',
    );
    const res = await fetch(url, { method: 'POST', body: form });
    if (!res.ok) {
      throw new Error(`Discord webhook returned HTTP ${res.status}`);
    }
    return;
  }

  const bodyStr = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (webhook.kind === 'json' && signingSecret) {
    const sig = crypto
      .createHmac('sha256', signingSecret)
      .update(bodyStr, 'utf8')
      .digest('hex');
    headers['X-Klue-Signature'] = `sha256=${sig}`;
  }

  const res = await fetch(url, { method: 'POST', headers, body: bodyStr });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Webhook HTTP ${res.status}: ${errText.slice(0, 120)}`);
  }
}

export async function sendWebhookAlert(
  webhook: WebhookConfig,
  url: string,
  signingSecret: string | null,
  alert: ChannelAlertPayload,
  lang: 'en' | 'ar',
  serverName: string,
): Promise<void> {
  const formatted = formatAlertMessage(alert, lang, serverName);
  await deliverWebhook(webhook, url, signingSecret, {
    event: alert.kind,
    title: formatted.title,
    headline: formatted.headline,
    lines: formatted.lines,
    fields: [],
    color: formatted.critical ? 0xc8321e : 0xffbe32,
    critical: formatted.critical,
    serverName,
    account: {
      id: alert.line.id,
      name: alert.line.displayName,
      carrier: alert.line.carrier,
      number: alert.line.number,
      balance_egp: alert.line.balanceEgp,
      renews_at: alert.line.renewsAt,
    },
  });
}

export async function sendWebhookDailyReport(
  webhook: WebhookConfig,
  url: string,
  signingSecret: string | null,
  lines: NormalizedLine[],
  lang: 'en' | 'ar',
  serverName: string,
  pdf: Buffer,
): Promise<void> {
  const fields = lines.map((l) => {
    const m = l.mainQuota;
    const quota = m
      ? `${m.remaining.toFixed(1)} / ${m.total.toFixed(1)} ${m.unit.toUpperCase()} (${Math.round(m.remainingPct)}%)`
      : '—';
    const renews = l.renewsAt ? l.renewsAt.slice(0, 10) : '—';
    return {
      name: `${carrierLabel(l.carrier, lang)} · ${l.displayName}`,
      value: `${quota}\n${lang === 'ar' ? 'التجديد' : 'Renews'}: ${renews}`,
    };
  });

  await deliverWebhook(
    webhook,
    url,
    signingSecret,
    {
      event: 'daily_report',
      title: 'Klue Portal',
      headline: lang === 'ar' ? 'التقرير اليومي لخطوط الاتصالات' : 'Daily Telecom Report',
      lines: [
        lang === 'ar'
          ? `ملخص ${lines.length} خط نشط.`
          : `Summary of ${lines.length} active telecom line(s).`,
      ],
      fields,
      color: 0x0f8a79,
      critical: false,
      serverName,
    },
    pdf,
  );
}

export async function sendWebhookTest(
  webhook: WebhookConfig,
  url: string,
  signingSecret: string | null,
  lang: 'en' | 'ar',
  serverName: string,
): Promise<void> {
  await deliverWebhook(webhook, url, signingSecret, {
    event: 'test',
    title: 'Klue Portal',
    headline: lang === 'ar' ? '✅ رسالة تجربة من بوابة كلو' : '✅ Test message from Klue Portal',
    lines: [
      lang === 'ar'
        ? 'ستصل التنبيهات والتقارير اليومية إلى هنا.'
        : 'Telecom alerts and daily reports will arrive here.',
    ],
    fields: [],
    color: 0xb2f24c,
    critical: false,
    serverName,
  });
}
