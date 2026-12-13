import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import type {
  Carrier,
  LineAlertPrefs,
  LineType,
  Permission,
  PortalUserRecord,
  RefreshEvery,
  ReportPeriod,
  SharedTelecomSettings,
  SpeedTestResult,
} from '../shared/types.js';
import type { PortalConfig } from './config.js';
import { decryptSecret, encryptSecret, isEncryptedPayload } from './crypto.js';
import type { RawKlueAccount } from './normalizer.js';

export interface NativePortalPrefs {
  shared: SharedTelecomSettings;
  serverName: string;
  reportLang: 'en' | 'ar';
  clock: '24h' | '12h';
  reportPeriod: ReportPeriod;
  dailyAt: string;
}

export interface DbTelecomLineRow {
  id: string;
  carrier: Carrier;
  line_type: LineType;
  number: string;
  login: string | null;
  nickname: string | null;
  owner_name: string | null;
  password_enc: string;
  refresh_interval: RefreshEvery | null;
  archived: number;
  main_bundle: string | null;
  alerts_json: string;
  usage_json: string | null;
  last_error_json: string | null;
  last_attempt: string | null;
  blocked_until: string | null;
  fired_json: string;
  history_json: string;
  stats_json: string;
  created_at: string;
  sort_order: number;
}

export interface DbUserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: 'admin' | 'viewer';
  permissions: string; // JSON array
  active: number;
  created_at: string;
}

export interface KlueStoredConnection {
  url: string | null;
  key: string | null;
  envManagedUrl: boolean;
  envManagedKey: boolean;
}

export class PortalDb {
  public readonly sqlite: Database.Database;
  private readonly config: PortalConfig;

  constructor(config: PortalConfig) {
    this.config = config;
    if (config.sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(config.sqlitePath), { recursive: true });
    }
    this.sqlite = new Database(config.sqlitePath);
    this.sqlite.pragma('journal_mode = WAL');
    this.sqlite.pragma('foreign_keys = ON');
    this.migrate();
    this.seedDefaults();
  }

  private migrate(): void {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
        permissions TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS telecom_lines (
        id TEXT PRIMARY KEY,
        carrier TEXT NOT NULL,
        line_type TEXT NOT NULL,
        number TEXT NOT NULL,
        login TEXT,
        nickname TEXT,
        owner_name TEXT,
        password_enc TEXT NOT NULL,
        refresh_interval TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        main_bundle TEXT,
        alerts_json TEXT NOT NULL,
        usage_json TEXT,
        last_error_json TEXT,
        last_attempt TEXT,
        blocked_until TEXT,
        fired_json TEXT NOT NULL DEFAULT '[]',
        history_json TEXT NOT NULL DEFAULT '{"bundles":{}}',
        stats_json TEXT NOT NULL DEFAULT '{"bundles":{}}',
        created_at TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_telecom_lines_unique
        ON telecom_lines(carrier, line_type, number);

      CREATE TABLE IF NOT EXISTS speed_tests (
        id TEXT PRIMARY KEY,
        line_id TEXT,
        line_label TEXT,
        download_mbps REAL NOT NULL,
        upload_mbps REAL NOT NULL,
        ping_ms REAL NOT NULL,
        jitter_ms REAL NOT NULL,
        bytes_used INTEGER NOT NULL DEFAULT 0,
        server_location TEXT,
        public_ip TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_speed_tests_created
        ON speed_tests(created_at DESC);
    `);
  }

  private seedDefaults(): void {
    if (this.config.authMode === 'sso') {
      return;
    }
    const row = this.sqlite.prepare('SELECT COUNT(*) as count FROM users').get() as {
      count: number;
    };
    if (row.count > 0) {
      return;
    }
    const now = new Date().toISOString();
    const adminHash = bcrypt.hashSync(this.config.adminPassword, 10);
    this.sqlite
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, role, permissions, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        crypto.randomUUID(),
        this.config.adminEmail.toLowerCase(),
        this.config.adminName,
        adminHash,
        'admin',
        JSON.stringify(['telecom_view', 'telecom_manage']),
        now,
      );
  }

  public close(): void {
    this.sqlite.close();
  }

  // ── Users ───────────────────────────────────────────────────────────────────

  public findUserByEmail(email: string): DbUserRow | undefined {
    return this.sqlite
      .prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE')
      .get(email.trim().toLowerCase()) as DbUserRow | undefined;
  }

  public findUserById(id: string): DbUserRow | undefined {
    return this.sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | DbUserRow
      | undefined;
  }

  public listUsers(): PortalUserRecord[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM users ORDER BY created_at ASC')
      .all() as DbUserRow[];
    return rows.map(toUserRecord);
  }

  public createUser(input: {
    email: string;
    name: string;
    password: string;
    role: 'admin' | 'viewer';
    permissions?: Permission[];
  }): PortalUserRecord {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const hash = bcrypt.hashSync(input.password, 10);
    const perms: Permission[] =
      input.permissions && input.permissions.length > 0
        ? normalizePermissions(input.role, input.permissions)
        : input.role === 'admin'
          ? ['telecom_view', 'telecom_manage']
          : ['telecom_view'];

    this.sqlite
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, role, permissions, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        id,
        input.email.trim().toLowerCase(),
        input.name.trim(),
        hash,
        input.role,
        JSON.stringify(perms),
        now,
      );

    return toUserRecord(this.findUserById(id)!);
  }

  public updateUser(
    id: string,
    patch: {
      name?: string;
      role?: 'admin' | 'viewer';
      permissions?: Permission[];
      active?: boolean;
      password?: string;
    },
  ): PortalUserRecord | null {
    const existing = this.findUserById(id);
    if (!existing) return null;

    const nextRole = patch.role ?? existing.role;
    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextActive = patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active;
    const currentPerms = safeParsePermissions(existing.permissions);
    const nextPerms =
      patch.permissions !== undefined
        ? normalizePermissions(nextRole, patch.permissions)
        : patch.role !== undefined
          ? nextRole === 'admin'
            ? (['telecom_view', 'telecom_manage'] as Permission[])
            : (['telecom_view'] as Permission[])
          : currentPerms;
    const nextHash =
      patch.password && patch.password.length > 0
        ? bcrypt.hashSync(patch.password, 10)
        : existing.password_hash;

    this.sqlite
      .prepare(
        `UPDATE users SET name = ?, role = ?, permissions = ?, active = ?, password_hash = ? WHERE id = ?`,
      )
      .run(nextName, nextRole, JSON.stringify(nextPerms), nextActive, nextHash, id);

    return toUserRecord(this.findUserById(id)!);
  }

  public deleteUser(id: string): boolean {
    const info = this.sqlite.prepare('DELETE FROM users WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // ── Settings & AES-256-GCM Secrets ──────────────────────────────────────────

  public getSetting(key: string): string | null {
    const row = this.sqlite
      .prepare('SELECT value, encrypted FROM settings WHERE key = ?')
      .get(key) as { value: string; encrypted: number } | undefined;
    if (!row) return null;
    if (row.encrypted === 1 || isEncryptedPayload(row.value)) {
      if (!this.config.masterEncryptionKey) {
        throw new Error(
          'MASTER_ENCRYPTION_KEY is required to decrypt stored portal secrets',
        );
      }
      return decryptSecret(row.value, this.config.masterEncryptionKey);
    }
    return row.value;
  }

  public setSetting(key: string, value: string | null, encrypt = false): void {
    if (value === null || value.trim() === '') {
      this.sqlite.prepare('DELETE FROM settings WHERE key = ?').run(key);
      return;
    }
    let stored = value.trim();
    let encryptedFlag = 0;
    if (encrypt) {
      if (!this.config.masterEncryptionKey) {
        throw new Error(
          'MASTER_ENCRYPTION_KEY must be configured to store secrets locally in SQLite',
        );
      }
      stored = encryptSecret(stored, this.config.masterEncryptionKey);
      encryptedFlag = 1;
    }
    this.sqlite
      .prepare(
        `INSERT INTO settings (key, value, encrypted, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, encrypted = excluded.encrypted, updated_at = excluded.updated_at`,
      )
      .run(key, stored, encryptedFlag, new Date().toISOString());
  }

  public deleteSetting(key: string): void {
    this.sqlite.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  /**
   * Resolves Klue Server connection settings.
   * Environment variables ALWAYS take priority and are NEVER decrypted.
   */
  public getKlueConnection(): KlueStoredConnection {
    const envManagedUrl = Boolean(this.config.klueServerUrl);
    const envManagedKey = Boolean(this.config.klueServerKey);

    const url = envManagedUrl
      ? this.config.klueServerUrl
      : this.getSetting('klue_server_url');

    let key: string | null = null;
    if (envManagedKey) {
      key = this.config.klueServerKey;
    } else {
      try {
        key = this.getSetting('klue_server_key');
      } catch {
        key = null;
      }
    }

    return { url, key, envManagedUrl, envManagedKey };
  }

  public saveKlueConnection(input: { url?: string | null; key?: string | null }): void {
    if (!this.config.klueServerUrl && input.url !== undefined) {
      this.setSetting('klue_server_url', input.url, false);
    }
    if (!this.config.klueServerKey && input.key !== undefined) {
      this.setSetting('klue_server_key', input.key, true);
    }
  }

  // ── Native Telecom Engine Storage (SQLite + AES-256-GCM Password Vault) ────

  public getNativePrefs(): NativePortalPrefs {
    const defaults: NativePortalPrefs = {
      shared: {
        refresh: '1h',
        carrierOrder: ['we', 'vodafone', 'orange', 'etisalat'],
        vatIncluded: false,
        consolidate: true,
      },
      serverName: 'Klue Portal (Node.js Native)',
      reportLang: 'en',
      clock: '24h',
      reportPeriod: 'cycle',
      dailyAt: '21:30',
    };
    const raw = this.getSetting('native_telecom_prefs');
    if (!raw) return defaults;
    try {
      const parsed = JSON.parse(raw) as Partial<NativePortalPrefs>;
      return {
        shared: {
          refresh: parsed.shared?.refresh ?? defaults.shared.refresh,
          carrierOrder: parsed.shared?.carrierOrder ?? defaults.shared.carrierOrder,
          vatIncluded: Boolean(parsed.shared?.vatIncluded),
          consolidate: parsed.shared?.consolidate ?? true,
        },
        serverName: parsed.serverName || defaults.serverName,
        reportLang: parsed.reportLang === 'ar' ? 'ar' : 'en',
        clock: parsed.clock === '12h' ? '12h' : '24h',
        reportPeriod: parsed.reportPeriod ?? 'cycle',
        dailyAt: parsed.dailyAt || '21:30',
      };
    } catch {
      return defaults;
    }
  }

  public saveNativePrefs(prefs: NativePortalPrefs): void {
    this.setSetting('native_telecom_prefs', JSON.stringify(prefs), false);
  }

  public listTelecomLines(): Array<{ account: RawKlueAccount; row: DbTelecomLineRow }> {
    const rows = this.sqlite
      .prepare('SELECT * FROM telecom_lines ORDER BY sort_order ASC, created_at ASC')
      .all() as DbTelecomLineRow[];
    return rows.map((row) => ({ row, account: rowToRawAccount(row) }));
  }

  public getTelecomLine(id: string): { account: RawKlueAccount; row: DbTelecomLineRow } | null {
    const row = this.sqlite
      .prepare('SELECT * FROM telecom_lines WHERE id = ?')
      .get(id) as DbTelecomLineRow | undefined;
    if (!row) return null;
    return { row, account: rowToRawAccount(row) };
  }

  public findTelecomLineByNumber(
    carrier: Carrier,
    lineType: LineType,
    number: string,
  ): DbTelecomLineRow | undefined {
    return this.sqlite
      .prepare(
        'SELECT * FROM telecom_lines WHERE carrier = ? AND line_type = ? AND number = ?',
      )
      .get(carrier, lineType, number) as DbTelecomLineRow | undefined;
  }

  public getTelecomPassword(id: string): string | null {
    const row = this.sqlite
      .prepare('SELECT password_enc FROM telecom_lines WHERE id = ?')
      .get(id) as { password_enc: string } | undefined;
    if (!row || !row.password_enc) return null;
    return decryptSecret(row.password_enc, this.config.masterEncryptionKey);
  }

  public insertTelecomLine(input: {
    id?: string;
    carrier: Carrier;
    lineType: LineType;
    number: string;
    login?: string | null;
    nickname?: string | null;
    ownerName?: string | null;
    password: string;
    alerts: LineAlertPrefs;
    usage: unknown;
    history?: unknown;
    stats?: unknown;
  }): string {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const encryptedPw = encryptSecret(input.password, this.config.masterEncryptionKey);
    const maxRow = this.sqlite
      .prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM telecom_lines')
      .get() as { m: number };

    this.sqlite
      .prepare(
        `INSERT INTO telecom_lines (
          id, carrier, line_type, number, login, nickname, owner_name, password_enc,
          refresh_interval, archived, main_bundle, alerts_json, usage_json,
          last_error_json, last_attempt, blocked_until, fired_json, history_json, stats_json,
          created_at, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, ?, NULL, ?, NULL, '[]', ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.carrier,
        input.lineType,
        input.number,
        input.login ?? null,
        input.nickname ?? null,
        input.ownerName ?? null,
        encryptedPw,
        JSON.stringify(input.alerts),
        input.usage ? JSON.stringify(input.usage) : null,
        now,
        JSON.stringify(input.history ?? { bundles: {} }),
        JSON.stringify(input.stats ?? { bundles: {} }),
        now,
        maxRow.m + 1,
      );
    return id;
  }

  public updateTelecomLineState(
    id: string,
    patch: {
      ownerName?: string | null;
      usage?: unknown;
      lastError?: { type: string; detail?: unknown } | null;
      lastAttempt?: string | null;
      blockedUntil?: string | null;
      alerts?: LineAlertPrefs;
      fired?: string[];
      history?: unknown;
      stats?: unknown;
    },
  ): void {
    const existing = this.getTelecomLine(id);
    if (!existing) return;
    const r = existing.row;
    this.sqlite
      .prepare(
        `UPDATE telecom_lines SET
          owner_name = ?,
          usage_json = ?,
          last_error_json = ?,
          last_attempt = ?,
          blocked_until = ?,
          alerts_json = ?,
          fired_json = ?,
          history_json = ?,
          stats_json = ?
         WHERE id = ?`,
      )
      .run(
        patch.ownerName !== undefined ? patch.ownerName : r.owner_name,
        patch.usage !== undefined ? JSON.stringify(patch.usage) : r.usage_json,
        patch.lastError !== undefined
          ? patch.lastError
            ? JSON.stringify(patch.lastError)
            : null
          : r.last_error_json,
        patch.lastAttempt !== undefined ? patch.lastAttempt : r.last_attempt,
        patch.blockedUntil !== undefined ? patch.blockedUntil : r.blocked_until,
        patch.alerts !== undefined ? JSON.stringify(patch.alerts) : r.alerts_json,
        patch.fired !== undefined ? JSON.stringify(patch.fired) : r.fired_json,
        patch.history !== undefined ? JSON.stringify(patch.history) : r.history_json,
        patch.stats !== undefined ? JSON.stringify(patch.stats) : r.stats_json,
        id,
      );
  }

  public updateTelecomLineMeta(
    id: string,
    patch: {
      nickname?: string | null;
      refreshInterval?: RefreshEvery | null;
      archived?: boolean;
      mainBundle?: string | null;
      alerts?: LineAlertPrefs;
    },
  ): boolean {
    const existing = this.getTelecomLine(id);
    if (!existing) return false;
    const r = existing.row;
    this.sqlite
      .prepare(
        `UPDATE telecom_lines SET
          nickname = ?,
          refresh_interval = ?,
          archived = ?,
          main_bundle = ?,
          alerts_json = ?
         WHERE id = ?`,
      )
      .run(
        patch.nickname !== undefined ? (patch.nickname?.trim() || null) : r.nickname,
        patch.refreshInterval !== undefined ? patch.refreshInterval : r.refresh_interval,
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : r.archived,
        patch.mainBundle !== undefined ? patch.mainBundle : r.main_bundle,
        patch.alerts !== undefined ? JSON.stringify(patch.alerts) : r.alerts_json,
        id,
      );
    return true;
  }

  public updateTelecomPassword(id: string, password: string): boolean {
    const existing = this.getTelecomLine(id);
    if (!existing) return false;
    if (!this.config.masterEncryptionKey) {
      throw new Error('MASTER_ENCRYPTION_KEY must be configured to store carrier passwords');
    }
    const passwordEnc = password ? encryptSecret(password, this.config.masterEncryptionKey) : '';
    const res = this.sqlite
      .prepare('UPDATE telecom_lines SET password_enc = ? WHERE id = ?')
      .run(passwordEnc, id);
    return res.changes > 0;
  }

  public deleteTelecomLine(id: string): boolean {
    const res = this.sqlite.prepare('DELETE FROM telecom_lines WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // ── Speed Test History ──────────────────────────────────────────────────────

  public insertSpeedTest(input: Omit<SpeedTestResult, 'id' | 'createdAt'>): SpeedTestResult {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.sqlite
      .prepare(
        `INSERT INTO speed_tests (
          id, line_id, line_label, download_mbps, upload_mbps,
          ping_ms, jitter_ms, bytes_used, server_location, public_ip, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.lineId ?? null,
        input.lineLabel ?? null,
        input.downloadMbps,
        input.uploadMbps,
        input.pingMs,
        input.jitterMs,
        Math.round(input.bytesUsed || 0),
        input.serverLocation ?? null,
        input.publicIp ?? null,
        createdAt,
      );
    return { id, ...input, createdAt };
  }

  public listSpeedTests(limit = 50, lineId?: string): SpeedTestResult[] {
    const cap = Math.min(200, Math.max(1, limit));
    type Row = {
      id: string;
      line_id: string | null;
      line_label: string | null;
      download_mbps: number;
      upload_mbps: number;
      ping_ms: number;
      jitter_ms: number;
      bytes_used: number;
      server_location: string | null;
      public_ip: string | null;
      created_at: string;
    };
    const rows = (
      lineId
        ? this.sqlite
            .prepare(
              'SELECT * FROM speed_tests WHERE line_id = ? ORDER BY created_at DESC LIMIT ?',
            )
            .all(lineId, cap)
        : this.sqlite
            .prepare('SELECT * FROM speed_tests ORDER BY created_at DESC LIMIT ?')
            .all(cap)
    ) as Row[];

    return rows.map((r) => ({
      id: r.id,
      lineId: r.line_id,
      lineLabel: r.line_label,
      downloadMbps: r.download_mbps,
      uploadMbps: r.upload_mbps,
      pingMs: r.ping_ms,
      jitterMs: r.jitter_ms,
      bytesUsed: r.bytes_used,
      serverLocation: r.server_location,
      publicIp: r.public_ip,
      createdAt: r.created_at,
    }));
  }

  public deleteSpeedTest(id: string): boolean {
    const res = this.sqlite.prepare('DELETE FROM speed_tests WHERE id = ?').run(id);
    return res.changes > 0;
  }
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToRawAccount(row: DbTelecomLineRow): RawKlueAccount {
  return {
    id: row.id,
    carrier: row.carrier,
    line: row.line_type,
    number: row.number,
    login: row.login,
    nickname: row.nickname,
    owner_name: row.owner_name,
    refresh: row.refresh_interval,
    archived: row.archived === 1,
    alerts: safeJson<LineAlertPrefs>(row.alerts_json, {
      bundles: {},
      renewal: { enabled: true, value: 2, unit: 'days' },
      renewal_day: false,
    }),
    usage: safeJson(row.usage_json, null),
    last_error: safeJson(row.last_error_json, null),
    last_attempt: row.last_attempt,
    blocked_until: row.blocked_until,
    created_at: row.created_at,
    main_bundle: row.main_bundle,
    history: safeJson(row.history_json, { bundles: {} }),
    stats: safeJson(row.stats_json, { bundles: {} }),
  };
}

function safeParsePermissions(raw: string): Permission[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (p): p is Permission => p === 'telecom_view' || p === 'telecom_manage',
      );
    }
  } catch {
    // ignore
  }
  return ['telecom_view'];
}

function normalizePermissions(
  role: 'admin' | 'viewer',
  perms: Permission[],
): Permission[] {
  const set = new Set<Permission>();
  for (const p of perms) {
    if (p === 'telecom_view' || p === 'telecom_manage') {
      set.add(p);
    }
  }
  if (role === 'admin' || set.has('telecom_manage')) {
    set.add('telecom_view');
  }
  if (role === 'admin') {
    set.add('telecom_manage');
  }
  return Array.from(set);
}

function toUserRecord(row: DbUserRow): PortalUserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    permissions: safeParsePermissions(row.permissions),
    active: row.active === 1,
    createdAt: row.created_at,
  };
}
