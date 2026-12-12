import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Loader2,
  Mail,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Webhook,
} from 'lucide-react';
import type {
  ChannelsConfigResponse,
  EmailDestinationConfig,
  SmtpSecurity,
  TelegramLinkResponse,
  WebhookConfig,
  WebhookKind,
} from '../../../shared/types';
import { api } from '../../lib/api';

type ChannelTab = 'telegram' | 'email' | 'webhooks';

interface ChannelsSectionProps {
  canManage: boolean;
  onBackupImported: () => Promise<void>;
  hideBackup?: boolean;
}

export function ChannelsSection({
  canManage,
  onBackupImported,
  hideBackup = false,
}: ChannelsSectionProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<ChannelTab>('telegram');
  const [config, setConfig] = useState<ChannelsConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  // Telegram
  const [botToken, setBotToken] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [tgLink, setTgLink] = useState<TelegramLinkResponse | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Email SMTP
  const [smtpEnabled, setSmtpEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState(465);
  const [smtpSecurity, setSmtpSecurity] = useState<SmtpSecurity>('tls');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [smtpFrom, setSmtpFrom] = useState('');
  const [destName, setDestName] = useState('');
  const [destTo, setDestTo] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // Webhooks
  const [hookName, setHookName] = useState('');
  const [hookKind, setHookKind] = useState<WebhookKind>('discord');
  const [hookUrl, setHookUrl] = useState('');
  const [hookSigning, setHookSigning] = useState('');
  const [addingHook, setAddingHook] = useState(false);

  // Testing & Backup
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const data = await api.getChannels();
      setConfig(data);
      setSmtpEnabled(data.email.enabled);
      setSmtpHost(data.email.host);
      setSmtpPort(data.email.port);
      setSmtpSecurity(data.email.security);
      setSmtpUser(data.email.username);
      setSmtpFrom(data.email.from);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  const showMsg = (ok: boolean, text: string) => {
    setBanner({ ok, text });
  };

  // ── Telegram handlers ───────────────────────────────────────────────────────
  const handleSaveTelegramToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botToken.trim()) return;
    setSavingToken(true);
    setBanner(null);
    try {
      const next = await api.saveChannelSecret('telegram.token', botToken.trim());
      setConfig(next);
      setBotToken('');
      setTgLink(null);
      showMsg(true, t('settings.channels.botConnected', { bot: next.telegram.bot ?? '' }));
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Invalid Telegram token');
    } finally {
      setSavingToken(false);
    }
  };

  const handleRemoveTelegramToken = async () => {
    setSavingToken(true);
    try {
      const next = await api.saveChannelSecret('telegram.token', null);
      setConfig(next);
      setTgLink(null);
    } finally {
      setSavingToken(false);
    }
  };

  const handleGenerateLink = async () => {
    setBanner(null);
    try {
      const link = await api.createTelegramLink();
      setTgLink(link);
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Failed to create Telegram link');
    }
  };

  const handleUpdateChat = async (
    chatId: number,
    patch: { quota?: boolean; renewal?: boolean; dailyReport?: boolean; remove?: boolean },
  ) => {
    if (!config) return;
    const chats = patch.remove
      ? config.telegram.chats.filter((c) => c.id !== chatId)
      : config.telegram.chats.map((c) =>
          c.id === chatId
            ? {
                ...c,
                alerts: {
                  quota: patch.quota ?? c.alerts.quota,
                  renewal: patch.renewal ?? c.alerts.renewal,
                },
                dailyReport: patch.dailyReport ?? c.dailyReport,
              }
            : c,
        );
    const next = await api.saveChannels({ telegram: { chats } });
    setConfig(next);
  };

  // ── Email SMTP handlers ─────────────────────────────────────────────────────
  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSavingEmail(true);
    setBanner(null);
    try {
      if (smtpPassword.trim()) {
        await api.saveChannelSecret('email.password', smtpPassword.trim());
        setSmtpPassword('');
      }
      const next = await api.saveChannels({
        email: {
          ...config.email,
          enabled: smtpEnabled,
          host: smtpHost.trim(),
          port: Number(smtpPort) || 465,
          security: smtpSecurity,
          username: smtpUser.trim(),
          from: smtpFrom.trim(),
        },
      });
      setConfig(next);
      showMsg(true, t('settings.preferences.savedSuccess'));
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Failed to save SMTP settings');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleAddEmailDest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    const recipients = destTo
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.includes('@'));
    if (recipients.length === 0) return;

    const newDest: EmailDestinationConfig = {
      id: Math.random().toString(36).slice(2, 10),
      name: destName.trim() || recipients[0],
      to: recipients,
      lines: null,
      alerts: { quota: true, renewal: true },
      dailyReport: true,
    };
    const next = await api.saveChannels({
      email: { ...config.email, destinations: [...config.email.destinations, newDest] },
    });
    setConfig(next);
    setDestName('');
    setDestTo('');
  };

  const handleUpdateEmailDest = async (
    destId: string,
    patch: { quota?: boolean; renewal?: boolean; dailyReport?: boolean; remove?: boolean },
  ) => {
    if (!config) return;
    const destinations = patch.remove
      ? config.email.destinations.filter((d) => d.id !== destId)
      : config.email.destinations.map((d) =>
          d.id === destId
            ? {
                ...d,
                alerts: {
                  quota: patch.quota ?? d.alerts.quota,
                  renewal: patch.renewal ?? d.alerts.renewal,
                },
                dailyReport: patch.dailyReport ?? d.dailyReport,
              }
            : d,
        );
    const next = await api.saveChannels({ email: { ...config.email, destinations } });
    setConfig(next);
  };

  // ── Webhook handlers ────────────────────────────────────────────────────────
  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || !hookName.trim() || !hookUrl.trim()) return;
    setAddingHook(true);
    setBanner(null);
    try {
      const id = Math.random().toString(36).slice(2, 10);
      await api.saveChannelSecret(`webhook.${id}.url`, hookUrl.trim());
      if (hookKind === 'json' && hookSigning.trim()) {
        await api.saveChannelSecret(`webhook.${id}.signing`, hookSigning.trim());
      }
      const newHook: WebhookConfig = {
        id,
        name: hookName.trim(),
        kind: hookKind,
        lines: null,
        alerts: { quota: true, renewal: true },
        dailyReport: false,
      };
      const next = await api.saveChannels({ webhooks: [...config.webhooks, newHook] });
      setConfig(next);
      setHookName('');
      setHookUrl('');
      setHookSigning('');
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Failed to add webhook');
    } finally {
      setAddingHook(false);
    }
  };

  const handleUpdateWebhook = async (
    hookId: string,
    patch: { quota?: boolean; renewal?: boolean; dailyReport?: boolean; remove?: boolean },
  ) => {
    if (!config) return;
    if (patch.remove) {
      await api.saveChannelSecret(`webhook.${hookId}.url`, null);
      await api.saveChannelSecret(`webhook.${hookId}.signing`, null);
    }
    const webhooks = patch.remove
      ? config.webhooks.filter((w) => w.id !== hookId)
      : config.webhooks.map((w) =>
          w.id === hookId
            ? {
                ...w,
                alerts: {
                  quota: patch.quota ?? w.alerts.quota,
                  renewal: patch.renewal ?? w.alerts.renewal,
                },
                dailyReport: patch.dailyReport ?? w.dailyReport,
              }
            : w,
        );
    const next = await api.saveChannels({ webhooks });
    setConfig(next);
  };

  const handleSendTest = async (
    key: string,
    payload:
      | { kind: 'telegram'; chatId: number }
      | { kind: 'email'; destinationId: string }
      | { kind: 'webhook'; webhookId: string },
  ) => {
    setTestingKey(key);
    setBanner(null);
    try {
      await api.testChannel(payload);
      showMsg(true, t('settings.channels.testSent'));
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Test send failed');
    } finally {
      setTestingKey(null);
    }
  };

  // ── Backup Export / Import ──────────────────────────────────────────────────
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api.importBackup(parsed);
      setBackupMsg({
        ok: true,
        text: t('settings.backup.importedMsg', {
          importedLines: res.importedLines,
          mergedLines: res.mergedLines,
          importedGroups: res.importedGroups,
        }),
      });
      await onBackupImported();
    } catch (err) {
      setBackupMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Invalid backup JSON file',
      });
    } finally {
      e.target.value = '';
    }
  };

  if (loading || !config) return null;

  return (
    <>
      {/* Notification Channels Card */}
      <section
        className="rounded-2xl p-5 sm:p-6 space-y-5"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--brand-primary-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <Bell className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">{t('settings.channels.title')}</h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('settings.channels.subtitle')}
              </p>
            </div>
          </div>

          {config.captchaModelLoaded && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
              style={{
                backgroundColor: 'var(--status-ok-bg)',
                color: 'var(--status-ok)',
              }}
            >
              <Sparkles className="h-3 w-3" />
              {t('settings.channels.onnxActive')}
            </span>
          )}
        </div>

        {/* Channel Tabs */}
        <div
          className="inline-flex flex-wrap rounded-xl p-1 gap-1"
          style={{
            backgroundColor: 'var(--bg-raised)',
            border: '1px solid var(--border-default)',
          }}
        >
          {(
            [
              { id: 'telegram', label: t('settings.channels.telegramTab'), icon: Send },
              { id: 'email', label: t('settings.channels.emailTab'), icon: Mail },
              { id: 'webhooks', label: t('settings.channels.webhooksTab'), icon: Webhook },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setBanner(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                  color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                }}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {banner && (
          <div
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
            style={{
              backgroundColor: banner.ok ? 'var(--status-ok-bg)' : 'var(--status-danger-bg)',
              color: banner.ok ? 'var(--status-ok)' : 'var(--status-danger)',
            }}
          >
            {banner.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* TAB 1: TELEGRAM BOT */}
        {tab === 'telegram' && (
          <div className="space-y-4">
            <form onSubmit={handleSaveTelegramToken} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.botToken')}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  disabled={!canManage}
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder={
                    config.telegram.bot
                      ? t('settings.channels.botConnected', { bot: config.telegram.bot })
                      : t('settings.channels.botTokenPlaceholder')
                  }
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              {canManage && (
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={savingToken || !botToken.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--brand-primary)',
                      color: 'var(--brand-primary-fg)',
                    }}
                  >
                    {savingToken && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t('settings.channels.saveToken')}
                  </button>
                  {config.telegram.bot && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveTelegramToken()}
                      className="rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--status-danger-bg)',
                        color: 'var(--status-danger)',
                      }}
                    >
                      {t('settings.channels.removeToken')}
                    </button>
                  )}
                </div>
              )}
            </form>

            {config.telegram.bot && canManage && (
              <div
                className="rounded-xl p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    style={{ color: 'var(--status-ok)' }}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {t('settings.channels.botConnected', { bot: config.telegram.bot })}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleGenerateLink()}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--brand-accent)',
                      color: 'var(--brand-accent-fg)',
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('settings.channels.linkChat')}
                  </button>
                </div>

                {tgLink && (
                  <div
                    className="rounded-lg p-3 space-y-2 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    <div style={{ color: 'var(--text-secondary)' }}>
                      {t('settings.channels.linkReady')}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={tgLink.url}
                        target="_blank"
                        rel="noreferrer"
                        dir="ltr"
                        className="inline-flex items-center gap-1 font-mono underline break-all"
                        style={{ color: 'var(--brand-accent)' }}
                      >
                        {tgLink.url}
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(tgLink.url);
                          setCopiedLink(true);
                          setTimeout(() => setCopiedLink(false), 2000);
                        }}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-raised)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {copiedLink ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedLink ? t('settings.channels.copied') : t('settings.channels.copyLink')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Linked Chats List */}
            <div className="space-y-2">
              <div className="text-xs font-semibold">{t('settings.channels.linkedChats')}</div>
              {config.telegram.chats.length === 0 ? (
                <div
                  className="rounded-xl p-4 text-xs"
                  style={{ backgroundColor: 'var(--bg-raised)', color: 'var(--text-muted)' }}
                >
                  {t('settings.channels.noChats')}
                </div>
              ) : (
                config.telegram.chats.map((chat) => (
                  <div
                    key={chat.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    <div>
                      <div className="font-bold">{chat.name}</div>
                      <div className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--text-muted)' }}>
                        ID: {chat.id}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canManage}
                          checked={chat.alerts.quota}
                          onChange={(e) => void handleUpdateChat(chat.id, { quota: e.target.checked })}
                          className="accent-[var(--brand-accent)]"
                        />
                        <span>{t('settings.channels.quotaAlerts')}</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canManage}
                          checked={chat.alerts.renewal}
                          onChange={(e) => void handleUpdateChat(chat.id, { renewal: e.target.checked })}
                          className="accent-[var(--brand-accent)]"
                        />
                        <span>{t('settings.channels.renewalAlerts')}</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canManage}
                          checked={chat.dailyReport}
                          onChange={(e) =>
                            void handleUpdateChat(chat.id, { dailyReport: e.target.checked })
                          }
                          className="accent-[var(--brand-accent)]"
                        />
                        <span>{t('settings.channels.dailyReport')}</span>
                      </label>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            disabled={testingKey === `tg:${chat.id}`}
                            onClick={() =>
                              void handleSendTest(`tg:${chat.id}`, {
                                kind: 'telegram',
                                chatId: chat.id,
                              })
                            }
                            className="rounded-lg px-2.5 py-1 font-semibold cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-card)',
                              border: '1px solid var(--border-default)',
                            }}
                          >
                            {t('settings.channels.sendTest')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleUpdateChat(chat.id, { remove: true })}
                            className="rounded p-1.5 cursor-pointer"
                            style={{
                              backgroundColor: 'var(--status-danger-bg)',
                              color: 'var(--status-danger)',
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 2: EMAIL (SMTP) */}
        {tab === 'email' && (
          <div className="space-y-5">
            <form onSubmit={handleSaveEmail} className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="md:col-span-3 flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canManage}
                  checked={smtpEnabled}
                  onChange={(e) => setSmtpEnabled(e.target.checked)}
                  className="h-4 w-4 accent-[var(--brand-accent)]"
                />
                <span>{t('settings.channels.smtpEnabled')}</span>
              </label>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.smtpHost')}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={!canManage}
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="smtp.gmail.com"
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.smtpPort')}
                </label>
                <input
                  type="number"
                  dir="ltr"
                  disabled={!canManage}
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(Number(e.target.value))}
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.smtpSecurity')}
                </label>
                <select
                  disabled={!canManage}
                  value={smtpSecurity}
                  onChange={(e) => setSmtpSecurity(e.target.value as SmtpSecurity)}
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="tls">TLS (465)</option>
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="none">None (Local Relay)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.smtpUsername')}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={!canManage}
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.smtpPassword')}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  disabled={!canManage}
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  placeholder={
                    config.secretsSet.includes('email.password') ? '•••••••• (saved)' : 'App password'
                  }
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold">
                  {t('settings.channels.smtpFrom')}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={!canManage}
                  value={smtpFrom}
                  onChange={(e) => setSmtpFrom(e.target.value)}
                  placeholder="Klue Portal <alerts@company.com>"
                  className="w-full rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              {canManage && (
                <div className="md:col-span-3 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingEmail}
                    className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--brand-primary)',
                      color: 'var(--brand-primary-fg)',
                    }}
                  >
                    {savingEmail && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t('settings.channels.saveEmail')}
                  </button>
                </div>
              )}
            </form>

            {/* Email Destinations */}
            <div className="space-y-3">
              <div className="text-xs font-semibold">{t('settings.channels.destinations')}</div>
              {config.email.destinations.map((dest) => (
                <div
                  key={dest.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <div>
                    <div className="font-bold">{dest.name}</div>
                    <div className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--text-muted)' }}>
                      {dest.to.join(', ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={dest.alerts.quota}
                        onChange={(e) =>
                          void handleUpdateEmailDest(dest.id, { quota: e.target.checked })
                        }
                        className="accent-[var(--brand-accent)]"
                      />
                      <span>{t('settings.channels.quotaAlerts')}</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={dest.alerts.renewal}
                        onChange={(e) =>
                          void handleUpdateEmailDest(dest.id, { renewal: e.target.checked })
                        }
                        className="accent-[var(--brand-accent)]"
                      />
                      <span>{t('settings.channels.renewalAlerts')}</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={dest.dailyReport}
                        onChange={(e) =>
                          void handleUpdateEmailDest(dest.id, { dailyReport: e.target.checked })
                        }
                        className="accent-[var(--brand-accent)]"
                      />
                      <span>{t('settings.channels.dailyReport')}</span>
                    </label>
                    {canManage && (
                      <>
                        <button
                          type="button"
                          disabled={testingKey === `email:${dest.id}`}
                          onClick={() =>
                            void handleSendTest(`email:${dest.id}`, {
                              kind: 'email',
                              destinationId: dest.id,
                            })
                          }
                          className="rounded-lg px-2.5 py-1 font-semibold cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          {t('settings.channels.sendTest')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdateEmailDest(dest.id, { remove: true })}
                          className="rounded p-1.5 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--status-danger-bg)',
                            color: 'var(--status-danger)',
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}

              {canManage && (
                <form
                  onSubmit={handleAddEmailDest}
                  className="grid grid-cols-1 gap-2.5 rounded-xl p-3.5 sm:grid-cols-3"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <input
                    type="text"
                    value={destName}
                    onChange={(e) => setDestName(e.target.value)}
                    placeholder={t('settings.channels.destName')}
                    className="rounded-lg px-3 py-2 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={destTo}
                    onChange={(e) => setDestTo(e.target.value)}
                    placeholder={t('settings.channels.destRecipients')}
                    className="rounded-lg px-3 py-2 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--brand-accent)',
                      color: 'var(--brand-accent-fg)',
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('settings.channels.addDestination')}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: WEBHOOKS */}
        {tab === 'webhooks' && (
          <div className="space-y-4">
            {config.webhooks.length === 0 ? (
              <div
                className="rounded-xl p-4 text-xs"
                style={{ backgroundColor: 'var(--bg-raised)', color: 'var(--text-muted)' }}
              >
                {t('settings.channels.noWebhooks')}
              </div>
            ) : (
              config.webhooks.map((hook) => (
                <div
                  key={hook.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <div>
                    <div className="font-bold">{hook.name}</div>
                    <div className="uppercase text-[11px]" style={{ color: 'var(--brand-accent)' }}>
                      {hook.kind.replace('_', ' ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={hook.alerts.quota}
                        onChange={(e) =>
                          void handleUpdateWebhook(hook.id, { quota: e.target.checked })
                        }
                        className="accent-[var(--brand-accent)]"
                      />
                      <span>{t('settings.channels.quotaAlerts')}</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={hook.alerts.renewal}
                        onChange={(e) =>
                          void handleUpdateWebhook(hook.id, { renewal: e.target.checked })
                        }
                        className="accent-[var(--brand-accent)]"
                      />
                      <span>{t('settings.channels.renewalAlerts')}</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={hook.dailyReport}
                        onChange={(e) =>
                          void handleUpdateWebhook(hook.id, { dailyReport: e.target.checked })
                        }
                        className="accent-[var(--brand-accent)]"
                      />
                      <span>{t('settings.channels.dailyReport')}</span>
                    </label>
                    {canManage && (
                      <>
                        <button
                          type="button"
                          disabled={testingKey === `hook:${hook.id}`}
                          onClick={() =>
                            void handleSendTest(`hook:${hook.id}`, {
                              kind: 'webhook',
                              webhookId: hook.id,
                            })
                          }
                          className="rounded-lg px-2.5 py-1 font-semibold cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          {t('settings.channels.sendTest')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdateWebhook(hook.id, { remove: true })}
                          className="rounded p-1.5 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--status-danger-bg)',
                            color: 'var(--status-danger)',
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}

            {canManage && (
              <form
                onSubmit={handleAddWebhook}
                className="grid grid-cols-1 gap-2.5 rounded-xl p-4 md:grid-cols-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <input
                  type="text"
                  required
                  value={hookName}
                  onChange={(e) => setHookName(e.target.value)}
                  placeholder={t('settings.channels.webhookName')}
                  className="rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <select
                  value={hookKind}
                  onChange={(e) => setHookKind(e.target.value as WebhookKind)}
                  className="rounded-lg px-3 py-2 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="discord">Discord</option>
                  <option value="slack">Slack</option>
                  <option value="google_chat">Google Chat</option>
                  <option value="teams">Microsoft Teams</option>
                  <option value="ntfy">ntfy</option>
                  <option value="json">Generic JSON (HMAC)</option>
                </select>
                <input
                  type="url"
                  required
                  dir="ltr"
                  value={hookUrl}
                  onChange={(e) => setHookUrl(e.target.value)}
                  placeholder={t('settings.channels.webhookUrl')}
                  className="rounded-lg px-3 py-2 text-xs outline-none md:col-span-2"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                {hookKind === 'json' && (
                  <input
                    type="password"
                    dir="ltr"
                    value={hookSigning}
                    onChange={(e) => setHookSigning(e.target.value)}
                    placeholder={t('settings.channels.webhookSigning')}
                    className="rounded-lg px-3 py-2 text-xs outline-none md:col-span-3"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                )}
                <button
                  type="submit"
                  disabled={addingHook}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer ${
                    hookKind === 'json' ? '' : 'md:col-span-4 md:justify-self-end'
                  }`}
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('settings.channels.addWebhook')}
                </button>
              </form>
            )}
          </div>
        )}
      </section>

      {/* Data Backup & Restore Card */}
      {canManage && !hideBackup && (
        <section
          className="rounded-2xl p-5 sm:p-6 space-y-4"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                style={{
                  backgroundColor: 'var(--brand-accent-subtle)',
                  color: 'var(--brand-accent)',
                }}
              >
                <Database className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold">{t('settings.backup.title')}</h3>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.backup.subtitle')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void api.exportBackup()}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <Download className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                {t('settings.backup.exportBtn')}
              </button>

              <label
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--brand-primary)',
                  color: 'var(--brand-primary-fg)',
                }}
              >
                <Upload className="h-4 w-4" />
                {t('settings.backup.importBtn')}
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={handleImportFile}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {backupMsg && (
            <div
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: backupMsg.ok ? 'var(--status-ok-bg)' : 'var(--status-danger-bg)',
                color: backupMsg.ok ? 'var(--status-ok)' : 'var(--status-danger)',
              }}
            >
              {backupMsg.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{backupMsg.text}</span>
            </div>
          )}
        </section>
      )}
    </>
  );
}
