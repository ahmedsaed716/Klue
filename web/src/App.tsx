import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bell, Loader2, ShieldOff } from 'lucide-react';
import type {
  CaptchaChallenge,
  TelecomLinesResponse,
  TelecomStatusResponse,
} from '../shared/types';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { api } from './lib/api';
import { Layout } from './components/Layout';
import { CaptchaModal } from './components/modals/CaptchaModal';
import { DashboardPage } from './pages/DashboardPage';
import { LineDetailPage } from './pages/LineDetailPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { SpeedTestPage } from './pages/SpeedTestPage';
import { SophosPage } from './pages/SophosPage';
import { SettingsPage } from './pages/SettingsPage';
import { LoginPage } from './pages/LoginPage';

function PortalShell() {
  const { t } = useTranslation();
  const { soundEnabled } = useTheme();
  const { user, loading: authLoading, canView, canManage, logout } = useAuth();

  const [linesData, setLinesData] = useState<TelecomLinesResponse | null>(null);
  const [status, setStatus] = useState<TelecomStatusResponse | null>(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [captchas, setCaptchas] = useState<CaptchaChallenge[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [st, ln] = await Promise.all([api.getStatus(), api.getLines()]);
      setStatus(st);
      setLinesData(ln);
    } catch {
      // handled gracefully by banners
    } finally {
      setDataLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user || !canView) return;
    void loadAll();

    const closeSse = api.openEvents((evt) => {
      const type = evt.type;
      if (type === 'rev') {
        void loadAll();
      } else if (type === 'refreshing') {
        const ids = Array.isArray(evt.ids) ? (evt.ids as string[]) : [];
        const all = Boolean(evt.all);
        const set = new Set(ids);
        setLinesData((prev) =>
          prev
            ? {
                ...prev,
                refreshing: ids,
                refreshingAll: all,
                lines: prev.lines.map((l) => ({ ...l, refreshing: set.has(l.id) })),
              }
            : prev,
        );
      } else if (type === 'captcha' && canManage) {
        const id = typeof evt.id === 'string' ? evt.id : '';
        const image = typeof evt.image === 'string' ? evt.image : '';
        if (id && image) {
          setCaptchas((prev) =>
            prev.some((c) => c.id === id)
              ? prev
              : [...prev, { id, image, receivedAt: new Date().toISOString() }],
          );
        }
      } else if (type === 'captcha_done') {
        const id = typeof evt.id === 'string' ? evt.id : '';
        if (id) {
          setCaptchas((prev) => prev.filter((c) => c.id !== id));
        }
      } else if (type === 'alert') {
        const alertEvent = evt.event as Record<string, unknown> | undefined;
        if (alertEvent) {
          const kind = String(alertEvent.kind ?? 'alert');
          setToast(
            kind === 'quota_low'
              ? `${t('card.lowQuotaBadge')}: ${String((alertEvent.bundle as Record<string, unknown> | undefined)?.name ?? '')}`
              : t('card.renewalSoonBadge'),
          );
          setTimeout(() => setToast(null), 6000);
          if (soundEnabled) {
            try {
              const audio = new Audio(
                kind === 'quota_low' ? '/sounds/negative.wav' : '/sounds/notification.wav',
              );
              void audio.play().catch(() => {});
            } catch {
              // ignore autoplay restrictions
            }
          }
        }
        void loadAll();
      } else if (type === 'status') {
        if (evt.connected === false) {
          setStatus((prev) =>
            prev
              ? {
                  ...prev,
                  connected: false,
                  error: typeof evt.error === 'string' ? evt.error : prev.error,
                }
              : prev,
          );
        } else if (evt.connected === true) {
          void loadAll();
        }
      }
    });

    return () => closeSse();
  }, [user, canView, canManage, loadAll, t, soundEnabled]);

  const handleCaptchaResolved = useCallback((id: string) => {
    setCaptchas((prev) => prev.filter((c) => c.id !== id));
  }, []);

  if (authLoading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center"
        style={{ backgroundColor: 'var(--bg-page)' }}
      >
        <Loader2 className="h-8 w-8 animate-spin" style={{ color: 'var(--brand-accent)' }} />
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  if (!canView) {
    return (
      <div
        className="flex min-h-screen flex-col items-center justify-center p-6 text-center"
        style={{ backgroundColor: 'var(--bg-page)' }}
      >
        <div
          className="max-w-md rounded-2xl p-8"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <ShieldOff className="mx-auto h-10 w-10" style={{ color: 'var(--status-danger)' }} />
          <h2 className="mt-4 text-lg font-bold">{t('auth.noPermissionTitle')}</h2>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {t('auth.noPermissionBody')}
          </p>
          <button
            type="button"
            onClick={() => void logout()}
            className="mt-5 rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--brand-primary)',
              color: 'var(--brand-primary-fg)',
            }}
          >
            {t('header.logout')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <Layout status={status}>
      {toast && (
        <div
          className="fixed bottom-5 end-5 z-50 flex items-center gap-2 rounded-xl px-4 py-3 text-xs font-semibold shadow-lg"
          style={{
            backgroundColor: 'var(--bg-card)',
            color: 'var(--text-primary)',
            border: '1px solid var(--brand-accent)',
          }}
        >
          <Bell className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
          <span>{toast}</span>
        </div>
      )}

      <Routes>
        <Route
          path="/"
          element={
            <DashboardPage
              linesData={linesData}
              status={status}
              loading={dataLoading}
              onReload={loadAll}
            />
          }
        />
        <Route
          path="/lines/:id"
          element={<LineDetailPage linesData={linesData} onReload={loadAll} />}
        />
        <Route path="/analytics" element={<AnalyticsPage linesData={linesData} />} />
        <Route path="/sophos" element={canManage ? <SophosPage linesData={linesData} /> : <Navigate to="/" replace />} />
        <Route path="/speedtest" element={<SpeedTestPage linesData={linesData} />} />
        <Route
          path="/settings"
          element={<SettingsPage linesData={linesData} status={status} onReload={loadAll} />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {canManage && (
        <CaptchaModal
          challenge={captchas[0] ?? null}
          onResolved={handleCaptchaResolved}
        />
      )}
    </Layout>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <PortalShell />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}
