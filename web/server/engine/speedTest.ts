import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SpeedTestProgressEvent } from '../../shared/types.js';

export interface SpeedTestMeasurement {
  downloadMbps: number;
  uploadMbps: number;
  pingMs: number;
  jitterMs: number;
  bytesUsed: number;
  serverLocation: string | null;
  publicIp: string | null;
}

export interface SpeedTestOptions {
  baseUrl?: string;
  signal?: AbortSignal;
  onProgress?: (event: SpeedTestProgressEvent) => void;
  downloadStages?: number[]; // bytes per stage
  uploadStages?: number[]; // bytes per stage
}

const DEFAULT_BASE_URL = 'https://speed.cloudflare.com';
const DEFAULT_DOWNLOAD_STAGES = [
  1_000_000, // 1 MB warm-up
  5_000_000, // 5 MB
  10_000_000, // 10 MB (Cloudflare's safe per-request ceiling)
];
const DEFAULT_UPLOAD_STAGES = [
  500_000, // 500 KB warm-up
  1_500_000, // 1.5 MB
  2_500_000, // 2.5 MB
];

function probeHeaders(baseUrl: string, extra?: Record<string, string>): Record<string, string> {
  return {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `${baseUrl}/`,
    Origin: baseUrl,
    'Cache-Control': 'no-store',
    ...(extra ?? {}),
  };
}

const MAX_DOWNLOAD_MS = 8500;
const MAX_UPLOAD_MS = 7000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

async function fetchTraceInfo(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<{ publicIp: string | null; serverLocation: string | null }> {
  try {
    const res = await fetch(`${baseUrl}/cdn-cgi/trace`, {
      headers: probeHeaders(baseUrl),
      signal,
    });
    if (!res.ok) return { publicIp: null, serverLocation: null };
    const text = await res.text();
    let ip: string | null = null;
    let colo: string | null = null;
    for (const line of text.split('\n')) {
      if (line.startsWith('ip=')) ip = line.slice(3).trim() || null;
      if (line.startsWith('colo=')) colo = line.slice(5).trim() || null;
    }
    return {
      publicIp: ip,
      serverLocation: colo ? `Cloudflare (${colo})` : 'Cloudflare Edge',
    };
  } catch {
    return { publicIp: null, serverLocation: null };
  }
}

/**
 * Runs a real multi-stage HTTP streaming internet speed test against Cloudflare's
 * global speed-test edge (with local Cairo POP) — zero external CLI or CORS issues.
 */
export async function runInternetSpeedTest(
  opts: SpeedTestOptions = {},
): Promise<SpeedTestMeasurement> {
  const baseUrl = (opts.baseUrl ?? process.env.SPEEDTEST_BASE_URL ?? DEFAULT_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const { signal, onProgress } = opts;
  const downloadStages = opts.downloadStages ?? DEFAULT_DOWNLOAD_STAGES;
  const uploadStages = opts.uploadStages ?? DEFAULT_UPLOAD_STAGES;

  let bytesUsed = 0;
  let serverLocation: string | null = null;
  let publicIp: string | null = null;

  const emit = (evt: SpeedTestProgressEvent) => {
    try {
      onProgress?.(evt);
    } catch {
      // ignore listener errors
    }
  };

  // ── 1. Edge Discovery + Ping / Jitter (6 RTT probes) ────────────────────────
  emit({ type: 'progress', phase: 'ping', progress: 4 });
  const trace = await fetchTraceInfo(baseUrl, signal);
  publicIp = trace.publicIp;
  serverLocation = trace.serverLocation;

  const rtts: number[] = [];
  const pingCount = 6;
  for (let i = 0; i < pingCount; i++) {
    if (signal?.aborted) throw new Error('Speed test cancelled');
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/__down?bytes=0&r=${Date.now()}-${i}`, {
      headers: probeHeaders(baseUrl),
      signal,
    });
    await res.arrayBuffer();
    const elapsed = performance.now() - t0;
    if (i > 0) {
      // Skip probe 0 (initial TLS/DNS handshake) for accurate steady-state RTT
      rtts.push(elapsed);
    }
    const partialPing =
      rtts.length > 0 ? rtts.reduce((a, b) => a + b, 0) / rtts.length : elapsed;
    emit({
      type: 'progress',
      phase: 'ping',
      progress: Math.round(6 + ((i + 1) / pingCount) * 14),
      pingMs: round1(partialPing),
      serverLocation,
      publicIp,
    });
  }

  const pingMs =
    rtts.length > 0 ? round1(rtts.reduce((a, b) => a + b, 0) / rtts.length) : 0;
  let jitterSum = 0;
  for (let i = 1; i < rtts.length; i++) {
    jitterSum += Math.abs(rtts[i] - rtts[i - 1]);
  }
  const jitterMs = rtts.length > 1 ? round1(jitterSum / (rtts.length - 1)) : 0;

  emit({
    type: 'progress',
    phase: 'download',
    progress: 22,
    pingMs,
    jitterMs,
    downloadMbps: 0,
    currentMbps: 0,
    serverLocation,
    publicIp,
  });

  // ── 2. Streaming Download Test ──────────────────────────────────────────────
  const dlStartAll = performance.now();
  let dlMeasuredBytes = 0;
  let dlMeasuredMs = 0;
  let latestDlMbps = 0;

  for (let s = 0; s < downloadStages.length; s++) {
    if (signal?.aborted) throw new Error('Speed test cancelled');
    if (s > 0 && performance.now() - dlStartAll > MAX_DOWNLOAD_MS) break;

    const stageBytes = downloadStages[s];
    const isWarmup = s === 0 && downloadStages.length > 1;
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/__down?bytes=${stageBytes}&r=${Date.now()}-${s}`, {
      headers: probeHeaders(baseUrl),
      signal,
    });
    if (!res.ok || !res.body) {
      if (dlMeasuredBytes > 0) break; // keep valid measurement from earlier stages
      throw new Error(`Download probe failed (HTTP ${res.status})`);
    }

    const reader = res.body.getReader();
    let stageRead = 0;
    let lastEmit = performance.now();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        stageRead += value.byteLength;
        bytesUsed += value.byteLength;
      }
      const now = performance.now();
      if (now - lastEmit >= 140) {
        lastEmit = now;
        const elapsedSec = Math.max(0.02, (now - t0) / 1000);
        const instantMbps = round2((stageRead * 8) / (elapsedSec * 1_000_000));
        latestDlMbps = instantMbps;
        const stageFrac = Math.min(1, stageRead / stageBytes);
        const overallFrac = (s + stageFrac) / downloadStages.length;
        emit({
          type: 'progress',
          phase: 'download',
          progress: Math.min(60, Math.round(22 + overallFrac * 38)),
          pingMs,
          jitterMs,
          downloadMbps: instantMbps,
          currentMbps: instantMbps,
          bytesUsed,
          serverLocation,
          publicIp,
        });
      }
      if (!isWarmup && now - dlStartAll > MAX_DOWNLOAD_MS) {
        await reader.cancel().catch(() => {});
        break;
      }
    }

    const stageMs = Math.max(10, performance.now() - t0);
    if (!isWarmup) {
      dlMeasuredBytes += stageRead;
      dlMeasuredMs += stageMs;
    } else if (downloadStages.length === 1) {
      dlMeasuredBytes += stageRead;
      dlMeasuredMs += stageMs;
    }
  }

  const downloadMbps =
    dlMeasuredMs > 0
      ? round2((dlMeasuredBytes * 8) / ((dlMeasuredMs / 1000) * 1_000_000))
      : latestDlMbps;

  emit({
    type: 'progress',
    phase: 'upload',
    progress: 62,
    pingMs,
    jitterMs,
    downloadMbps,
    uploadMbps: 0,
    currentMbps: 0,
    bytesUsed,
    serverLocation,
    publicIp,
  });

  // ── 3. Upload Test ──────────────────────────────────────────────────────────
  const ulStartAll = performance.now();
  let ulMeasuredBytes = 0;
  let ulMeasuredMs = 0;
  let latestUlMbps = 0;

  for (let s = 0; s < uploadStages.length; s++) {
    if (signal?.aborted) throw new Error('Speed test cancelled');
    if (s > 0 && performance.now() - ulStartAll > MAX_UPLOAD_MS) break;

    const stageBytes = uploadStages[s];
    const isWarmup = s === 0 && uploadStages.length > 1;
    // Generate incompressible random payload once per stage
    const chunk = crypto.randomBytes(Math.min(65536, stageBytes));
    const payload = Buffer.allocUnsafe(stageBytes);
    for (let off = 0; off < stageBytes; off += chunk.length) {
      chunk.copy(payload, off, 0, Math.min(chunk.length, stageBytes - off));
    }

    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/__up?r=${Date.now()}-${s}`, {
      method: 'POST',
      headers: probeHeaders(baseUrl, { 'Content-Type': 'application/octet-stream' }),
      body: payload,
      signal,
    });
    await res.arrayBuffer();
    if (!res.ok) {
      if (ulMeasuredBytes > 0) break; // keep valid measurement from earlier stages
      throw new Error(`Upload probe failed (HTTP ${res.status})`);
    }
    const stageMs = Math.max(10, performance.now() - t0);
    bytesUsed += stageBytes;

    const stageMbps = round2((stageBytes * 8) / ((stageMs / 1000) * 1_000_000));
    latestUlMbps = stageMbps;
    if (!isWarmup || uploadStages.length === 1) {
      ulMeasuredBytes += stageBytes;
      ulMeasuredMs += stageMs;
    }

    emit({
      type: 'progress',
      phase: 'upload',
      progress: Math.min(96, Math.round(62 + ((s + 1) / uploadStages.length) * 34)),
      pingMs,
      jitterMs,
      downloadMbps,
      uploadMbps: stageMbps,
      currentMbps: stageMbps,
      bytesUsed,
      serverLocation,
      publicIp,
    });
  }

  const uploadMbps =
    ulMeasuredMs > 0
      ? round2((ulMeasuredBytes * 8) / ((ulMeasuredMs / 1000) * 1_000_000))
      : latestUlMbps;

  return {
    downloadMbps,
    uploadMbps,
    pingMs,
    jitterMs,
    bytesUsed,
    serverLocation,
    publicIp,
  };
}
