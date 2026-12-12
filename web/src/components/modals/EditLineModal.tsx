import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, X } from 'lucide-react';
import type { NormalizedLine, RefreshEvery } from '../../../shared/types';
import { api } from '../../lib/api';
import { useTheme } from '../../context/ThemeContext';

interface EditLineModalProps {
  line: NormalizedLine | null;
  defaultRefresh: RefreshEvery;
  onClose: () => void;
  onSaved: () => void;
}

export function EditLineModal({
  line,
  defaultRefresh,
  onClose,
  onSaved,
}: EditLineModalProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const [nickname, setNickname] = useState('');
  const [refresh, setRefresh] = useState<RefreshEvery | ''>('');
  const [mainBundle, setMainBundle] = useState('');
  const [reminderOn, setReminderOn] = useState(true);
  const [archived, setArchived] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (line) {
      setNickname(line.nickname ?? '');
      setRefresh(line.refreshInterval ?? '');
      setMainBundle(line.mainBundleKey ?? '');
      setReminderOn(line.alerts.renewal.enabled);
      setArchived(line.archived);
      setError(null);
    }
  }, [line]);

  if (!line) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.updateLine(line.id, {
        nickname: nickname.trim(),
        refresh: refresh === '' ? null : refresh,
        mainBundle: mainBundle === '' ? null : mainBundle,
        reminderOn,
        archived,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save line changes');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
      <div
        className="w-full max-w-md rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div
          className="flex items-center justify-between px-5 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <h2 className="text-base font-bold">{t('modals.editLine.title')}</h2>
            <p className="mt-0.5 font-mono text-xs" dir="ltr" style={{ color: 'var(--text-muted)' }}>
              {line.prettyNumber}
            </p>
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

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('modals.editLine.nickname')}
            </label>
            <input
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder={t('modals.editLine.nicknamePlaceholder')}
              className="w-full rounded-lg px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('modals.editLine.refreshInterval')}
            </label>
            <select
              value={refresh}
              onChange={(e) => setRefresh(e.target.value as RefreshEvery | '')}
              className="w-full rounded-lg px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">
                {t('modals.editLine.refreshDefault', { value: defaultRefresh })}
              </option>
              <option value="15m">{t('settings.preferences.interval15m')}</option>
              <option value="1h">{t('settings.preferences.interval1h')}</option>
              <option value="3h">{t('settings.preferences.interval3h')}</option>
              <option value="6h">{t('settings.preferences.interval6h')}</option>
            </select>
          </div>

          {line.bundles.length > 1 && (
            <div>
              <label className="mb-1 block text-xs font-semibold">
                {t('modals.editLine.mainBundle')}
              </label>
              <select
                value={mainBundle}
                onChange={(e) => setMainBundle(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">{t('modals.editLine.mainBundleAuto')}</option>
                {line.bundles.map((b) => (
                  <option key={b.key} value={b.key}>
                    {lang === 'ar' && b.nameAr ? b.nameAr : b.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={reminderOn}
              onChange={(e) => setReminderOn(e.target.checked)}
              className="h-4 w-4 rounded accent-[var(--brand-accent)]"
            />
            <span>{t('modals.editLine.renewalReminder')}</span>
          </label>

          <label className="flex items-center gap-2.5 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
              className="h-4 w-4 rounded accent-[var(--brand-accent)]"
            />
            <span>{t('modals.editLine.archived')}</span>
          </label>

          {error && (
            <div
              className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger)',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
            >
              {t('modals.cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-60 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {saving ? t('modals.saving') : t('modals.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
