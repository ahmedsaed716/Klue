import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Globe, KeyRound, Loader2, Moon, Palette, Radio, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

export function LoginPage() {
  const { t } = useTranslation();
  const { authConfig, login, loginWithSsoToken } = useAuth();
  const { brand, toggleBrand, mode, toggleMode, lang, toggleLang } = useTheme();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ssoToken, setSsoToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const standaloneEnabled = authConfig ? authConfig.standaloneEnabled : true;
  const ssoEnabled = authConfig ? authConfig.ssoEnabled : false;

  const handleStandaloneLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.invalidCredentials'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSsoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ssoToken.trim()) return;
    setError(null);
    setSubmitting(true);
    try {
      await loginWithSsoToken(ssoToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid SSO token');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center p-4"
      style={{ backgroundColor: 'var(--bg-page)' }}
    >
      {/* Top Quick Controls */}
      <div className="fixed top-4 end-4 flex items-center gap-2">
        <button
          type="button"
          onClick={toggleBrand}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-card)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-default)',
          }}
        >
          <Palette className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
          {brand === 'odoo' ? t('app.brandOdoo') : t('app.brandParadigm')}
        </button>
        <button
          type="button"
          onClick={toggleLang}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-card)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-default)',
          }}
        >
          <Globe className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
          {lang === 'en' ? 'AR' : 'EN'}
        </button>
        <button
          type="button"
          onClick={toggleMode}
          className="rounded-lg p-1.5 cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-card)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-default)',
          }}
        >
          {mode === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>
      </div>

      {/* Card */}
      <div
        className="w-full max-w-md rounded-2xl p-6 sm:p-8 shadow-xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex flex-col items-center text-center">
          <div
            className="flex h-12 w-12 items-center justify-center rounded-xl shadow-sm"
            style={{
              backgroundColor: 'var(--brand-primary)',
              color: 'var(--brand-primary-fg)',
            }}
          >
            <Radio className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-xl font-bold tracking-tight">{t('auth.loginTitle')}</h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('auth.loginSubtitle')}
          </p>
        </div>

        {error && (
          <div
            className="mt-5 flex items-start gap-2 rounded-lg px-3 py-2.5 text-xs"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger)',
            }}
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {standaloneEnabled ? (
          <form onSubmit={handleStandaloneLogin} className="mt-6 space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold">{t('auth.email')}</label>
              <input
                type="email"
                required
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@klue.local"
                className="w-full rounded-lg px-3 py-2.5 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">{t('auth.password')}</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg px-3 py-2.5 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-semibold transition disabled:opacity-60 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-primary)',
                color: 'var(--brand-primary-fg)',
              }}
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {submitting ? t('auth.signingIn') : t('auth.signIn')}
            </button>
          </form>
        ) : (
          <div
            className="mt-6 rounded-xl p-4 text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-raised)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-default)',
            }}
          >
            {t('auth.ssoOnlyNotice')}
          </div>
        )}

        {ssoEnabled && (
          <form
            onSubmit={handleSsoSubmit}
            className="mt-6 space-y-3 pt-5"
            style={{ borderTop: '1px solid var(--border-default)' }}
          >
            <label
              className="flex items-center gap-1.5 text-xs font-semibold"
              style={{ color: 'var(--text-secondary)' }}
            >
              <KeyRound className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
              {t('auth.ssoTokenLabel')}
            </label>
            <input
              type="password"
              dir="ltr"
              value={ssoToken}
              onChange={(e) => setSsoToken(e.target.value)}
              placeholder={t('auth.ssoTokenPlaceholder')}
              className="w-full rounded-lg px-3 py-2 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              disabled={submitting || !ssoToken.trim()}
              className="w-full rounded-lg py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-accent)',
                color: 'var(--brand-accent-fg)',
              }}
            >
              {t('auth.continueWithSso')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
