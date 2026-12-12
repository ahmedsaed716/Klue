import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Crown,
  Eye,
  EyeOff,
  Home,
  Loader2,
  Lock,
  PhoneCall,
  Plus,
  Router,
  Smartphone,
  Sparkles,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import type { AddLinePayload, Carrier, DiscoveredLine, LineType } from '../../../shared/types';
import { api } from '../../lib/api';
import { CarrierLogo } from '../CarrierLogo';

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

type WizardStep = 1 | 2 | 3 | 4;

export function AddLineModal({ open, onClose, onAdded }: AddLineModalProps) {
  const { t } = useTranslation();
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<WizardStep>(1);
  const [carrier, setCarrier] = useState<AddLinePayload['carrier']>('we');
  const [lineType, setLineType] = useState<LineType>('landline');
  const [isOneHome, setIsOneHome] = useState(false);
  const [number, setNumber] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 4 Finish + Linked-line discovery state
  const [addedNumber, setAddedNumber] = useState('');
  const [discovered, setDiscovered] = useState<DiscoveredLine[]>([]);
  const [savedPassword, setSavedPassword] = useState('');
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [addedKeys, setAddedKeys] = useState<Record<string, boolean>>({});

  // Inline "Import from a file" (.klue / .json) state
  const [pendingImportPayload, setPendingImportPayload] = useState<unknown | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importingFile, setImportingFile] = useState(false);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  if (!open) return null;

  const resetAndClose = () => {
    setStep(1);
    setCarrier('we');
    setLineType('landline');
    setIsOneHome(false);
    setNumber('');
    setPassword('');
    setNickname('');
    setShowPassword(false);
    setError(null);
    setAddedNumber('');
    setDiscovered([]);
    setSavedPassword('');
    setAddingKey(null);
    setAddedKeys({});
    setPendingImportPayload(null);
    setImportPassphrase('');
    setImportSuccess(null);
    onClose();
  };

  const handlePickCarrier = (picked: AddLinePayload['carrier']) => {
    setCarrier(picked);
    const allowed = CARRIER_LINE_TYPES[picked];
    setLineType(allowed[0]);
    setIsOneHome(false);
    setError(null);
    // Vodafone only has Mobile, so jump straight to Step 3 (Sign in)
    if (allowed.length === 1) {
      setStep(3);
    } else {
      setStep(2);
    }
  };

  const handlePickLineType = (lt: LineType, oneHome = false) => {
    setLineType(lt);
    setIsOneHome(oneHome);
    setError(null);
    setStep(3);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const trimmedNumber = number.trim();
    const rawPassword = password;
    try {
      await api.addLine({
        carrier,
        lineType,
        number: trimmedNumber,
        password: rawPassword,
        nickname: nickname.trim() || undefined,
      });
      setAddedNumber(trimmedNumber);
      onAdded();

      // If OneHome was selected, also add the linked Ardy voice landline on the same account
      if (carrier === 'we' && isOneHome) {
        try {
          await api.addLine({
            carrier: 'we',
            lineType: 'voice',
            number: trimmedNumber,
            password: rawPassword,
            nickname: nickname.trim() ? `${nickname.trim()} (Ardy)` : undefined,
          });
          onAdded();
        } catch {
          // If Ardy isn't active on this login, fall through to sibling discovery cleanly
        }
      }

      // Auto-discover sibling lines on the same WE or Orange account
      if (carrier === 'we' || carrier === 'orange') {
        try {
          const { discovered: found } = await api.discoverLines({
            carrier,
            lineType,
            number: trimmedNumber,
            password: rawPassword,
          });
          const pending = found.filter((d) => !d.alreadyAdded);
          setSavedPassword(rawPassword);
          setDiscovered(pending);
        } catch {
          setDiscovered([]);
        }
      } else {
        setDiscovered([]);
      }

      setNumber('');
      setPassword('');
      setNickname('');
      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify and add line');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddDiscovered = async (item: DiscoveredLine) => {
    const key = `${item.carrier}:${item.lineType}:${item.number}`;
    setAddingKey(key);
    setError(null);
    try {
      await api.addLine({
        carrier: item.carrier,
        lineType: item.lineType,
        number: item.number,
        password: savedPassword,
      });
      setAddedKeys((prev) => ({ ...prev, [key]: true }));
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add discovered line');
    } finally {
      setAddingKey(null);
    }
  };

  const runImport = async (parsed: unknown, passphrase?: string) => {
    setImportingFile(true);
    setError(null);
    try {
      const res = await api.importBackup(parsed, passphrase);
      setPendingImportPayload(null);
      setImportPassphrase('');
      setImportSuccess(
        t('settings.backup.importedMsg', {
          importedLines: res.importedLines,
          mergedLines: res.mergedLines,
          importedGroups: res.importedGroups,
        }),
      );
      onAdded();
      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import export file');
    } finally {
      setImportingFile(false);
    }
  };

  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { seal?: unknown; lines?: Array<{ password?: string }> };
      const hasSealedPasswords =
        Boolean(parsed?.seal) &&
        Array.isArray(parsed?.lines) &&
        parsed.lines.some((l) => Boolean(l?.password));
      if (hasSealedPasswords) {
        setPendingImportPayload(parsed);
        setImportPassphrase('');
        return;
      }
      await runImport(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid .klue or JSON export file');
    }
  };

  const portalAppName =
    carrier === 'we'
      ? 'My WE'
      : carrier === 'vodafone'
        ? 'Ana Vodafone'
        : 'My Orange';

  const stepTitle = pendingImportPayload
    ? t('settings.data.unlockTitle')
    : step === 1
      ? t('modals.addLine.step1Title')
      : step === 2
        ? t('modals.addLine.step2Title')
        : step === 3
          ? t('modals.addLine.step3PortalTitle', { portal: portalAppName })
          : t('modals.addLine.step4Title');

  const stepsMeta: Array<{ num: WizardStep; label: string }> = [
    { num: 1, label: t('modals.addLine.stepCarrier') },
    { num: 2, label: t('modals.addLine.stepLine') },
    { num: 3, label: t('modals.addLine.stepSignIn') },
    { num: 4, label: t('modals.addLine.stepFinish') },
  ];

  const carrierCards: Array<{
    id: Carrier;
    title: string;
    subtitle: string;
    disabled?: boolean;
  }> = [
    {
      id: 'we',
      title: t('carriers.we'),
      subtitle: t('modals.addLine.carrierDescWe'),
    },
    {
      id: 'vodafone',
      title: t('carriers.vodafone'),
      subtitle: t('modals.addLine.carrierDescVodafone'),
    },
    {
      id: 'orange',
      title: t('carriers.orange'),
      subtitle: t('modals.addLine.carrierDescOrange'),
    },
    {
      id: 'etisalat',
      title: 'e&',
      subtitle: t('modals.addLine.comingSoon'),
      disabled: true,
    },
  ];

  const allowedLineTypes = CARRIER_LINE_TYPES[carrier];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        {/* Header matching Klue "NEW NUMBER / Which carrier is it?" */}
        <div
          className="flex items-start justify-between px-6 py-5"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <div
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--brand-accent)' }}
            >
              {t('modals.addLine.kicker')}
              {step >= 2 && !pendingImportPayload ? ` · ${t(`carriers.${carrier}`)}` : ''}
            </div>
            <h2 className="mt-0.5 text-xl font-extrabold tracking-tight">{stepTitle}</h2>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            disabled={submitting || importingFile}
            className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 4-Step Progress Indicator (1 Carrier — 2 Line — 3 Sign in — 4 Finish) */}
        {!pendingImportPayload && (
          <div className="flex items-center justify-between gap-2 px-6 pt-5 pb-2">
            {stepsMeta.map((s, idx) => {
              const active = step === s.num;
              const done = step > s.num;
              return (
                <React.Fragment key={s.num}>
                  <button
                    type="button"
                    disabled={s.num >= step || submitting}
                    onClick={() => {
                      if (s.num < step) {
                        if (s.num === 2 && allowedLineTypes.length === 1) {
                          setStep(1);
                        } else {
                          setStep(s.num);
                        }
                      }
                    }}
                    className="flex items-center gap-2 text-xs font-semibold transition disabled:cursor-default cursor-pointer"
                    style={{
                      color: active || done ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                      style={{
                        backgroundColor:
                          active || done ? 'var(--brand-primary)' : 'transparent',
                        color:
                          active || done ? 'var(--brand-primary-fg)' : 'var(--text-muted)',
                        border: `1.5px solid ${
                          active || done ? 'var(--brand-primary)' : 'var(--border-strong)'
                        }`,
                      }}
                    >
                      {done ? <Check className="h-3.5 w-3.5" /> : s.num}
                    </span>
                    <span className="hidden sm:inline">{s.label}</span>
                  </button>
                  {idx < stepsMeta.length - 1 && (
                    <div
                      className="h-px flex-1"
                      style={{
                        backgroundColor: done ? 'var(--brand-primary)' : 'var(--border-default)',
                      }}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="p-6">
          {/* Sealed .klue Passphrase Prompt (triggered by "Import from a file") */}
          {Boolean(pendingImportPayload) ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runImport(pendingImportPayload, importPassphrase);
              }}
              className="space-y-4"
            >
              <div className="flex items-start gap-2.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                <Lock className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--brand-accent)' }} />
                <span>{t('settings.data.unlockBody')}</span>
              </div>
              <input
                type="password"
                required
                autoFocus
                value={importPassphrase}
                onChange={(e) => setImportPassphrase(e.target.value)}
                placeholder={t('settings.data.unlockPlaceholder')}
                className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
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
                  onClick={() => {
                    setPendingImportPayload(null);
                    setError(null);
                  }}
                  className="rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('modals.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={importingFile}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {importingFile && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('settings.data.unlockBtn')}
                </button>
              </div>
            </form>
          ) : step === 1 ? (
            /* ── STEP 1: Carrier 2x2 Cards (matching Screenshot) ─────────────── */
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {carrierCards.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={c.disabled}
                    onClick={() =>
                      !c.disabled && handlePickCarrier(c.id as AddLinePayload['carrier'])
                    }
                    className="flex flex-col items-start rounded-2xl p-4 text-start transition hover:shadow-md disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-raised)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    <CarrierLogo carrier={c.id} size="lg" />
                    <div className="mt-3 text-base font-bold">{c.title}</div>
                    <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {c.subtitle}
                    </p>
                  </button>
                ))}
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
            </div>
          ) : step === 2 ? (
            /* ── STEP 2: 2-Column Line Type Cards (matching Klue WE/Orange UI) ── */
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {carrier === 'we'
                ? (
                    [
                      {
                        key: 'we-home',
                        title: t('lineTypes.landline'),
                        desc: t('modals.addLine.weHomeDesc'),
                        icon: <Router className="h-5 w-5" />,
                        onClick: () => handlePickLineType('landline', false),
                      },
                      {
                        key: 'we-onehome',
                        title: t('modals.addLine.oneHomeTitle'),
                        desc: t('modals.addLine.oneHomeDesc'),
                        icon: <Home className="h-5 w-5" />,
                        onClick: () => handlePickLineType('landline', true),
                      },
                      {
                        key: 'we-ardy',
                        title: t('modals.addLine.ardyTitle'),
                        desc: t('modals.addLine.ardyDesc'),
                        icon: <PhoneCall className="h-5 w-5" />,
                        onClick: () => handlePickLineType('voice', false),
                      },
                      {
                        key: 'we-mobile',
                        title: t('modals.addLine.weMobileTitle'),
                        desc: t('modals.addLine.weMobileDesc'),
                        icon: <Smartphone className="h-5 w-5" />,
                        onClick: () => handlePickLineType('mobile', false),
                      },
                      {
                        key: 'we-air',
                        title: 'WE Air',
                        desc: t('modals.addLine.weAirDesc'),
                        icon: <Wifi className="h-5 w-5" />,
                        soon: true,
                      },
                      {
                        key: 'we-gold',
                        title: 'WE Gold',
                        desc: t('modals.addLine.weGoldDesc'),
                        icon: <Crown className="h-5 w-5" />,
                        soon: true,
                      },
                    ] as Array<{
                      key: string;
                      title: string;
                      desc: string;
                      icon: React.ReactNode;
                      onClick?: () => void;
                      soon?: boolean;
                    }>
                  ).map((card) => (
                    <button
                      key={card.key}
                      type="button"
                      disabled={card.soon}
                      onClick={card.onClick}
                      className="flex items-start gap-3.5 rounded-2xl p-4 text-start transition hover:shadow-sm disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-raised)',
                        border: '1px solid var(--border-default)',
                      }}
                    >
                      <div
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                        style={{
                          backgroundColor: card.soon
                            ? 'var(--bg-hover)'
                            : 'var(--brand-primary-subtle)',
                          color: card.soon ? 'var(--text-muted)' : 'var(--brand-accent)',
                        }}
                      >
                        {card.icon}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold">{card.title}</span>
                          {card.soon && (
                            <span
                              className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor: 'var(--bg-card)',
                                border: '1px solid var(--border-default)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {t('modals.addLine.soonBadge')}
                            </span>
                          )}
                        </div>
                        <p
                          className="mt-0.5 text-xs leading-relaxed"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {card.desc}
                        </p>
                      </div>
                    </button>
                  ))
                : allowedLineTypes.map((lt) => {
                    const Icon = lt === 'mobile' ? Smartphone : Router;
                    return (
                      <button
                        key={lt}
                        type="button"
                        onClick={() => handlePickLineType(lt, false)}
                        className="flex items-start gap-3.5 rounded-2xl p-4 text-start transition hover:shadow-sm cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-raised)',
                          border: '1px solid var(--border-default)',
                        }}
                      >
                        <div
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                          style={{
                            backgroundColor: 'var(--brand-primary-subtle)',
                            color: 'var(--brand-accent)',
                          }}
                        >
                          <Icon className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold">{t(`lineTypes.${lt}`)}</div>
                          <p
                            className="mt-0.5 text-xs leading-relaxed"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {t(`modals.addLine.lineDesc_${lt}`)}
                          </p>
                        </div>
                      </button>
                    );
                  })}
            </div>
          ) : step === 3 ? (
            /* ── STEP 3: Centered Portal Sign In Form (My WE / Ana Vodafone / My Orange) ── */
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Centered Carrier Logo + Portal Name + Line Type */}
              <div className="flex flex-col items-center py-2 text-center">
                <CarrierLogo carrier={carrier} size="lg" />
                <div className="mt-2.5 text-lg font-extrabold tracking-tight">
                  {portalAppName}
                </div>
                <div className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(`carriers.${carrier}`)} ·{' '}
                  {carrier === 'we' && isOneHome
                    ? t('modals.addLine.oneHomeTitle')
                    : t(`lineTypes.${lineType}`)}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {carrier === 'we' && lineType !== 'mobile'
                    ? t('modals.addLine.landlineNumberLabel')
                    : t('modals.addLine.mobileNumberLabel')}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  dir="ltr"
                  value={number}
                  onChange={(e) => setNumber(e.target.value)}
                  placeholder={
                    carrier === 'we' && lineType !== 'mobile'
                      ? '02 2345 6789'
                      : '010 1234 5678'
                  }
                  className="w-full rounded-xl px-4 py-2.5 text-sm outline-none transition focus:ring-2"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1.5px solid var(--brand-primary)',
                    color: 'var(--text-primary)',
                  }}
                />
                <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {carrier === 'we' && lineType !== 'mobile'
                    ? t('modals.addLine.numberHelpWeLandline', { portal: portalAppName })
                    : carrier === 'orange' && lineType === 'landline'
                      ? t('modals.addLine.hintOrangeDsl')
                      : t('modals.addLine.numberHelpMobile', { portal: portalAppName })}
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('modals.addLine.accountPasswordLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('modals.addLine.passwordPlaceholder')}
                    className="w-full rounded-xl px-4 py-2.5 text-sm outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('modals.addLine.passwordHelpPortal', { portal: portalAppName })}
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('modals.addLine.nickname')}
                </label>
                <input
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder={t('modals.addLine.nicknamePlaceholder')}
                  className="w-full rounded-xl px-4 py-2 text-sm outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              {error && (
                <div
                  className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger)',
                  }}
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div
                className="flex items-center justify-between pt-4"
                style={{ borderTop: '1px solid var(--border-default)' }}
              >
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setStep(allowedLineTypes.length === 1 ? 1 : 2)}
                  className="rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-raised)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {t('modals.addLine.back')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex min-w-[132px] items-center justify-center gap-2 rounded-xl px-6 py-2.5 text-xs font-bold transition disabled:opacity-60 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {submitting ? t('modals.addLine.verifying') : t('modals.addLine.signInBtn')}
                </button>
              </div>
            </form>
          ) : (
            /* ── STEP 4: Finish + Linked-Line Auto-Discovery ─────────────────── */
            <div className="space-y-4">
              <div
                className="flex items-center gap-3 rounded-xl px-4 py-3.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--status-ok-bg)',
                  color: 'var(--status-ok)',
                }}
              >
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>
                  {importSuccess ||
                    t('modals.addLine.addedSuccess', {
                      number: addedNumber,
                    })}
                </span>
              </div>

              {discovered.length > 0 && (
                <div className="space-y-2.5">
                  <div>
                    <div className="text-xs font-bold">{t('discover.title')}</div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('discover.subtitle')}
                    </p>
                  </div>
                  <div className="max-h-60 space-y-2 overflow-y-auto">
                    {discovered.map((item) => {
                      const key = `${item.carrier}:${item.lineType}:${item.number}`;
                      const isAdded = Boolean(addedKeys[key]);
                      const isAdding = addingKey === key;
                      return (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-3 rounded-xl p-3"
                          style={{
                            backgroundColor: 'var(--bg-raised)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <Sparkles
                                className="h-3.5 w-3.5 shrink-0"
                                style={{ color: 'var(--brand-accent)' }}
                              />
                              <span className="font-mono text-sm font-bold" dir="ltr">
                                {item.number}
                              </span>
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  backgroundColor: 'var(--brand-primary-subtle)',
                                  color: 'var(--brand-accent)',
                                }}
                              >
                                {t(`carriers.${item.carrier}`)} · {t(`lineTypes.${item.lineType}`)}
                              </span>
                            </div>
                            {(item.packageName || item.mainSummary) && (
                              <p
                                className="mt-1 truncate text-xs"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {[item.packageName, item.mainSummary].filter(Boolean).join(' · ')}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={isAdded || isAdding}
                            onClick={() => void handleAddDiscovered(item)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition disabled:opacity-70 cursor-pointer"
                            style={{
                              backgroundColor: isAdded
                                ? 'var(--status-ok-bg)'
                                : 'var(--brand-primary)',
                              color: isAdded ? 'var(--status-ok)' : 'var(--brand-primary-fg)',
                            }}
                          >
                            {isAdding ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : isAdded ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            {isAdded ? t('discover.added') : t('discover.addNow')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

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

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={resetAndClose}
                  className="rounded-xl px-5 py-2 text-xs font-bold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {t('discover.done')}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer matching Klue ("Import from a file" on left, "Cancel" on right) */}
        {!pendingImportPayload && (step === 1 || step === 2) && (
          <div
            className="flex items-center justify-between px-6 py-4"
            style={{ borderTop: '1px solid var(--border-default)' }}
          >
            {step === 1 ? (
              <>
                <button
                  type="button"
                  disabled={importingFile}
                  onClick={() => importInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 text-xs font-bold transition hover:underline cursor-pointer"
                  style={{ color: 'var(--brand-accent)' }}
                >
                  {importingFile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  {t('modals.addLine.importFromFile')}
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".klue,application/json,.json"
                  onChange={handleFileChosen}
                  className="hidden"
                />
              </>
            ) : (
              <button
                type="button"
                onClick={() => setStep(1)}
                className="rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {t('modals.addLine.back')}
              </button>
            )}

            <button
              type="button"
              onClick={resetAndClose}
              className="rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
            >
              {t('modals.cancel')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
