import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Eye, EyeOff, Info, Loader2, X } from 'lucide-react';
import type { AddLinePayload, LineType } from '../../../shared/types';
import { api } from '../../lib/api';

const CARRIER_LINE_TYPES: Record<AddLinePayload['carrier'], LineType[]> = {
  we: ['landline', 'mobile', 'voice'],
  vodafone: ['mobile'],
  orange: ['mobile', 'landline'],
};

interface AddLineModalProps {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}

export function AddLineModal({ open, onClose, onAdded }: AddLineModalProps) {
  const { t } = useTranslation();
  const [carrier, setCarrier] = useState<AddLinePayload['carrier']>('we');
  const [lineType, setLineType] = useState<LineType>('landline');
  const [number, setNumber] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const allowedLineTypes = CARRIER_LINE_TYPES[carrier];

  const handleCarrierChange = (next: AddLinePayload['carrier']) => {
    setCarrier(next);
    const allowed = CARRIER_LINE_TYPES[next];
    if (!allowed.includes(lineType)) {
      setLineType(allowed[0]);
    }
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await api.addLine({
        carrier,
        lineType,
        number: number.trim(),
        password,
        nickname: nickname.trim() || undefined,
      });
      setNumber('');
      setPassword('');
      setNickname('');
      onAdded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify and add line');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
      <div
        className="w-full max-w-lg rounded-2xl shadow-2xl"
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
            <h2 className="text-base font-bold">{t('modals.addLine.title')}</h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('modals.addLine.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Carrier Picker */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold">
              {t('modals.addLine.carrier')}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['we', 'vodafone', 'orange'] as const).map((c) => {
                const active = carrier === c;
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => handleCarrierChange(c)}
                    className="rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-raised)',
                      color: active ? 'var(--brand-primary-fg)' : 'var(--text-primary)',
                      border: `1px solid ${active ? 'var(--brand-primary)' : 'var(--border-default)'}`,
                    }}
                  >
                    {t(`carriers.${c}`)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Line Type Picker */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold">
              {t('modals.addLine.lineType')}
            </label>
            <div className="flex flex-wrap gap-2">
              {allowedLineTypes.map((lt) => {
                const active = lineType === lt;
                return (
                  <button
                    key={lt}
                    type="button"
                    onClick={() => setLineType(lt)}
                    className="rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-accent)' : 'var(--bg-raised)',
                      color: active ? 'var(--brand-accent-fg)' : 'var(--text-primary)',
                      border: `1px solid ${active ? 'var(--brand-accent)' : 'var(--border-default)'}`,
                    }}
                  >
                    {t(`lineTypes.${lt}`)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Helpful Carrier Note */}
          {(carrier === 'we' || (carrier === 'orange' && lineType === 'landline')) && (
            <div
              className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--brand-accent-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--brand-accent)' }} />
              <span>
                {carrier === 'orange'
                  ? t('modals.addLine.hintOrangeDsl')
                  : t('modals.addLine.hintWe')}
              </span>
            </div>
          )}

          {/* Phone / Landline Number */}
          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('modals.addLine.number')}
            </label>
            <input
              type="text"
              required
              dir="ltr"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder={
                carrier === 'we'
                  ? t('modals.addLine.numberPlaceholderWe')
                  : t('modals.addLine.numberPlaceholderMobile')
              }
              className="w-full rounded-lg px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {/* Carrier Password */}
          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('modals.addLine.password')}
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('modals.addLine.passwordPlaceholder')}
                className="w-full rounded-lg px-3 py-2 pe-10 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="absolute inset-y-0 end-0 flex items-center px-3 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* Nickname */}
          <div>
            <label className="mb-1 block text-xs font-semibold">
              {t('modals.addLine.nickname')}
            </label>
            <input
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder={t('modals.addLine.nicknamePlaceholder')}
              className="w-full rounded-lg px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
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

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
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
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-60 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {submitting ? t('modals.addLine.verifying') : t('modals.addLine.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
