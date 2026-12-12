import crypto from 'node:crypto';
import type {
  NormalizedLine,
  TelegramChatConfig,
  TelegramLinkResponse,
} from '../../../shared/types.js';
import {
  type ChannelAlertPayload,
  escapeHtml,
  formatAlertMessage,
  formatLineSummaryRow,
  pickLinesForFilter,
} from './format.js';

const LINK_TTL_MS = 15 * 60 * 1000;

function telegramApiBase(token: string): string {
  const root = (process.env.KLUE_TELEGRAM_API ?? 'https://api.telegram.org').replace(/\/+$/, '');
  return `${root}/bot${token}`;
}

async function tgCall(
  token: string,
  method: string,
  body: Record<string, unknown>,
  timeoutMs = 25000,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${telegramApiBase(token)}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json();
    if (json?.ok === true) return json.result;
    throw new Error(json?.description || `Telegram API error (${method})`);
  } finally {
    clearTimeout(timer);
  }
}

async function tgUpload(
  token: string,
  method: string,
  form: FormData,
  timeoutMs = 30000,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${telegramApiBase(token)}/${method}`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json();
    if (json?.ok === true) return json.result;
    throw new Error(json?.description || `Telegram upload error (${method})`);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkTelegramToken(token: string): Promise<string> {
  const me = await tgCall(token.trim(), 'getMe', {}, 15000);
  if (typeof me?.username === 'string' && me.username.trim()) {
    return me.username.trim();
  }
  throw new Error('Telegram did not return a bot username');
}

export interface TelegramBotHooks {
  getToken: () => string | null;
  getChats: () => TelegramChatConfig[];
  onChatLinked: (chat: TelegramChatConfig) => void;
  getLang: () => 'en' | 'ar';
  getServerName: () => string;
  getLines: () => NormalizedLine[];
  generatePdf: (lines: NormalizedLine[]) => Promise<Buffer>;
  triggerRefresh: (lineIds: string[] | null) => void;
  answerCaptcha: (captchaId: string, code: string) => boolean;
  onStatus: (error: string | null) => void;
}

export class TelegramBotRunner {
  private readonly hooks: TelegramBotHooks;
  private linkCodes = new Map<string, number>();
  private captchaMessages = new Map<string, string>(); // `${chatId}:${messageId}` -> captchaId
  private running = false;
  private pollAbort: AbortController | null = null;
  private offset = 0;

  constructor(hooks: TelegramBotHooks) {
    this.hooks = hooks;
  }

  public createLink(botUsername: string): TelegramLinkResponse {
    const now = Date.now();
    for (const [code, exp] of this.linkCodes) {
      if (exp <= now) this.linkCodes.delete(code);
    }
    const code = crypto.randomBytes(9).toString('base64url').slice(0, 12);
    const expiresMs = now + LINK_TTL_MS;
    this.linkCodes.set(code, expiresMs);
    return {
      url: `https://t.me/${botUsername}?start=${code}`,
      expires: new Date(expiresMs).toISOString(),
    };
  }

  public start(): void {
    if (this.running) return;
    if (!this.hooks.getToken()) return;
    this.running = true;
    void this.loop();
  }

  public stop(): void {
    this.running = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
  }

  public restart(): void {
    this.stop();
    this.start();
  }

  private async loop(): Promise<void> {
    const token = this.hooks.getToken();
    if (!token) {
      this.running = false;
      return;
    }

    try {
      await tgCall(token, 'setMyCommands', {
        commands: [
          { command: 'home', description: 'Telecom lines summary' },
          { command: 'report', description: 'Download PDF usage report' },
          { command: 'refresh', description: 'Refresh telecom lines now' },
          { command: 'help', description: 'Bot help' },
        ],
      });
      this.hooks.onStatus(null);
    } catch (err) {
      this.hooks.onStatus(err instanceof Error ? err.message : 'Telegram connection failed');
    }

    while (this.running) {
      const currentToken = this.hooks.getToken();
      if (!currentToken) break;
      try {
        this.pollAbort = new AbortController();
        const res = await fetch(`${telegramApiBase(currentToken)}/getUpdates`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            offset: this.offset,
            timeout: 30,
            allowed_updates: ['message'],
          }),
          signal: this.pollAbort.signal,
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const json: any = await res.json();
        if (!json?.ok) {
          throw new Error(json?.description || 'Telegram getUpdates error');
        }
        this.hooks.onStatus(null);
        const updates = Array.isArray(json.result) ? json.result : [];
        for (const update of updates) {
          this.offset = Math.max(this.offset, Number(update?.update_id ?? 0) + 1);
          await this.handleUpdate(currentToken, update);
        }
      } catch (err) {
        if (!this.running) break;
        const msg = err instanceof Error ? err.message : 'Telegram polling error';
        this.hooks.onStatus(msg);
        await new Promise((r) => setTimeout(r, 15000));
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async handleUpdate(token: string, update: any): Promise<void> {
    const msg = update?.message;
    const chatId = Number(msg?.chat?.id);
    const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
    if (!Number.isFinite(chatId) || !text) return;
    const lang = this.hooks.getLang();

    // 1. One-time chat linking via /start <code>
    if (text.startsWith('/start')) {
      const parts = text.split(/\s+/);
      const code = parts[1]?.trim();
      const exp = code ? this.linkCodes.get(code) : undefined;
      if (code && exp && exp > Date.now()) {
        this.linkCodes.delete(code);
        const chatName =
          [msg.chat?.title, msg.chat?.first_name, msg.chat?.last_name]
            .filter(Boolean)
            .join(' ')
            .trim() || `Chat ${chatId}`;
        this.hooks.onChatLinked({
          id: chatId,
          name: chatName,
          lines: null,
          alerts: { quota: true, renewal: true },
          dailyReport: false,
        });
        await tgCall(token, 'sendMessage', {
          chat_id: chatId,
          text:
            lang === 'ar'
              ? '✅ تم ربط هذه المحادثة ببوابة كلو للاتصالات. استخدم /home أو /report أو /refresh.'
              : '✅ Chat linked to Klue Telecom Portal! Use /home, /report, or /refresh.',
        });
        return;
      }
    }

    const linked = this.hooks.getChats().find((c) => c.id === chatId);
    if (!linked) {
      await tgCall(token, 'sendMessage', {
        chat_id: chatId,
        text:
          lang === 'ar'
            ? 'هذا البوت خاص. اربط المحادثة من الإعدادات → تليجرام.'
            : 'This bot is private. Link this chat from Settings → Telegram.',
      });
      return;
    }

    // 2. Check if user replied to a WE Captcha photo
    const replyMsgId = msg?.reply_to_message?.message_id;
    if (replyMsgId) {
      const capId = this.captchaMessages.get(`${chatId}:${replyMsgId}`);
      if (capId) {
        this.captchaMessages.delete(`${chatId}:${replyMsgId}`);
        const ok = this.hooks.answerCaptcha(capId, text);
        await tgCall(token, 'sendMessage', {
          chat_id: chatId,
          text: ok
            ? lang === 'ar'
              ? '✅ تم إرسال رمز التحقق.'
              : '✅ Captcha code submitted.'
            : lang === 'ar'
              ? 'انتهت صلاحية رمز التحقق أو تم حله بالفعل.'
              : 'Captcha already expired or answered.',
        });
        return;
      }
    }

    const visibleLines = pickLinesForFilter(this.hooks.getLines(), linked.lines);

    if (text === '/home' || text === '/start') {
      const body =
        visibleLines.length === 0
          ? lang === 'ar'
            ? 'لا توجد خطوط نشطة حالياً.'
            : 'No active telecom lines.'
          : visibleLines.map((l) => formatLineSummaryRow(l, lang)).join('\n\n');
      await tgCall(token, 'sendMessage', {
        chat_id: chatId,
        text: body,
        parse_mode: 'HTML',
      });
      return;
    }

    if (text === '/report') {
      const pdf = await this.hooks.generatePdf(visibleLines);
      await this.sendDocument(
        token,
        chatId,
        pdf,
        `klue-report-${new Date().toISOString().slice(0, 10)}.pdf`,
        lang === 'ar' ? 'التقرير الكامل لخطوط الاتصالات' : 'Telecom Usage Report',
      );
      return;
    }

    if (text === '/refresh') {
      this.hooks.triggerRefresh(linked.lines);
      await tgCall(token, 'sendMessage', {
        chat_id: chatId,
        text:
          lang === 'ar'
            ? `🔄 جاري تحديث ${visibleLines.length} خط...`
            : `🔄 Refreshing ${visibleLines.length} line(s)...`,
      });
      return;
    }

    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text:
        lang === 'ar'
          ? 'الأوامر المتاحة:\n/home — عرض الخطوط\n/report — تحميل تقرير PDF\n/refresh — تحديث الخطوط الآن'
          : 'Commands:\n/home — View your lines\n/report — Download PDF report\n/refresh — Refresh lines now',
    });
  }

  private async sendDocument(
    token: string,
    chatId: number,
    pdf: Buffer,
    filename: string,
    caption: string,
  ): Promise<void> {
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('caption', caption);
    form.set('document', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), filename);
    await tgUpload(token, 'sendDocument', form);
  }

  public async sendAlert(
    chat: TelegramChatConfig,
    alert: ChannelAlertPayload,
  ): Promise<void> {
    const token = this.hooks.getToken();
    if (!token) return;
    const lang = this.hooks.getLang();
    const msg = formatAlertMessage(alert, lang, this.hooks.getServerName());
    const html = `<b>${escapeHtml(msg.title)}</b>\n${escapeHtml(msg.headline)}\n\n${msg.lines
      .map(escapeHtml)
      .join('\n')}`;
    await tgCall(token, 'sendMessage', {
      chat_id: chat.id,
      text: html,
      parse_mode: 'HTML',
    });
  }

  public async sendDailyReport(
    chat: TelegramChatConfig,
    lines: NormalizedLine[],
    pdf: Buffer,
  ): Promise<void> {
    const token = this.hooks.getToken();
    if (!token) return;
    const lang = this.hooks.getLang();
    const summary = lines.map((l) => formatLineSummaryRow(l, lang)).join('\n\n');
    if (summary) {
      await tgCall(token, 'sendMessage', {
        chat_id: chat.id,
        text: summary,
        parse_mode: 'HTML',
      });
    }
    await this.sendDocument(
      token,
      chat.id,
      pdf,
      `klue-report-${new Date().toISOString().slice(0, 10)}.pdf`,
      lang === 'ar' ? 'التقرير اليومي لخطوط الاتصالات' : 'Daily Telecom Report',
    );
  }

  public async sendTest(chatId: number): Promise<void> {
    const token = this.hooks.getToken();
    if (!token) throw new Error('Telegram bot token is not configured');
    const lang = this.hooks.getLang();
    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text:
        lang === 'ar'
          ? '✅ رسالة تجربة من بوابة كلو للاتصالات. ستصل التنبيهات والتقارير إلى هنا.'
          : '✅ Test message from Klue Telecom Portal. Alerts and reports will arrive here.',
    });
  }

  public async broadcastCaptcha(captchaId: string, imageBuf: Buffer): Promise<void> {
    const token = this.hooks.getToken();
    if (!token) return;
    const lang = this.hooks.getLang();
    const caption =
      lang === 'ar'
        ? '🔐 مطلوب حل رمز التحقق لـ WE — رد على هذه الرسالة بالرمز للمتابعة.'
        : '🔐 WE Captcha required — reply to this photo with the code to continue.';
    for (const chat of this.hooks.getChats()) {
      try {
        const form = new FormData();
        form.set('chat_id', String(chat.id));
        form.set('caption', caption);
        form.set('photo', new Blob([new Uint8Array(imageBuf)], { type: 'image/jpeg' }), 'captcha.jpg');
        const sent = await tgUpload(token, 'sendPhoto', form);
        if (sent?.message_id) {
          this.captchaMessages.set(`${chat.id}:${sent.message_id}`, captchaId);
        }
      } catch {
        // non-fatal
      }
    }
  }
}
