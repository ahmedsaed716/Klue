import { formatFetchError } from '../klueClient.js';

export type FetchErrorType =
  | 'bad_credentials'
  | 'captcha_unsolved'
  | 'captcha_rejected'
  | 'captcha_blocked'
  | 'no_line'
  | 'carrier'
  | 'network'
  | 'unexpected'
  | 'invalid_number'
  | 'unsupported'
  | 'already_added'
  | 'no_password';

export class CarrierFetchError extends Error {
  public readonly type: FetchErrorType;
  public readonly detail?: unknown;

  constructor(type: FetchErrorType, detail?: unknown) {
    super(formatFetchError(type, detail));
    this.name = 'CarrierFetchError';
    this.type = type;
    this.detail = detail;
  }

  public toRaw(): { type: string; detail?: unknown } {
    return this.detail !== undefined ? { type: this.type, detail: this.detail } : { type: this.type };
  }
}

interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
}

/**
 * Lightweight RFC-compatible cookie jar for carrier browser sessions (WE & Vodafone Keycloak).
 */
export class CookieJar {
  private cookies: StoredCookie[] = [];

  public storeFromResponse(urlStr: string, headers: Headers): void {
    const url = new URL(urlStr);
    const setCookies: string[] =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : headers.get('set-cookie')
          ? [headers.get('set-cookie')!]
          : [];

    for (const raw of setCookies) {
      const parts = raw.split(';').map((p) => p.trim());
      if (parts.length === 0) continue;
      const eq = parts[0].indexOf('=');
      if (eq <= 0) continue;
      const name = parts[0].slice(0, eq).trim();
      const value = parts[0].slice(eq + 1).trim();

      let domain = url.hostname.toLowerCase();
      let cookiePath = '/';
      let expires: number | undefined;

      for (const attr of parts.slice(1)) {
        const idx = attr.indexOf('=');
        const k = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
        const v = idx === -1 ? '' : attr.slice(idx + 1).trim();
        if (k === 'domain' && v) {
          domain = v.replace(/^\./, '').toLowerCase();
        } else if (k === 'path' && v) {
          cookiePath = v;
        } else if (k === 'max-age' && v) {
          const secs = Number(v);
          if (Number.isFinite(secs)) {
            expires = Date.now() + secs * 1000;
          }
        } else if (k === 'expires' && v) {
          const ts = Date.parse(v);
          if (!Number.isNaN(ts)) expires = ts;
        }
      }

      this.cookies = this.cookies.filter(
        (c) => !(c.name === name && c.domain === domain && c.path === cookiePath),
      );
      if (expires !== undefined && expires <= Date.now()) {
        continue;
      }
      this.cookies.push({ name, value, domain, path: cookiePath, expires });
    }
  }

  public headerFor(urlStr: string): string | null {
    const url = new URL(urlStr);
    const host = url.hostname.toLowerCase();
    const now = Date.now();
    this.cookies = this.cookies.filter((c) => c.expires === undefined || c.expires > now);

    const matched = this.cookies.filter((c) => {
      const domainOk = host === c.domain || host.endsWith(`.${c.domain}`);
      const pathOk = url.pathname.startsWith(c.path);
      return domainOk && pathOk;
    });

    if (matched.length === 0) return null;
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

export type ClientProfile = 'chrome' | 'okhttp';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class CarrierHttpSession {
  public readonly jar = new CookieJar();
  private readonly profile: ClientProfile;
  private readonly timeoutMs: number;

  constructor(profile: ClientProfile, timeoutMs = 30000) {
    this.profile = profile;
    this.timeoutMs = timeoutMs;
  }

  public async request(
    url: string,
    opts: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
    } = {},
  ): Promise<{ status: number; headers: Headers; text: string }> {
    const headers = new Headers();
    if (this.profile === 'chrome') {
      headers.set('User-Agent', CHROME_UA);
      headers.set('sec-ch-ua', '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"');
      headers.set('sec-ch-ua-mobile', '?0');
      headers.set('sec-ch-ua-platform', '"Windows"');
    } else {
      headers.set('User-Agent', 'okhttp/4.12.0');
      headers.set('Accept', '*/*');
      headers.set('Accept-Encoding', 'gzip');
    }

    if (opts.headers) {
      for (const [k, v] of Object.entries(opts.headers)) {
        headers.set(k, v);
      }
    }

    const cookieHeader = this.jar.headerFor(url);
    if (cookieHeader && !headers.has('Cookie')) {
      headers.set('Cookie', cookieHeader);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? this.timeoutMs);

    try {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body,
        redirect: 'manual',
        signal: controller.signal,
      });
      this.jar.storeFromResponse(url, res.headers);
      const text = await res.text();
      return { status: res.status, headers: res.headers, text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new CarrierFetchError('network', msg);
    } finally {
      clearTimeout(timer);
    }
  }

  public async postJson(
    url: string,
    payload: unknown,
    headers: Record<string, string> = {},
    what = 'carrier request',
  ): Promise<Record<string, unknown>> {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const res = await this.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body,
    });
    return parseJsonResponse(res.status, res.text, what);
  }

  public async getJson(
    url: string,
    headers: Record<string, string> = {},
    what = 'carrier request',
  ): Promise<unknown> {
    const res = await this.request(url, { method: 'GET', headers });
    return parseJsonAny(res.status, res.text, what);
  }
}

export function parseJsonResponse(
  status: number,
  text: string,
  what: string,
): Record<string, unknown> {
  const parsed = parseJsonAny(status, text, what);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  throw new CarrierFetchError('unexpected', `${what}: expected JSON object (HTTP ${status})`);
}

export function parseJsonAny(status: number, text: string, what: string): unknown {
  if (status >= 500) {
    throw new CarrierFetchError('network', `${what}: carrier returned HTTP ${status}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 140);
    throw new CarrierFetchError(
      'unexpected',
      `${what}: HTTP ${status} non-JSON response: ${snippet}`,
    );
  }
}
