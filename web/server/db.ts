import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import type { Permission, PortalUserRecord } from '../shared/types.js';
import type { PortalConfig } from './config.js';
import { decryptSecret, encryptSecret, isEncryptedPayload } from './crypto.js';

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
