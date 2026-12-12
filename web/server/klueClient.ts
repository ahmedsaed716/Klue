import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';
import zlib from 'node:zlib';

export interface ParsedKlueKey {
  secret: string;
  fingerprint: string;
  address: string | null;
}

export interface KlueEndpoint {
  baseUrl: URL;
  secret: string;
  fingerprint: string;
}

export class KlueClientError extends Error {
  public readonly statusCode: number;
  public readonly body: unknown;
  public readonly code: string;

  constructor(message: string, statusCode = 502, code = 'klue_error', body?: unknown) {
    super(message);
    this.name = 'KlueClientError';
    this.statusCode = statusCode;
    this.code = code;
    this.body = body;
  }
}

/**
 * Parses Klue's key format matching `klue_engine::remote::Key::parse`:
 * - `<secret>.<fingerprint>`
 * - `klue://<host>:<port>#<secret>.<fingerprint>`
 */
export function parseKlueKey(raw: string | null | undefined): ParsedKlueKey | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;

  let address: string | null = null;
  let rest = text;
  if (text.startsWith('klue://')) {
    const stripped = text.slice('klue://'.length);
    const hashIdx = stripped.indexOf('#');
    if (hashIdx === -1) return null;
    const hostPart = stripped.slice(0, hashIdx).replace(/\/+$/, '');
    address = hostPart || null;
    rest = stripped.slice(hashIdx + 1);
  }

  const dotIdx = rest.indexOf('.');
  if (dotIdx === -1) return null;
  const secret = rest.slice(0, dotIdx);
  const fingerprint = rest.slice(dotIdx + 1);

  const validToken = (s: string) => s.length >= 16 && /^[A-Za-z0-9_-]+$/.test(s);
  if (!validToken(secret) || !validToken(fingerprint)) {
    return null;
  }

  return { secret, fingerprint, address };
}

/**
 * Resolves base URL + secret + pinned SHA-256 base64url certificate fingerprint.
 */
export function resolveKlueEndpoint(
  rawUrl: string | null | undefined,
  rawKey: string | null | undefined,
): KlueEndpoint | null {
  const parsedKey = parseKlueKey(rawKey);
  if (!parsedKey) return null;

  let candidateUrl = rawUrl?.trim() || '';
  if (!candidateUrl && parsedKey.address) {
    candidateUrl = parsedKey.address;
  }
  if (!candidateUrl) return null;

  if (!/^https?:\/\//i.test(candidateUrl)) {
    candidateUrl = `https://${candidateUrl}`;
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(candidateUrl);
  } catch {
    return null;
  }

  // Klue Server uses HTTPS with a self-signed certificate pinned by its key
  if (baseUrl.protocol !== 'https:') {
    return null;
  }
  if (!baseUrl.port) {
    baseUrl.port = '8443';
  }

  return {
    baseUrl,
    secret: parsedKey.secret,
    fingerprint: parsedKey.fingerprint,
  };
}

/**
 * Computes Klue's SHA-256 base64url certificate fingerprint from DER bytes.
 */
export function computeCertFingerprint(der: Buffer): string {
  return crypto.createHash('sha256').update(der).digest('base64url');
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Creates a one-shot or pooled HTTPS agent that strictly pins `expectedFingerprint`
 * (SHA-256 base64url of peer leaf DER certificate) BEFORE any HTTP bytes are sent.
 */
export function createPinnedHttpsAgent(expectedFingerprint: string): https.Agent {
  class PinnedAgent extends https.Agent {
    override createConnection(
      options: https.RequestOptions,
      callback?: (err: Error | null, stream: Duplex) => void,
    ): Duplex | null | undefined {
      const tlsOptions: tls.ConnectionOptions = {
        host: options.host ?? options.hostname ?? '127.0.0.1',
        port: Number(options.port ?? 8443),
        servername:
          typeof options.servername === 'string' && !/^\d+\.\d+\.\d+\.\d+$/.test(options.servername)
            ? options.servername
            : undefined,
        rejectUnauthorized: false,
      };

      const socket = tls.connect(tlsOptions);
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy(err);
        callback?.(err, socket);
      };

      socket.once('error', (err) => {
        if (!settled) {
          settled = true;
          callback?.(err, socket);
        }
      });

      socket.once('secureConnect', () => {
        if (settled) return;
        const peerCert = socket.getPeerCertificate(true);
        if (!peerCert || !peerCert.raw || peerCert.raw.length === 0) {
          fail(
            new KlueClientError(
              'Klue Server did not present a TLS certificate',
              502,
              'cert_missing',
            ),
          );
          return;
        }
        const actual = computeCertFingerprint(peerCert.raw);
        if (!constantTimeEqual(actual, expectedFingerprint)) {
          fail(
            new KlueClientError(
              'Klue Server certificate fingerprint mismatch (refusing connection)',
              502,
              'cert_mismatch',
            ),
          );
          return;
        }
        settled = true;
        callback?.(null, socket);
      });

      return callback ? undefined : socket;
    }
  }

  return new PinnedAgent({ keepAlive: false });
}

export interface KlueClientOptions {
  deviceId: string;
  deviceName: string;
  version?: string;
}

export class KlueClient {
  private readonly endpoint: KlueEndpoint;
  private readonly opts: KlueClientOptions;

  constructor(endpoint: KlueEndpoint, opts: KlueClientOptions) {
    this.endpoint = endpoint;
    this.opts = opts;
  }

  private defaultHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.endpoint.secret}`,
      'x-klue-device': this.opts.deviceId,
      'x-klue-device-name': encodeURIComponent(this.opts.deviceName),
      'x-klue-version': this.opts.version ?? 'portal-1.0.0',
      'Accept-Encoding': 'gzip, deflate, br',
      ...extra,
    };
  }

  public async requestJson<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    apiPath: string,
    body?: unknown,
    timeoutMs = 30000,
  ): Promise<{ status: number; data: T }> {
    const raw = await this.requestRaw(method, apiPath, body, timeoutMs);
    if (raw.status === 204 || raw.status === 202 || raw.buffer.length === 0) {
      return { status: raw.status, data: undefined as T };
    }
    const text = raw.buffer.toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }

    if (raw.status >= 400) {
      const msg = extractKlueFailureMessage(parsed, raw.status);
      throw new KlueClientError(msg, raw.status, 'klue_api_error', parsed);
    }

    return { status: raw.status, data: parsed as T };
  }

  public async requestBinary(
    method: 'GET',
    apiPath: string,
    timeoutMs = 60000,
  ): Promise<{ status: number; contentType: string; contentDisposition: string | null; buffer: Buffer }> {
    const raw = await this.requestRaw(method, apiPath, undefined, timeoutMs);
    if (raw.status >= 400) {
      let parsed: unknown = raw.buffer.toString('utf8');
      try {
        parsed = JSON.parse(parsed as string);
      } catch {
        // leave text
      }
      throw new KlueClientError(
        extractKlueFailureMessage(parsed, raw.status),
        raw.status,
        'klue_api_error',
        parsed,
      );
    }
    return {
      status: raw.status,
      contentType: raw.contentType || 'application/octet-stream',
      contentDisposition: raw.contentDisposition,
      buffer: raw.buffer,
    };
  }

  private requestRaw(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    apiPath: string,
    body?: unknown,
    timeoutMs = 30000,
  ): Promise<{
    status: number;
    contentType: string | null;
    contentDisposition: string | null;
    buffer: Buffer;
  }> {
    return new Promise((resolve, reject) => {
      const targetUrl = new URL(apiPath, this.endpoint.baseUrl);
      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const headers = this.defaultHeaders(
        payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': String(payload.length),
            }
          : undefined,
      );

      const agent = createPinnedHttpsAgent(this.endpoint.fingerprint);
      const req = https.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetUrl.port || 8443,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method,
          headers,
          agent,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          const stream = decodeResponseStream(res);
          stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
          stream.on('error', (err) => {
            reject(new KlueClientError(`Failed reading Klue Server response: ${err.message}`, 502));
          });
          stream.on('end', () => {
            resolve({
              status: res.statusCode ?? 502,
              contentType:
                typeof res.headers['content-type'] === 'string'
                  ? res.headers['content-type']
                  : null,
              contentDisposition:
                typeof res.headers['content-disposition'] === 'string'
                  ? res.headers['content-disposition']
                  : null,
              buffer: Buffer.concat(chunks),
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new KlueClientError('Timed out waiting for Klue Server', 504, 'timeout'));
      });

      req.on('error', (err) => {
        if (err instanceof KlueClientError) {
          reject(err);
          return;
        }
        reject(
          new KlueClientError(
            `Could not reach Klue Server: ${err.message}`,
            502,
            'unreachable',
          ),
        );
      });

      if (payload) {
        req.write(payload);
      }
      req.end();
    });
  }

  /**
   * Opens a pinned SSE stream to Klue Server `/v1/events`.
   * Calls `onEvent(parsedJson)` for every `data:` frame, `onError(err)` on failure,
   * and returns a `close()` function.
   */
  public openEventStream(handlers: {
    onOpen?: () => void;
    onEvent: (event: Record<string, unknown>) => void;
    onError: (err: Error) => void;
    onClose?: () => void;
  }): { close: () => void } {
    const targetUrl = new URL('/v1/events', this.endpoint.baseUrl);
    const agent = createPinnedHttpsAgent(this.endpoint.fingerprint);
    let closed = false;

    const req = https.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || 8443,
        path: targetUrl.pathname,
        method: 'GET',
        headers: this.defaultHeaders({
          Accept: 'text/event-stream',
          'Accept-Encoding': 'identity',
          'Cache-Control': 'no-cache',
        }),
        agent,
      },
      (res) => {
        const status = res.statusCode ?? 502;
        if (status >= 400) {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            if (!closed) {
              handlers.onError(
                new KlueClientError(
                  `Klue Server SSE stream rejected with HTTP ${status}`,
                  status,
                  'sse_rejected',
                  Buffer.concat(chunks).toString('utf8'),
                ),
              );
            }
          });
          return;
        }

        handlers.onOpen?.();
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const joined = dataLines.join('\n').trim();
            if (!joined) continue;
            try {
              const parsed = JSON.parse(joined) as Record<string, unknown>;
              handlers.onEvent(parsed);
            } catch {
              // ignore non-JSON frames
            }
          }
        });

        res.on('end', () => {
          if (!closed) handlers.onClose?.();
        });

        res.on('error', (err) => {
          if (!closed) handlers.onError(err);
        });
      },
    );

    req.on('error', (err) => {
      if (!closed) handlers.onError(err);
    });

    req.end();

    return {
      close: () => {
        closed = true;
        req.destroy();
      },
    };
  }
}

function decodeResponseStream(res: http.IncomingMessage): NodeJS.ReadableStream {
  const encoding = (res.headers['content-encoding'] ?? '').toLowerCase();
  if (encoding === 'gzip') return res.pipe(zlib.createGunzip());
  if (encoding === 'deflate') return res.pipe(zlib.createInflate());
  if (encoding === 'br') return res.pipe(zlib.createBrotliDecompress());
  return res;
}

function extractKlueFailureMessage(parsed: unknown, status: number): string {
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (obj.error === 'fetch' && obj.detail && typeof obj.detail === 'object') {
      const fetchErr = obj.detail as Record<string, unknown>;
      return formatFetchError(fetchErr.type, fetchErr.detail);
    }
    if (typeof obj.detail === 'string' && obj.detail.trim()) {
      return obj.detail;
    }
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error;
    }
  }
  return `Klue Server returned HTTP ${status}`;
}

export function formatFetchError(type: unknown, detail: unknown): string {
  switch (type) {
    case 'bad_credentials':
      return 'The carrier rejected this number and password';
    case 'captcha_unsolved':
      return 'The carrier asked for a captcha that could not be solved';
    case 'captcha_rejected':
      return 'The carrier rejected the captcha code';
    case 'captcha_blocked':
      return typeof detail === 'string'
        ? `Carrier temporarily blocked sign-ins until ${detail}`
        : 'Carrier temporarily blocked sign-ins';
    case 'no_line':
      return `This account has no ${String(detail ?? '')} line`;
    case 'carrier':
      return `Carrier error: ${String(detail ?? 'unknown')}`;
    case 'network':
      return `Network error: ${String(detail ?? 'could not reach carrier')}`;
    case 'unexpected':
      return `Unexpected carrier response: ${String(detail ?? '')}`;
    case 'invalid_number':
      return `Invalid number format: ${String(detail ?? '')}`;
    case 'unsupported':
      return 'This carrier or line type is not supported yet';
    case 'already_added':
      return 'This line is already added to Klue';
    case 'no_password':
      return 'The saved password for this line is missing';
    default:
      return typeof detail === 'string' ? detail : 'Carrier fetch failed';
  }
}
