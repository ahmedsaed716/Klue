import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Clock, Loader2, ShieldAlert } from 'lucide-react';
import type { CaptchaChallenge } from '../../../shared/types';
import { api } from '../../lib/api';

interface CaptchaModalProps {
  challenge: CaptchaChallenge | null;
  onResolved: (id: string) => void;
}

export function CaptchaModal({ challenge, onResolved }: CaptchaModalProps) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(180);

  useEffect(() => {
    if (!challenge) return;
    setCode('');
    setError(null);
    const received = Date.parse(challenge.receivedAt) || Date.now();
    const update = () => {
      const elapsed = Math.floor((Date.now() - received) / 1000);
      const rem = Math.max(0, 180 - elapsed);
      setSecondsLeft(rem);
      if (rem === 0) {
        onResolved(challenge.id);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [challenge, onResolved]);

  if (!challenge) return null;

  const imgSrc = challenge.image.startsWith('data:')
    ? challenge.image
    : `data:image/jpeg;base64,${challenge.image}`;

  const submitAnswer = async (value: string | null) => {
    setSubmitting(true);
    setError(null);
    try {
      await api.submitCaptcha(challenge.id, value);
      onResolved(challenge.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit captcha');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    void submitAnswer(code.trim());
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div
        className="w-full max-w-md rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-strong)',
        }}
      >
        <div
          className="flex items-center justify-between px-5 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--status-warn-bg)',
                color: 'var(--status-warn)',
              }}
            >
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold">{t('modals.captcha.title')}</h2>
              <div
                className="flex items-center gap-1 text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                <Clock className="h-3 w-3" />
                <span>{t('modals.captcha.expiresIn', { seconds: secondsLeft })}</span>
              </div>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t('modals.captcha.subtitle')}
          </p>

          <div
            className="flex items-center justify-center rounded-xl p-4"
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--border-default)',
            }}
          >
            <img
              src={imgSrc}
              alt="WE Captcha"
              className="max-h-24 w-auto rounded object-contain select-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('modals.captcha.codeLabel')}
            </label>
            <input
              type="text"
              autoFocus
              required
              dir="ltr"
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t('modals.captcha.codePlaceholder')}
              className="w-full rounded-lg px-3 py-2.5 text-center font-mono text-lg tracking-widest outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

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

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitAnswer(null)}
              className="rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
            >
              {t('modals.captcha.skip')}
            </button>
            <button
              type="submit"
              disabled={submitting || !code.trim()}
              className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-60 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {submitting ? t('modals.captcha.submitting') : t('modals.captcha.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
