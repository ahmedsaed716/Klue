import type {
  ChannelsConfigResponse,
  EmailConfig,
  NormalizedLine,
  TelegramChatConfig,
  TelegramConfig,
  TelegramLinkResponse,
  WebhookConfig,
} from '../../../shared/types.js';
import type { PortalDb } from '../../db.js';
import { type ChannelAlertPayload, pickLinesForFilter } from './format.js';
import { checkTelegramToken, TelegramBotRunner } from './telegram.js';
import { sendEmailAlert, sendEmailDailyReport, sendEmailTest } from './email.js';
import { sendWebhookAlert, sendWebhookDailyReport, sendWebhookTest } from './webhooks.js';

const CHANNELS_SETTINGS_KEY = 'native_telecom_channels';
const SECRET_TELEGRAM_TOKEN = 'telegram.token';
const SECRET_SMTP_PASSWORD = 'email.password';
const webhookUrlSecret = (id: string) => `webhook.${id}.url`;
const webhookSigningSecret = (id: string) => `webhook.${id}.signing`;

export interface StoredChannelsState {
  telegram: TelegramConfig;
  email: EmailConfig;
  webhooks: WebhookConfig[];
}

function defaultChannelsState(): StoredChannelsState {
  return {
    telegram: { bot: null, chats: [] },
    email: {
      enabled: false,
      host: '',
      port: 465,
      security: 'tls',
      username: '',
      from: '',
      destinations: [],
    },
    webhooks: [],
  };
}

export function isKnownChannelSecret(name: string): boolean {
  if (name === SECRET_TELEGRAM_TOKEN || name === SECRET_SMTP_PASSWORD) return true;
  if (name.startsWith('webhook.') && (name.endsWith('.url') || name.endsWith('.signing'))) {
    return true;
  }
  return false;
}

export class ChannelsManager {
  private readonly db: PortalDb;
  private readonly getLang: () => 'en' | 'ar';
  private readonly getServerName: () => string;
  private readonly getLines: () => NormalizedLine[];
  private readonly generatePdf: (lines: NormalizedLine[]) => Promise<Buffer>;
  private readonly triggerRefresh: (lineIds: string[] | null) => void;
  private readonly answerCaptcha: (id: string, code: string) => boolean;
  private readonly isCaptchaModelLoaded: () => boolean;
  public readonly telegram: TelegramBotRunner;
  private errors: Record<string, string> = {};
  private lastDailyReportDate: string | null = null;

  constructor(deps: {
    db: PortalDb;
    getLang: () => 'en' | 'ar';
    getServerName: () => string;
    getLines: () => NormalizedLine[];
    generatePdf: (lines: NormalizedLine[]) => Promise<Buffer>;
    triggerRefresh: (lineIds: string[] | null) => void;
    answerCaptcha: (id: string, code: string) => boolean;
    isCaptchaModelLoaded: () => boolean;
    startBot?: boolean;
  }) {
    this.db = deps.db;
    this.getLang = deps.getLang;
    this.getServerName = deps.getServerName;
    this.getLines = deps.getLines;
    this.generatePdf = deps.generatePdf;
    this.triggerRefresh = deps.triggerRefresh;
    this.answerCaptcha = deps.answerCaptcha;
    this.isCaptchaModelLoaded = deps.isCaptchaModelLoaded;

    this.telegram = new TelegramBotRunner({
      getToken: () => this.getSecret(SECRET_TELEGRAM_TOKEN),
      getChats: () => this.getState().telegram.chats,
      onChatLinked: (chat) => this.upsertTelegramChat(chat),
      getLang: this.getLang,
      getServerName: this.getServerName,
      getLines: this.getLines,
      generatePdf: this.generatePdf,
      triggerRefresh: this.triggerRefresh,
      answerCaptcha: this.answerCaptcha,
      onStatus: (err) => {
        if (err) this.errors.Telegram = err;
        else delete this.errors.Telegram;
      },
    });

    if (deps.startBot !== false) {
      this.telegram.start();
    }
  }

  public close(): void {
    this.telegram.stop();
  }

  public getState(): StoredChannelsState {
    const raw = this.db.getSetting(CHANNELS_SETTINGS_KEY);
    if (!raw) return defaultChannelsState();
    try {
      const parsed = JSON.parse(raw) as Partial<StoredChannelsState>;
      const def = defaultChannelsState();
      return {
        telegram: {
          bot: parsed.telegram?.bot ?? null,
          chats: Array.isArray(parsed.telegram?.chats) ? parsed.telegram.chats : [],
        },
        email: {
          ...def.email,
          ...(parsed.email ?? {}),
          destinations: Array.isArray(parsed.email?.destinations)
            ? parsed.email.destinations
            : [],
        },
        webhooks: Array.isArray(parsed.webhooks) ? parsed.webhooks : [],
      };
    } catch {
      return defaultChannelsState();
    }
  }

  public saveState(next: StoredChannelsState): StoredChannelsState {
    this.db.setSetting(CHANNELS_SETTINGS_KEY, JSON.stringify(next), false);
    return next;
  }

  private upsertTelegramChat(chat: TelegramChatConfig): void {
    const state = this.getState();
    const idx = state.telegram.chats.findIndex((c) => c.id === chat.id);
    if (idx === -1) state.telegram.chats.push(chat);
    else state.telegram.chats[idx] = { ...state.telegram.chats[idx], name: chat.name };
    this.saveState(state);
  }

  public getSecret(name: string): string | null {
    try {
      return this.db.getSetting(`secret:${name}`);
    } catch {
      return null;
    }
  }

  public listSecretsSet(): string[] {
    const rows = this.db.sqlite
      .prepare("SELECT key FROM settings WHERE key LIKE 'secret:%'")
      .all() as Array<{ key: string }>;
    return rows.map((r) => r.key.slice('secret:'.length));
  }

  public getConfigResponse(): ChannelsConfigResponse {
    const state = this.getState();
    return {
      telegram: state.telegram,
      email: state.email,
      webhooks: state.webhooks,
      secretsSet: this.listSecretsSet(),
      errors: { ...this.errors },
      captchaModelLoaded: this.isCaptchaModelLoaded(),
    };
  }

  public async setSecret(name: string, value: string | null): Promise<ChannelsConfigResponse> {
    if (!isKnownChannelSecret(name)) {
      throw new Error(`Unknown channel secret name: ${name}`);
    }
    const clean = value?.trim() || null;

    if (name === SECRET_TELEGRAM_TOKEN) {
      const state = this.getState();
      if (clean) {
        const bot = await checkTelegramToken(clean);
        if (state.telegram.bot && state.telegram.bot !== bot) {
          state.telegram.chats = [];
        }
        state.telegram.bot = bot;
      } else {
        state.telegram.bot = null;
        state.telegram.chats = [];
      }
      this.db.setSetting(`secret:${name}`, clean, true);
      this.saveState(state);
      this.telegram.restart();
      return this.getConfigResponse();
    }

    this.db.setSetting(`secret:${name}`, clean, true);
    return this.getConfigResponse();
  }

  public createTelegramLink(): TelegramLinkResponse {
    const bot = this.getState().telegram.bot;
    if (!bot) {
      throw new Error('Save a valid Telegram bot token first');
    }
    return this.telegram.createLink(bot);
  }

  public async dispatchAlert(alert: ChannelAlertPayload): Promise<void> {
    const state = this.getState();
    const lang = this.getLang();
    const serverName = this.getServerName();
    const isQuota = alert.kind === 'quota_low';

    // 1. Telegram
    for (const chat of state.telegram.chats) {
      const wants = isQuota ? chat.alerts.quota : chat.alerts.renewal;
      const covers = !chat.lines || chat.lines.includes(alert.line.id);
      if (wants && covers) {
        try {
          await this.telegram.sendAlert(chat, alert);
          delete this.errors.Telegram;
        } catch (err) {
          this.errors.Telegram = err instanceof Error ? err.message : 'Telegram send failed';
        }
      }
    }

    // 2. Email SMTP
    if (state.email.enabled && state.email.host) {
      const smtpPw = this.getSecret(SECRET_SMTP_PASSWORD);
      for (const dest of state.email.destinations) {
        const wants = isQuota ? dest.alerts.quota : dest.alerts.renewal;
        const covers = !dest.lines || dest.lines.includes(alert.line.id);
        if (wants && covers) {
          try {
            await sendEmailAlert(state.email, smtpPw, dest, alert, lang, serverName);
            delete this.errors.Email;
          } catch (err) {
            this.errors.Email = err instanceof Error ? err.message : 'SMTP send failed';
          }
        }
      }
    }

    // 3. Webhooks
    for (const hook of state.webhooks) {
      const wants = isQuota ? hook.alerts.quota : hook.alerts.renewal;
      const covers = !hook.lines || hook.lines.includes(alert.line.id);
      const url = this.getSecret(webhookUrlSecret(hook.id));
      if (wants && covers && url) {
        const signing = this.getSecret(webhookSigningSecret(hook.id));
        try {
          await sendWebhookAlert(hook, url, signing, alert, lang, serverName);
          delete this.errors[`Webhook:${hook.name}`];
        } catch (err) {
          this.errors[`Webhook:${hook.name}`] =
            err instanceof Error ? err.message : 'Webhook failed';
        }
      }
    }
  }

  public async dispatchDailyReportsIfDue(dailyAt: string): Promise<void> {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const today = now.toISOString().slice(0, 10);
    if (hhmm !== dailyAt || this.lastDailyReportDate === today) return;
    this.lastDailyReportDate = today;
    await this.sendAllDailyReports();
  }

  public async sendAllDailyReports(): Promise<void> {
    const state = this.getState();
    const lang = this.getLang();
    const serverName = this.getServerName();
    const allLines = this.getLines();

    for (const chat of state.telegram.chats) {
      if (!chat.dailyReport) continue;
      const picked = pickLinesForFilter(allLines, chat.lines);
      if (picked.length === 0) continue;
      try {
        await this.telegram.sendDailyReport(chat, picked, await this.generatePdf(picked));
      } catch (err) {
        this.errors.Telegram = err instanceof Error ? err.message : 'Telegram report failed';
      }
    }

    if (state.email.enabled && state.email.host) {
      const smtpPw = this.getSecret(SECRET_SMTP_PASSWORD);
      for (const dest of state.email.destinations) {
        if (!dest.dailyReport) continue;
        const picked = pickLinesForFilter(allLines, dest.lines);
        if (picked.length === 0) continue;
        try {
          await sendEmailDailyReport(
            state.email,
            smtpPw,
            dest,
            picked,
            lang,
            serverName,
            await this.generatePdf(picked),
          );
        } catch (err) {
          this.errors.Email = err instanceof Error ? err.message : 'Email report failed';
        }
      }
    }

    for (const hook of state.webhooks) {
      if (!hook.dailyReport) continue;
      const url = this.getSecret(webhookUrlSecret(hook.id));
      if (!url) continue;
      const picked = pickLinesForFilter(allLines, hook.lines);
      if (picked.length === 0) continue;
      const signing = this.getSecret(webhookSigningSecret(hook.id));
      try {
        await sendWebhookDailyReport(
          hook,
          url,
          signing,
          picked,
          lang,
          serverName,
          await this.generatePdf(picked),
        );
      } catch (err) {
        this.errors[`Webhook:${hook.name}`] =
          err instanceof Error ? err.message : 'Webhook report failed';
      }
    }
  }

  public async testTelegramChat(chatId: number): Promise<void> {
    await this.telegram.sendTest(chatId);
  }

  public async testEmailDestination(destId: string): Promise<void> {
    const state = this.getState();
    const dest = state.email.destinations.find((d) => d.id === destId);
    if (!dest) throw new Error('Email destination not found');
    const smtpPw = this.getSecret(SECRET_SMTP_PASSWORD);
    await sendEmailTest(state.email, smtpPw, dest, this.getLang(), this.getServerName());
  }

  public async testWebhook(webhookId: string): Promise<void> {
    const state = this.getState();
    const hook = state.webhooks.find((w) => w.id === webhookId);
    if (!hook) throw new Error('Webhook not found');
    const url = this.getSecret(webhookUrlSecret(hook.id));
    if (!url) throw new Error('Webhook URL is not saved yet');
    const signing = this.getSecret(webhookSigningSecret(hook.id));
    await sendWebhookTest(hook, url, signing, this.getLang(), this.getServerName());
  }
}
