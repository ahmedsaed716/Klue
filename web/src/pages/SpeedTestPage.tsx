import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Gauge,
  Globe,
  History,
  Info,
  Loader2,
  Play,
  Square,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  SpeedTestPhase,
  SpeedTestResult,
  SpeedTestTarget,
  TelecomLinesResponse,
} from '../../shared/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { api, getStoredToken } from '../lib/api';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';
import { runBrowserSpeedTest } from '../lib/speedTestClient';

interface SpeedTestPageProps {
  linesData: TelecomLinesResponse | null;
}

function SpeedGauge({
  valueMbps,
  maxMbps,
  phase,
  progress,
  label,
}: {
  valueMbps: number;
  maxMbps: number;
  phase: SpeedTestPhase;
  progress: number;
  label: string;
}) {
  const radius = 92;
  const circumference = Math.PI * radius; // semicircle arc
  const clampedRatio = Math.max(0, Math.min(1, valueMbps / Math.max(20, maxMbps)));
  const dashOffset = circumference * (1 - clampedRatio);

  return (
    <div className="relative flex flex-col items-center justify-center">
      <svg viewBox="0 0 220 130" className="w-full max-w-[280px] overflow-visible">
        {/* Track arc */}
        <path
          d="M 18 112 A 92 92 0 0 1 202 112"
          fill="none"
          stroke="var(--bg-raised)"
          strokeWidth="16"
          strokeLinecap="round"
        />
        {/* Active speed arc */}
        <path
          d="M 18 112 A 92 92 0 0 1 202 112"
          fill="none"
          stroke={phase === 'upload' ? 'var(--brand-accent)' : 'var(--brand-primary)'}
          strokeWidth="16"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 180ms ease-out, stroke 200ms ease' }}
        />
      </svg>

      <div className="pointer-events-none absolute inset-x-0 bottom-2 flex flex-col items-center text-center">
        <div
          className="text-4xl font-extrabold tracking-tight tabular-nums sm:text-5xl"
          dir="ltr"
        >
          {valueMbps > 0 ? formatNumber(valueMbps, 1) : '0.0'}
        </div>
        <div className="mt-0.5 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          Mbps
        </div>
        <div
          className="mt-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
          style={{
            backgroundColor: 'var(--brand-primary-subtle)',
            color: 'var(--brand-accent)',
          }}
        >
          {label}
          {progress > 0 && progress < 100 ? ` · ${progress}%` : ''}
        </div>
      </div>
    </div>
  );
}

export function SpeedTestPage({ linesData }: SpeedTestPageProps) {
  const { t } = useTranslation();
  const { lang } = useTheme();
  const { canManage } = useAuth();

  const [history, setHistory] = useState<SpeedTestResult[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [selectedLineId, setSelectedLineId] = useState<string>('');
  const [filterLineId, setFilterLineId] = useState<string>('');
  const [target, setTarget] = useState<SpeedTestTarget>('cloudflare');

  // Live run state
  const [phase, setPhase] = useState<SpeedTestPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [currentMbps, setCurrentMbps] = useState(0);
  const [downloadMbps, setDownloadMbps] = useState<number | null>(null);
  const [uploadMbps, setUploadMbps] = useState<number | null>(null);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [jitterMs, setJitterMs] = useState<number | null>(null);
  const [bytesUsed, setBytesUsed] = useState<number | null>(null);
  const [serverLocation, setServerLocation] = useState<string | null>(null);
  const [publicIp, setPublicIp] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lines = useMemo(
    () => (linesData?.lines ?? []).filter((l) => !l.archived),
    [linesData?.lines],
  );
  const taggedLine = useMemo(
    () => lines.find((l) => l.id === selectedLineId) ?? null,
    [lines, selectedLineId],
  );

  const loadHistory = useCallback(async () => {
    try {
      const { tests } = await api.listSpeedTests(60, filterLineId || undefined);
      setHistory(tests);
    } catch {
      // ignore initial errors
    } finally {
      setLoadingHistory(false);
    }
  }, [filterLineId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const isRunning = phase === 'ping' || phase === 'download' || phase === 'upload';

  const handleStart = async () => {
    if (isRunning) return;
    setError(null);
    setPhase('ping');
    setProgress(2);
    setCurrentMbps(0);
    setDownloadMbps(null);
    setUploadMbps(null);
    setPingMs(null);
    setJitterMs(null);
    setBytesUsed(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const measured = await runBrowserSpeedTest({
        target,
        authToken: getStoredToken(),
        allowFallback: target === 'cloudflare',
        signal: controller.signal,
        onProgress: (evt) => {
          setPhase(evt.phase);
          setProgress(evt.progress);
          if (evt.pingMs !== undefined) setPingMs(evt.pingMs);
          if (evt.jitterMs !== undefined) setJitterMs(evt.jitterMs);
          if (evt.downloadMbps !== undefined) setDownloadMbps(evt.downloadMbps);
          if (evt.uploadMbps !== undefined) setUploadMbps(evt.uploadMbps);
          if (evt.bytesUsed !== undefined) setBytesUsed(evt.bytesUsed);
          if (evt.serverLocation !== undefined) setServerLocation(evt.serverLocation);
          if (evt.publicIp !== undefined) setPublicIp(evt.publicIp);
          if (
            (evt.phase === 'download' || evt.phase === 'upload') &&
            evt.currentMbps !== undefined
          ) {
            setCurrentMbps(evt.currentMbps);
          }
        },
      });

      if (controller.signal.aborted) return;

      setPhase('done');
      setProgress(100);
      setCurrentMbps(measured.downloadMbps);
      setDownloadMbps(measured.downloadMbps);
      setUploadMbps(measured.uploadMbps);
      setPingMs(measured.pingMs);
      setJitterMs(measured.jitterMs);
      setBytesUsed(measured.bytesUsed);
      setServerLocation(measured.serverLocation ?? null);
      setPublicIp(measured.publicIp ?? null);

      if (canManage) {
        try {
          await api.saveSpeedTestResult({
            lineId: taggedLine?.id ?? null,
            lineLabel: taggedLine ? `${taggedLine.displayName} (${taggedLine.prettyNumber})` : null,
            downloadMbps: measured.downloadMbps,
            uploadMbps: measured.uploadMbps,
            pingMs: measured.pingMs,
            jitterMs: measured.jitterMs,
            bytesUsed: measured.bytesUsed,
            serverLocation: measured.serverLocation ?? null,
            publicIp: measured.publicIp ?? null,
          });
          await loadHistory();
        } catch {
          // Display measured speeds even if saving history fails
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setPhase('error');
      setError(err instanceof Error ? err.message : t('speedTest.failed'));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase('idle');
    setProgress(0);
    setCurrentMbps(0);
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteSpeedTest(id);
      setHistory((prev) => prev.filter((item) => item.id !== id));
    } catch {
      // ignore
    }
  };

  const phaseLabel =
    phase === 'ping'
      ? t('speedTest.phasePing')
      : phase === 'download'
        ? t('speedTest.phaseDownload')
        : phase === 'upload'
          ? t('speedTest.phaseUpload')
          : phase === 'done'
            ? t('speedTest.phaseDone')
            : phase === 'error'
              ? t('speedTest.failed')
              : t('speedTest.phaseReady');

  const subscribedDownMbps = taggedLine?.speed?.downKbps
    ? taggedLine.speed.downKbps / 1000
    : null;
  const gaugeMax = Math.max(
    100,
    subscribedDownMbps ? Math.ceil(subscribedDownMbps / 50) * 50 : 100,
    Math.ceil(Math.max(currentMbps, downloadMbps ?? 0) / 50) * 50,
  );
  const subscribedPct =
    subscribedDownMbps && downloadMbps !== null && subscribedDownMbps > 0
      ? Math.round((downloadMbps / subscribedDownMbps) * 100)
      : null;

  const chartData = useMemo(
    () =>
      [...history]
        .reverse()
        .slice(-25)
        .map((item) => ({
          label: item.createdAt.slice(5, 16).replace('T', ' '),
          download: item.downloadMbps,
          upload: item.uploadMbps,
          ping: item.pingMs,
        })),
    [history],
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold tracking-tight">{t('speedTest.title')}</h2>
          <p className="mt-0.5 text-sm" style={{ color: 'var(--text-muted)' }}>
            {t('speedTest.subtitle')}
          </p>
        </div>

        {(serverLocation || publicIp) && (
          <div
            className="inline-flex flex-wrap items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            <Globe className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
            <span dir="ltr">{serverLocation || 'Cloudflare'}</span>
            {publicIp && (
              <>
                <span style={{ color: 'var(--text-muted)' }}>·</span>
                <span className="font-mono" dir="ltr">
                  {publicIp}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Local-network & quota info notice */}
      <div
        className="flex items-start gap-2.5 rounded-xl px-4 py-3 text-xs"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
          color: 'var(--text-secondary)',
        }}
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--brand-accent)' }} />
        <span>{t('speedTest.localNote')}</span>
      </div>

      {/* Hero Speedometer Card */}
      <section
        className="rounded-2xl p-6"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
          {/* Left: Gauge + Controls */}
          <div className="flex flex-col items-center space-y-5 lg:col-span-5">
            <SpeedGauge
              valueMbps={currentMbps}
              maxMbps={gaugeMax}
              phase={phase}
              progress={progress}
              label={phaseLabel}
            />

            {/* Test Target Switcher (Browser -> Cloudflare Edge vs Browser -> Portal Server) */}
            <div className="w-full max-w-xs space-y-1.5">
              <label
                className="block text-xs font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('speedTest.targetLabel')}
              </label>
              <div
                className="grid grid-cols-2 gap-1 rounded-xl p-1"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {(['cloudflare', 'server'] as const).map((mode) => {
                  const active = target === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      disabled={isRunning}
                      onClick={() => setTarget(mode)}
                      className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
                      style={{
                        backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                        color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                      }}
                    >
                      {mode === 'cloudflare'
                        ? t('speedTest.targetCloudflare')
                        : t('speedTest.targetServer')}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Optional Line Tag Selector */}
            <div className="w-full max-w-xs space-y-1.5">
              <label
                className="block text-xs font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('speedTest.tagLine')}
              </label>
              <select
                disabled={isRunning}
                value={selectedLineId}
                onChange={(e) => setSelectedLineId(e.target.value)}
                className="w-full rounded-xl px-3 py-2 text-xs outline-none disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">{t('speedTest.untagged')}</option>
                {lines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.displayName} ({l.prettyNumber})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              {isRunning ? (
                <button
                  key="stop"
                  type="button"
                  onClick={handleStop}
                  className="inline-flex items-center gap-2 rounded-xl px-6 py-2.5 text-sm font-bold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger)',
                    border: '1px solid var(--status-danger)',
                  }}
                >
                  <Square className="h-4 w-4 fill-current" />
                  {t('speedTest.stopBtn')}
                </button>
              ) : (
                <button
                  key="start"
                  type="button"
                  onClick={() => void handleStart()}
                  className="inline-flex items-center gap-2 rounded-xl px-7 py-2.5 text-sm font-bold shadow-xs hover:opacity-90 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  <Play className="h-4 w-4 fill-current" />
                  {phase === 'done' ? t('speedTest.runAgainBtn') : t('speedTest.startBtn')}
                </button>
              )}
            </div>

            {error && (
              <div
                className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  color: 'var(--status-danger)',
                }}
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Right: 4 Live Metric Cards + Subscribed Plan Comparison */}
          <div className="space-y-4 lg:col-span-7">
            <div className="grid grid-cols-2 gap-3.5">
              {/* Download */}
              <div
                className="rounded-xl p-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: `1px solid ${
                    phase === 'download' ? 'var(--brand-primary)' : 'var(--border-default)'
                  }`,
                }}
              >
                <div
                  className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <ArrowDown className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                  <span>{t('speedTest.download')}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-1.5" dir="ltr">
                  <span className="text-3xl font-extrabold tabular-nums">
                    {downloadMbps !== null ? formatNumber(downloadMbps, 1) : '—'}
                  </span>
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Mbps
                  </span>
                </div>
              </div>

              {/* Upload */}
              <div
                className="rounded-xl p-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: `1px solid ${
                    phase === 'upload' ? 'var(--brand-accent)' : 'var(--border-default)'
                  }`,
                }}
              >
                <div
                  className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <ArrowUp className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                  <span>{t('speedTest.upload')}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-1.5" dir="ltr">
                  <span className="text-3xl font-extrabold tabular-nums">
                    {uploadMbps !== null ? formatNumber(uploadMbps, 1) : '—'}
                  </span>
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Mbps
                  </span>
                </div>
              </div>

              {/* Ping */}
              <div
                className="rounded-xl p-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: `1px solid ${
                    phase === 'ping' ? 'var(--brand-primary)' : 'var(--border-default)'
                  }`,
                }}
              >
                <div
                  className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Activity className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                  <span>{t('speedTest.ping')}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-1.5" dir="ltr">
                  <span className="text-3xl font-extrabold tabular-nums">
                    {pingMs !== null ? formatNumber(pingMs, 1) : '—'}
                  </span>
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                    ms
                  </span>
                </div>
              </div>

              {/* Jitter */}
              <div
                className="rounded-xl p-4"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div
                  className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Gauge className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                  <span>{t('speedTest.jitter')}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-1.5" dir="ltr">
                  <span className="text-3xl font-extrabold tabular-nums">
                    {jitterMs !== null ? formatNumber(jitterMs, 1) : '—'}
                  </span>
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                    ms
                  </span>
                </div>
              </div>
            </div>

            {/* Plan Comparison & Data Consumed Summary */}
            {(subscribedDownMbps !== null || bytesUsed !== null) && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-3 text-xs"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {subscribedDownMbps !== null && (
                  <div className="flex items-center gap-2">
                    <Wifi className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                    <span>
                      {t('speedTest.subscribedSpeed', {
                        speed: formatNumber(subscribedDownMbps, 1),
                      })}
                      {subscribedPct !== null && (
                        <strong className="ms-1.5" style={{ color: 'var(--brand-accent)' }}>
                          ({subscribedPct}%)
                        </strong>
                      )}
                    </span>
                  </div>
                )}
                {bytesUsed !== null && bytesUsed > 0 && (
                  <span style={{ color: 'var(--text-muted)' }} dir="ltr">
                    {t('speedTest.dataUsed')}: {formatBytes(bytesUsed)}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Speed History Chart */}
      {chartData.length >= 2 && (
        <section
          className="rounded-2xl p-6 space-y-4"
          style={{
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="text-sm font-bold">{t('speedTest.trendTitle')}</div>
          <div className="h-56 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="dlGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--chart-primary)" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="var(--chart-primary)" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="ulGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--chart-secondary)" stopOpacity={0.25} />
                    <stop offset="100%" stopColor="var(--chart-secondary)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--chart-grid)" />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} />
                <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} width={42} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-default)',
                    borderRadius: '10px',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="download"
                  name={`${t('speedTest.download')} (Mbps)`}
                  stroke="var(--chart-primary)"
                  strokeWidth={2}
                  fill="url(#dlGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="upload"
                  name={`${t('speedTest.upload')} (Mbps)`}
                  stroke="var(--chart-secondary)"
                  strokeWidth={2}
                  fill="url(#ulGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {/* Saved Speed Test History Table */}
      <section
        className="overflow-hidden rounded-2xl"
        style={{
          backgroundColor: 'var(--bg-card)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-6 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div className="flex items-center gap-2 text-sm font-bold">
            <History className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            <span>{t('speedTest.historyTitle')}</span>
          </div>

          <select
            value={filterLineId}
            onChange={(e) => setFilterLineId(e.target.value)}
            className="rounded-lg px-3 py-1.5 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-input)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">{t('speedTest.allTests')}</option>
            {lines.map((l) => (
              <option key={l.id} value={l.id}>
                {l.displayName} ({l.prettyNumber})
              </option>
            ))}
          </select>
        </div>

        {loadingHistory ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--brand-accent)' }} />
          </div>
        ) : history.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('speedTest.noHistory')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead>
                <tr
                  className="text-[11px] uppercase tracking-wider"
                  style={{
                    borderBottom: '1px solid var(--border-default)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <th className="px-5 py-3 text-start font-semibold">{t('speedTest.colDate')}</th>
                  <th className="px-5 py-3 text-start font-semibold">{t('speedTest.colLine')}</th>
                  <th className="px-5 py-3 text-end font-semibold">{t('speedTest.download')}</th>
                  <th className="px-5 py-3 text-end font-semibold">{t('speedTest.upload')}</th>
                  <th className="px-5 py-3 text-end font-semibold">{t('speedTest.ping')}</th>
                  <th className="px-5 py-3 text-start font-semibold">{t('speedTest.colServer')}</th>
                  {canManage && <th className="px-5 py-3 text-end font-semibold" />}
                </tr>
              </thead>
              <tbody>
                {history.map((item) => (
                  <tr
                    key={item.id}
                    style={{ borderBottom: '1px solid var(--border-default)' }}
                  >
                    <td className="px-5 py-3 font-medium">
                      {formatDateTime(item.createdAt, lang)}
                    </td>
                    <td className="px-5 py-3" style={{ color: 'var(--text-secondary)' }}>
                      {item.lineLabel || t('speedTest.untagged')}
                    </td>
                    <td className="px-5 py-3 text-end font-bold tabular-nums" dir="ltr">
                      {formatNumber(item.downloadMbps, 1)} Mbps
                    </td>
                    <td className="px-5 py-3 text-end font-bold tabular-nums" dir="ltr">
                      {formatNumber(item.uploadMbps, 1)} Mbps
                    </td>
                    <td
                      className="px-5 py-3 text-end tabular-nums"
                      dir="ltr"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {formatNumber(item.pingMs, 1)} ms / ±{formatNumber(item.jitterMs, 1)}
                    </td>
                    <td className="px-5 py-3" dir="ltr" style={{ color: 'var(--text-muted)' }}>
                      {item.serverLocation || '—'}
                    </td>
                    {canManage && (
                      <td className="px-5 py-3 text-end">
                        <button
                          type="button"
                          onClick={() => void handleDelete(item.id)}
                          className="rounded p-1 transition hover:opacity-80 cursor-pointer"
                          style={{ color: 'var(--status-danger)' }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
