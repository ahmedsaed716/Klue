import type { LineType, Unit } from '../../../shared/types.js';
import type { RawKlueBundle } from '../../normalizer.js';
import { CarrierFetchError } from '../http.js';

export interface CarrierFetchContext {
  /**
   * Automatic offline ONNX solver for WE captchas; declines (returns null) when unsure
   * so WE can be rerolled up to 8 times before prompting a human.
   */
  solveCaptcha?: (imageBytes: Buffer) => Promise<string | null>;
  /**
   * Asks the portal user (and Telegram chats) interactively for a WE captcha image code.
   * Returns null if no user solved it in time or skipped.
   */
  askCaptcha?: (imageBytes: Buffer) => Promise<string | null>;
}

export function onlyDigits(raw: string): string {
  return raw.replace(/\D+/g, '');
}

/**
 * Normalizes Egyptian mobile (`01[0125]\d{8}`) or landline (`0[2-9]\d{7,8}`) numbers,
 * matching `klue_core::format::normalize`.
 */
export function normalizeEgyptianNumber(raw: string, lineType: LineType): string {
  let d = onlyDigits(raw.trim());
  if (d.startsWith('0020')) d = d.slice(4);
  else if (d.startsWith('20') && d.length >= 11) d = d.slice(2);
  if (!d.startsWith('0') && d.length >= 8) {
    d = `0${d}`;
  }

  if (lineType === 'mobile') {
    if (!/^01[0125]\d{8}$/.test(d)) {
      throw new CarrierFetchError(
        'invalid_number',
        `"${raw}" is not a valid Egyptian mobile number (expected 010/011/012/015 + 8 digits)`,
      );
    }
    return d;
  }

  // Landline / Voice: Cairo/Giza 02 + 8 digits, Alex 03 + 7 digits, governorates 0XX + 7 digits
  if (!/^0[2-9]\d{7,8}$/.test(d)) {
    throw new CarrierFetchError(
      'invalid_number',
      `"${raw}" is not a valid Egyptian landline number (include area code, e.g. 0223584417)`,
    );
  }
  return d;
}

export function jsonText(v: unknown): string | null {
  if (typeof v === 'string') {
    const s = v.trim();
    return s.length > 0 ? s : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    return String(v);
  }
  return null;
}

export function jsonNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/,/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function jsonTruthy(v: unknown): boolean {
  if (v === true || v === 1) return true;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'y' || s === 'yes';
  }
  return false;
}

export function epochMs(v: unknown): string | null {
  const n = jsonNum(v);
  if (n === null || n <= 0) return null;
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoDatetime(v: unknown): string | null {
  const s = jsonText(v);
  if (!s) return null;
  // Normalize +0000 -> +00:00 for JS Date parser
  const normalized = s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ts = Date.parse(normalized);
  if (Number.isNaN(ts) || ts <= 0) return null;
  return new Date(ts).toISOString();
}

/**
 * Interprets a Cairo local wall-clock timestamp (UTC+2 standard) into ISO UTC.
 */
export function cairoLocalToIso(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  // Africa/Cairo is UTC+2 (or UTC+3 DST in summer); using UTC+2 keeps consistent exact day boundaries
  const utcMs = Date.UTC(year, month - 1, day, hour - 2, minute, second);
  return new Date(utcMs).toISOString();
}

export function hasArabic(s: string): boolean {
  return /[\u0600-\u06FF]/.test(s);
}

export function arabicOnly(s: string | null | undefined): string | null {
  if (!s) return null;
  const trimmed = s.trim();
  return trimmed && hasArabic(trimmed) ? trimmed : null;
}

export function tidyName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (hasArabic(clean)) return clean;
  // Title-case ALL CAPS English names ("MOSTAFA HASSAN" -> "Mostafa Hassan")
  if (clean === clean.toUpperCase() && /[A-Z]/.test(clean)) {
    return clean
      .split(' ')
      .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
      .join(' ');
  }
  return clean;
}

export function slug(s: string): string {
  let out = '';
  let dash = false;
  for (const ch of s) {
    if (/[a-zA-Z0-9]/.test(ch)) {
      out += ch.toLowerCase();
      dash = false;
    } else if (!dash && out.length > 0) {
      out += '-';
      dash = true;
    }
  }
  return out.replace(/-+$/, '');
}

export function assignKeys(bundles: RawKlueBundle[]): void {
  const seen = new Map<string, number>();
  for (const b of bundles) {
    const s = slug(b.name);
    const base = s || b.kind.toLowerCase();
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    b.key = n === 1 ? base : `${base}#${n}`;
  }
}

function bundleRankSize(b: RawKlueBundle): number {
  return b.unit === 'gb' ? b.total * 1024 : b.total;
}

export function orderBundles(bundles: RawKlueBundle[]): void {
  bundles.sort((a, b) => bundleRankSize(b) - bundleRankSize(a));
  const pos = bundles.findIndex((b) => b.remaining > 0);
  if (pos > 0) {
    const [picked] = bundles.splice(pos, 1);
    bundles.unshift(picked);
  }
}

export function orderGroups(groups: RawKlueBundle[][]): void {
  const groupSize = (g: RawKlueBundle[]) => g.reduce((s, b) => s + bundleRankSize(b), 0);
  groups.sort((a, b) => groupSize(b) - groupSize(a));
  const pos = groups.findIndex((g) => g.some((b) => b.remaining > 0));
  if (pos > 0) {
    const [picked] = groups.splice(pos, 1);
    groups.unshift(picked);
  }
}

export function decodeDataUri(uri: string): Buffer | null {
  const idx = uri.indexOf(',');
  const b64 = idx !== -1 ? uri.slice(idx + 1) : uri;
  const cleaned = b64.replace(/\s+/g, '');
  if (!cleaned) return null;
  try {
    const buf = Buffer.from(cleaned, 'base64');
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

export function cleanCaptchaCode(code: string): string {
  return code.replace(/[^a-zA-Z0-9]/g, '').trim();
}

export function unitRank(unit: Unit, val: number): number {
  return unit === 'gb' ? val * 1024 : val;
}
