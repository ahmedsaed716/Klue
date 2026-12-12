import type {
  SaveSpeedTestPayload,
  SpeedTestProgressEvent,
  SpeedTestTarget,
} from '../../shared/types';

export interface BrowserSpeedTestOptions {
  target?: SpeedTestTarget;
  /** Optional base URL override for Portal Server endpoints (defaults to same-origin ''). */
  portalBaseUrl?: string;
  /** Optional Cloudflare base URL override (for testing). */
  cloudflareBaseUrl?: string;
  /** Bearer token required when testing against the Portal Server endpoints. */
  authToken?: string | null;
  /** Automatically fall back to Portal Server if Cloudflare edge is blocked/unreachable. */
  allowFallback?: boolean;
  /** Optional stage sizes in bytes (overridable in unit tests). */
  downloadStages?: number[];
  uploadStages?: number[];
  signal?: AbortSignal;
  onProgress?: (event: SpeedTestProgressEvent) => void;
}

export type BrowserSpeedTestMeasurement = Omit<SaveSpeedTestPayload, 'lineId' | 'lineLabel'> & {
  usedTarget: SpeedTestTarget;
};

const DEFAULT_CF_BASE = 'https://speed.cloudflare.com';
const DEFAULT_DOWNLOAD_STAGES = [1_000_000, 5_000_000, 10_000_000];
const DEFAULT_UPLOAD_STAGES = [500_000, 1_500_000, 2_500_000];

function round(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function makeIncompressiblePayload(size: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(size);
  const bytes = new Uint8Array(buf);
  let x = (Date.now() ^ 0x9e3779b9) >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] = x & 0xff;
  }
  return bytes;
}

function computeLatencyStats(samples: number[]): { pingMs: number; jitterMs: number } {
  if (samples.length === 0) return { pingMs: 0, jitterMs: 0 };
  // Drop the first cold-connection sample and use median (matches Cloudflare Speedtest)
  const effective = samples.length >= 3 ? samples.slice(1) : samples;
  const sorted = [...effective].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  let jitter = 0;
  if (effective.length >= 2) {
    const diffs: number[] = [];
    for (let i = 1; i < effective.length; i++) {
      diffs.push(Math.abs(effective[i] - effective[i - 1]));
    }
    diffs.sort((a, b) => a - b);
    const jMid = Math.floor(diffs.length / 2);
    jitter = diffs.length % 2 === 1 ? diffs[jMid] : (diffs[jMid - 1] + diffs[jMid]) / 2;
  }
  return { pingMs: round(median, 1), jitterMs: round(jitter, 1) };
}

function uploadWithProgress(
  url: string,
  payload: Uint8Array<ArrayBuffer>,
  opts: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    onChunk?: (loaded: number, elapsedSec: number) => void;
  },
): Promise<{ bytesSent: number; elapsedSec: number }> {
  // Use XMLHttpRequest in browsers so upload gauge animates smoothly in real time
  if (typeof XMLHttpRequest !== 'undefined') {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const xhr = new XMLHttpRequest();
      const started = nowMs();

      const onAbort = () => xhr.abort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable || evt.loaded > 0) {
          const elapsedSec = Math.max(0.02, (nowMs() - started) / 1000);
          opts.onChunk?.(evt.loaded, elapsedSec);
        }
      };
      xhr.onload = () => {
        opts.signal?.removeEventListener('abort', onAbort);
        if (xhr.status >= 200 && xhr.status < 300) {
          const elapsedSec = Math.max(0.01, (nowMs() - started) / 1000);
          resolve({ bytesSent: payload.byteLength, elapsedSec });
        } else {
          reject(new Error(`Upload probe failed (HTTP ${xhr.status})`));
        }
      };
      xhr.onerror = () => {
        opts.signal?.removeEventListener('abort', onAbort);
        reject(new Error('Upload network error'));
      };
      xhr.onabort = () => {
        opts.signal?.removeEventListener('abort', onAbort);
        reject(new DOMException('Aborted', 'AbortError'));
      };

      xhr.open('POST', url, true);
      if (opts.headers) {
        for (const [k, v] of Object.entries(opts.headers)) {
          xhr.setRequestHeader(k, v);
        }
      }
      xhr.send(payload);
    });
  }

  // Fallback for Node.js tests where XMLHttpRequest is not present
  const started = nowMs();
  return fetch(url, {
    method: 'POST',
    body: payload,
    headers: opts.headers,
    signal: opts.signal,
  }).then(async (res) => {
    if (!res.ok) throw new Error(`Upload probe failed (HTTP ${res.status})`);
    await res.text().catch(() => {});
    const elapsedSec = Math.max(0.01, (nowMs() - started) / 1000);
    opts.onChunk?.(payload.byteLength, elapsedSec);
    return { bytesSent: payload.byteLength, elapsedSec };
  });
}

async function runAgainstTarget(
  target: SpeedTestTarget,
  options: BrowserSpeedTestOptions,
): Promise<BrowserSpeedTestMeasurement> {
  const { signal, onProgress } = options;
  const cfBase = (options.cloudflareBaseUrl ?? DEFAULT_CF_BASE).replace(/\/$/, '');
  const portalBase = (options.portalBaseUrl ?? '').replace(/\/$/, '');
  const downloadStages = options.downloadStages ?? DEFAULT_DOWNLOAD_STAGES;
  const uploadStages = options.uploadStages ?? DEFAULT_UPLOAD_STAGES;

  const authHeaders: Record<string, string> =
    target === 'server' && options.authToken
      ? { Authorization: `Bearer ${options.authToken}` }
      : {};

  let publicIp: string | null = null;
  let serverLocation: string =
    target === 'cloudflare'
      ? 'Cloudflare Edge'
      : typeof window !== 'undefined' && window.location?.host
        ? `Portal Server (${window.location.host})`
        : 'Portal Server';

  let bytesUsed = 0;

  // ── Phase 1: Ping & Jitter (6 probes) ──────────────────────────────────────
  onProgress?.({
    type: 'progress',
    phase: 'ping',
    progress: 5,
    serverLocation,
    publicIp,
  });

  const rtts: number[] = [];
  const pingCount = 6;

  for (let i = 0; i < pingCount; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url =
      target === 'cloudflare'
        ? `${cfBase}/__down?bytes=0&r=${Math.random().toString(36).slice(2)}`
        : `${portalBase}/api/telecom/speedtest/ping?r=${Math.random().toString(36).slice(2)}`;

    const t0 = nowMs();
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        headers: authHeaders,
        signal,
      });
      if (!res.ok) throw new Error(`Ping failed (HTTP ${res.status})`);

      if (target === 'cloudflare') {
        await res.arrayBuffer();
        const ip = res.headers.get('cf-meta-ip');
        const colo = res.headers.get('cf-meta-colo') || res.headers.get('colo');
        const city = res.headers.get('cf-meta-city');
        if (ip && !publicIp) publicIp = ip;
        if (colo) {
          serverLocation = city ? `Cloudflare (${colo} · ${city})` : `Cloudflare (${colo})`;
        } else if (city) {
          serverLocation = `Cloudflare (${city})`;
        }
      } else {
        const json = (await res.json().catch(() => null)) as { clientIp?: string | null } | null;
        if (json?.clientIp && !publicIp) publicIp = json.clientIp;
      }

      const rtt = nowMs() - t0;
      rtts.push(rtt);

      const { pingMs, jitterMs } = computeLatencyStats(rtts);
      onProgress?.({
        type: 'progress',
        phase: 'ping',
        progress: Math.round(5 + ((i + 1) / pingCount) * 15),
        pingMs,
        jitterMs,
        serverLocation,
        publicIp,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  if (rtts.length === 0) {
    throw new Error(
      target === 'cloudflare'
        ? 'Could not reach Cloudflare edge from this browser'
        : 'Could not reach portal server ping endpoint',
    );
  }

  const { pingMs, jitterMs } = computeLatencyStats(rtts);

  // ── Phase 2: Streaming Download ────────────────────────────────────────────
  const dlStageSpeeds: number[] = [];
  let totalDlBytes = 0;
  let totalDlSec = 0;

  for (let i = 0; i < downloadStages.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const stageBytes = downloadStages[i];
    const url =
      target === 'cloudflare'
        ? `${cfBase}/__down?bytes=${stageBytes}&r=${Math.random().toString(36).slice(2)}`
        : `${portalBase}/api/telecom/speedtest/download?bytes=${stageBytes}&r=${Math.random().toString(36).slice(2)}`;

    const stageStart = nowMs();
    let stageRead = 0;
    let lastEmit = stageStart;

    try {
      const res = await fetch(url, {
        cache: 'no-store',
        headers: authHeaders,
        signal,
      });
      if (!res.ok) throw new Error(`Download probe failed (HTTP ${res.status})`);

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            stageRead += value.byteLength;
            bytesUsed += value.byteLength;
            const now = nowMs();
            if (now - lastEmit >= 140) {
              lastEmit = now;
              const stageSec = Math.max(0.02, (now - stageStart) / 1000);
              const liveMbps = round((stageRead * 8) / stageSec / 1_000_000, 2);
              const stageFrac = Math.min(1, stageRead / Math.max(1, stageBytes));
              const progress = Math.round(
                20 + ((i + stageFrac) / downloadStages.length) * 40,
              );
              onProgress?.({
                type: 'progress',
                phase: 'download',
                progress,
                pingMs,
                jitterMs,
                currentMbps: liveMbps,
                downloadMbps: liveMbps,
                bytesUsed,
                serverLocation,
                publicIp,
              });
            }
          }
        }
      } else {
        const arr = await res.arrayBuffer();
        stageRead = arr.byteLength;
        bytesUsed += stageRead;
      }

      const stageSec = Math.max(0.01, (nowMs() - stageStart) / 1000);
      totalDlBytes += stageRead;
      totalDlSec += stageSec;
      const stageMbps = round((stageRead * 8) / stageSec / 1_000_000, 2);
      dlStageSpeeds.push(stageMbps);

      onProgress?.({
        type: 'progress',
        phase: 'download',
        progress: Math.round(20 + ((i + 1) / downloadStages.length) * 40),
        pingMs,
        jitterMs,
        currentMbps: stageMbps,
        downloadMbps: stageMbps,
        bytesUsed,
        serverLocation,
        publicIp,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (dlStageSpeeds.length > 0) break;
      throw err;
    }
  }

  // Prefer the steadier larger stages so initial TCP slow-start doesn't under-report
  const steadyDl = dlStageSpeeds.length >= 2 ? dlStageSpeeds.slice(-2) : dlStageSpeeds;
  const downloadMbps =
    steadyDl.length > 0
      ? round(steadyDl.reduce((s, v) => s + v, 0) / steadyDl.length, 2)
      : totalDlSec > 0
        ? round((totalDlBytes * 8) / totalDlSec / 1_000_000, 2)
        : 0;

  // ── Phase 3: Upload ────────────────────────────────────────────────────────
  const ulStageSpeeds: number[] = [];
  let totalUlBytes = 0;
  let totalUlSec = 0;

  for (let i = 0; i < uploadStages.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const stageBytes = uploadStages[i];
    const payload = makeIncompressiblePayload(stageBytes);
    const url =
      target === 'cloudflare'
        ? `${cfBase}/__up?r=${Math.random().toString(36).slice(2)}`
        : `${portalBase}/api/telecom/speedtest/upload?r=${Math.random().toString(36).slice(2)}`;

    let lastEmit = nowMs();

    try {
      const { bytesSent, elapsedSec } = await uploadWithProgress(url, payload, {
        headers:
          target === 'server'
            ? { ...authHeaders, 'Content-Type': 'application/octet-stream' }
            : undefined,
        signal,
        onChunk: (loaded, sec) => {
          const now = nowMs();
          if (now - lastEmit >= 140) {
            lastEmit = now;
            const liveMbps = round((loaded * 8) / sec / 1_000_000, 2);
            const stageFrac = Math.min(1, loaded / Math.max(1, stageBytes));
            const progress = Math.round(
              60 + ((i + stageFrac) / uploadStages.length) * 35,
            );
            onProgress?.({
              type: 'progress',
              phase: 'upload',
              progress,
              pingMs,
              jitterMs,
              downloadMbps,
              currentMbps: liveMbps,
              uploadMbps: liveMbps,
              bytesUsed: bytesUsed + loaded,
              serverLocation,
              publicIp,
            });
          }
        },
      });

      bytesUsed += bytesSent;
      totalUlBytes += bytesSent;
      totalUlSec += elapsedSec;
      const stageMbps = round((bytesSent * 8) / elapsedSec / 1_000_000, 2);
      ulStageSpeeds.push(stageMbps);

      onProgress?.({
        type: 'progress',
        phase: 'upload',
        progress: Math.round(60 + ((i + 1) / uploadStages.length) * 35),
        pingMs,
        jitterMs,
        downloadMbps,
        currentMbps: stageMbps,
        uploadMbps: stageMbps,
        bytesUsed,
        serverLocation,
        publicIp,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (ulStageSpeeds.length > 0) break;
      throw err;
    }
  }

  const steadyUl = ulStageSpeeds.length >= 2 ? ulStageSpeeds.slice(-2) : ulStageSpeeds;
  const uploadMbps =
    steadyUl.length > 0
      ? round(steadyUl.reduce((s, v) => s + v, 0) / steadyUl.length, 2)
      : totalUlSec > 0
        ? round((totalUlBytes * 8) / totalUlSec / 1_000_000, 2)
        : 0;

  return {
    downloadMbps,
    uploadMbps,
    pingMs,
    jitterMs,
    bytesUsed,
    serverLocation,
    publicIp,
    usedTarget: target,
  };
}

/**
 * Runs a real internet speed test directly from the user's browser so it measures
 * the active Wi-Fi / ISP line the user's device is connected to (never the VPS).
 */
export async function runBrowserSpeedTest(
  options: BrowserSpeedTestOptions = {},
): Promise<BrowserSpeedTestMeasurement> {
  const preferred: SpeedTestTarget = options.target ?? 'cloudflare';
  const allowFallback = options.allowFallback ?? preferred === 'cloudflare';

  try {
    return await runAgainstTarget(preferred, options);
  } catch (err) {
    if (options.signal?.aborted) throw err;
    if (preferred === 'cloudflare' && allowFallback) {
      return await runAgainstTarget('server', options);
    }
    throw err;
  }
}
