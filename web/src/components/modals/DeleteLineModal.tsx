import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import type { NormalizedLine } from '../../../shared/types';
import { api } from '../../lib/api';

interface DeleteLineModalProps {
  line: NormalizedLine | null;
  onClose: () => void;
  onDeleted: () => void;
}

export function DeleteLineModal({ line, onClose, onDeleted }: DeleteLineModalProps) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!line) return null;

  const handleConfirm = async () => {
    setDeleting(true);
    setError(null);
    try {
      await api.deleteLine(line.id);
      onDeleted();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete line');
    } finally {
      setDeleting(false);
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
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5" style={{ color: 'var(--status-danger)' }} />
            <h2 className="text-base font-bold">{t('modals.deleteLine.title')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t('modals.deleteLine.body', {
              name: line.displayName,
              number: line.prettyNumber,
            })}
          </p>

          {error && (
            <div
              className="rounded-lg px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger)',
              }}
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={deleting}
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
              type="button"
              onClick={handleConfirm}
              disabled={deleting}
              className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60 cursor-pointer"
              style={{ backgroundColor: 'var(--status-danger)' }}
            >
              {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {deleting ? t('modals.deleteLine.deleting') : t('modals.deleteLine.confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
