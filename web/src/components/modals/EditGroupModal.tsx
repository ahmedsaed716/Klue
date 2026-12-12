import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, X } from 'lucide-react';
import type { LineGroup } from '../../../shared/types';

interface EditGroupModalProps {
  mode: 'create' | 'edit' | null;
  group: LineGroup | null;
  saving: boolean;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function EditGroupModal({
  mode,
  group,
  saving,
  onClose,
  onSave,
  onDelete,
}: EditGroupModalProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');

  useEffect(() => {
    if (mode === 'edit' && group) {
      setName(group.name);
    } else if (mode === 'create') {
      setName('');
    }
  }, [mode, group]);

  if (!mode) return null;

  const isEdit = mode === 'edit' && group !== null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    await onSave(name.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between px-6 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <div
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--brand-accent)' }}
            >
              {t('groups.homeLabel')}
            </div>
            <h2 className="mt-0.5 text-lg font-extrabold tracking-tight">
              {isEdit ? t('groups.editGroup') : t('groups.createTab')}
            </h2>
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

        {/* Body */}
        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-4 px-6 py-5">
            <div>
              <label
                className="mb-1.5 block text-xs font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('groups.groupNameLabel')}
              </label>
              <input
                type="text"
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('groups.groupNamePlaceholder')}
                className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            {isEdit && group && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 pt-3 text-xs"
                style={{ borderTop: '1px solid var(--border-default)' }}
              >
                <span style={{ color: 'var(--text-muted)' }}>{t('groups.deleteGroupNote')}</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void onDelete(group.id)}
                  className="font-semibold transition hover:underline cursor-pointer disabled:opacity-50"
                  style={{ color: 'var(--status-danger)' }}
                >
                  {t('groups.deleteTab')}
                </button>
              </div>
            )}
          </div>

          {/* Footer */}
          <div
            className="flex items-center justify-end gap-2 px-6 py-4"
            style={{ borderTop: '1px solid var(--border-default)' }}
          >
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-4 py-2 text-xs font-semibold transition hover:opacity-90 cursor-pointer"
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
              disabled={saving || !name.trim()}
              className="inline-flex items-center gap-2 rounded-xl px-5 py-2 text-xs font-bold shadow-xs transition hover:opacity-90 disabled:opacity-50 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isEdit ? t('modals.save') : t('groups.createTab')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
