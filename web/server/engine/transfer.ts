import crypto from 'node:crypto';
import { argon2id } from '@noble/hashes/argon2.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import type { Carrier, LineAlertPrefs, LineType, RefreshEvery } from '../../shared/types.js';
import type { RawKlueAccount, RawKlueUsage } from '../normalizer.js';

/**
 * 100% wire-compatible TypeScript port of `crates/klue-core/src/transfer.rs`.
 * Uses Argon2id (m=19456 KiB, t=2, p=1, dkLen=32) + XChaCha20-Poly1305
 * with AAD `klue:<carrier>:<number>` so `.klue` files move seamlessly between
 * Klue Desktop (Rust) and Klue Web Portal (Node.js).
 */

export const KLUE_EXPORT_FORMAT = 'klue-export';
export const KLUE_EXPORT_VERSION = 1;
export const KLUE_MIN_PASSPHRASE = 8;

const KDF = 'argon2id';
const M_COST = 19 * 1024; // 19 MiB in KiB
const T_COST = 2;
const P_COST = 1;
const NONCE_LEN = 24;
const TAG_LEN = 16;

export interface KlueSeal {
  kdf: string;
  m_cost: number;
  t_cost: number;
  p_cost: number;
  salt: string; // base64 of 16 bytes
}

export interface KlueExportLine {
  id?: string;
  carrier: Carrier;
  line: LineType;
  number: string;
  login?: string | null;
  nickname?: string | null;
  owner_name?: string | null;
  refresh?: RefreshEvery | null;
  archived?: boolean;
  alerts?: LineAlertPrefs;
  main_bundle?: string | null;
  usage?: RawKlueUsage | null;
  history?: RawKlueAccount['history'];
  stats?: RawKlueAccount['stats'];
  created_at?: string;
  password?: string; // base64(24-byte nonce || xchacha20poly1305 ciphertext+tag)
}

export interface KlueExportFile {
  format: string;
  version: number;
  exported_at: string;
  app_version: string;
  seal?: KlueSeal;
  lines: KlueExportLine[];
  // Optional portal metadata extensions (ignored by Klue desktop, restored by portal)
  preferences?: unknown;
  globalAlerts?: unknown;
  groups?: unknown;
}

export class TransferError extends Error {
  public readonly code: 'not_an_export' | 'too_new' | 'wrong_passphrase' | 'passphrase_required' | 'seal_failed';

  constructor(
    code: 'not_an_export' | 'too_new' | 'wrong_passphrase' | 'passphrase_required' | 'seal_failed',
    message: string,
  ) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
  }
}

function lineAad(carrier: Carrier, number: string): Uint8Array {
  return new TextEncoder().encode(`klue:${carrier}:${number}`);
}

function deriveKey(seal: KlueSeal, passphrase: string): Uint8Array {
  if (
    seal.kdf !== KDF ||
    !Number.isInteger(seal.m_cost) ||
    seal.m_cost < 1024 ||
    seal.m_cost > 256 * 1024 ||
    !Number.isInteger(seal.t_cost) ||
    seal.t_cost < 1 ||
    seal.t_cost > 10 ||
    !Number.isInteger(seal.p_cost) ||
    seal.p_cost < 1 ||
    seal.p_cost > 4
  ) {
    throw new TransferError('not_an_export', 'Invalid or unsafe KDF parameters in export file');
  }
  const salt = new Uint8Array(Buffer.from(seal.salt, 'base64'));
  if (salt.length < 8) {
    throw new TransferError('not_an_export', 'Invalid salt in export file');
  }
  return argon2id(new TextEncoder().encode(passphrase), salt, {
    m: seal.m_cost,
    t: seal.t_cost,
    p: seal.p_cost,
    dkLen: 32,
  });
}

function sealSecret(key: Uint8Array, aad: Uint8Array, secret: string): string {
  const nonce = new Uint8Array(crypto.randomBytes(NONCE_LEN));
  const cipher = xchacha20poly1305(key, nonce, aad);
  const sealed = cipher.encrypt(new TextEncoder().encode(secret));
  const out = Buffer.concat([Buffer.from(nonce), Buffer.from(sealed)]);
  return out.toString('base64');
}

function openSecret(key: Uint8Array, aad: Uint8Array, sealedB64: string): string {
  const raw = Buffer.from(sealedB64, 'base64');
  if (raw.length < NONCE_LEN + TAG_LEN) {
    throw new TransferError('not_an_export', 'Truncated sealed password');
  }
  const nonce = new Uint8Array(raw.subarray(0, NONCE_LEN));
  const data = new Uint8Array(raw.subarray(NONCE_LEN));
  const cipher = xchacha20poly1305(key, nonce, aad);
  try {
    const plain = cipher.decrypt(data);
    return new TextDecoder().decode(plain);
  } catch {
    throw new TransferError('wrong_passphrase', 'The passphrase is wrong');
  }
}

export function buildKlueExport(params: {
  accounts: Array<{ account: RawKlueAccount; password: string | null }>;
  appVersion: string;
  passphrase?: string | null;
  extras?: { preferences?: unknown; globalAlerts?: unknown; groups?: unknown };
}): KlueExportFile {
  const pass = params.passphrase?.trim() ? params.passphrase : null;
  if (pass && pass.length < KLUE_MIN_PASSPHRASE) {
    throw new TransferError(
      'seal_failed',
      `Passphrase must be at least ${KLUE_MIN_PASSPHRASE} characters`,
    );
  }

  let seal: KlueSeal | undefined;
  let key: Uint8Array | null = null;
  if (pass) {
    seal = {
      kdf: KDF,
      m_cost: M_COST,
      t_cost: T_COST,
      p_cost: P_COST,
      salt: crypto.randomBytes(16).toString('base64'),
    };
    key = deriveKey(seal, pass);
  }

  const lines: KlueExportLine[] = params.accounts.map(({ account, password }) => {
    const line: KlueExportLine = {
      id: account.id,
      carrier: account.carrier,
      line: account.line,
      number: account.number,
      login: account.login ?? null,
      nickname: account.nickname ?? null,
      owner_name: account.owner_name ?? null,
      refresh: account.refresh ?? null,
      archived: Boolean(account.archived),
      alerts: account.alerts,
      main_bundle: account.main_bundle ?? null,
      usage: account.usage ?? null,
      history: account.history ?? { bundles: {} },
      stats: account.stats ?? { bundles: {} },
      created_at: account.created_at,
    };
    if (key && password) {
      line.password = sealSecret(key, lineAad(account.carrier, account.number), password);
    }
    return line;
  });

  return {
    format: KLUE_EXPORT_FORMAT,
    version: KLUE_EXPORT_VERSION,
    exported_at: new Date().toISOString(),
    app_version: params.appVersion,
    ...(seal ? { seal } : {}),
    lines,
    ...(params.extras ?? {}),
  };
}

export function unsealKlueExportPasswords(
  file: { seal?: KlueSeal; lines?: KlueExportLine[] },
  passphrase?: string | null,
): Array<string | null> {
  const lines = Array.isArray(file.lines) ? file.lines : [];
  const hasAnyPassword = lines.some((l) => typeof l.password === 'string' && l.password.length > 0);
  if (!file.seal || !hasAnyPassword) {
    return lines.map((l) => (typeof l.password === 'string' && !file.seal ? l.password : null));
  }
  if (!passphrase) {
    throw new TransferError(
      'passphrase_required',
      'This .klue export contains encrypted passwords. Enter the passphrase to unlock them.',
    );
  }
  const key = deriveKey(file.seal, passphrase);
  return lines.map((line) => {
    if (!line.password) return null;
    return openSecret(key, lineAad(line.carrier, line.number), line.password);
  });
}
