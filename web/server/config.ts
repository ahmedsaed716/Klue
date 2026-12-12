import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import type { AuthMode, BrandTheme } from '../shared/types.js';

dotenv.config();

export interface PortalConfig {
  port: number;
  nodeEnv: string;
  sqlitePath: string;
  authMode: AuthMode;
  jwtSecret: string;
  jwtExpiresIn: string;
  masterEncryptionKey: string | null;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
  klueServerUrl: string | null;
  klueServerKey: string | null;
  klueDeviceId: string;
  klueDeviceName: string;
  defaultBrand: BrandTheme;
}

function parseAuthMode(raw: string | undefined): AuthMode {
  const val = (raw ?? 'hybrid').trim().toLowerCase();
  if (val === 'standalone' || val === 'sso' || val === 'hybrid') {
    return val;
  }
  return 'hybrid';
}

function parseBrand(raw: string | undefined): BrandTheme {
  return (raw ?? 'odoo').trim().toLowerCase() === 'paradigm' ? 'paradigm' : 'odoo';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PortalConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const jwtSecret =
    env.JWT_SECRET?.trim() ||
    (nodeEnv === 'production'
      ? ''
      : 'klue-portal-dev-jwt-secret-change-in-production');

  if (!jwtSecret) {
    throw new Error('JWT_SECRET must be set in production');
  }

  const sqlitePath = path.resolve(env.SQLITE_PATH?.trim() || './data/portal.db');
  const klueServerUrl = env.KLUE_SERVER_URL?.trim() || null;
  const klueServerKey = (env.KLUE_SERVER_KEY ?? env.KLUE_KEY)?.trim() || null;
  const masterEncryptionKey = env.MASTER_ENCRYPTION_KEY?.trim() || null;

  // Stable device ID derived from hostname/cwd or explicit env var so klue-server tracks this portal as one device
  const deviceSeed = env.KLUE_DEVICE_ID?.trim() || `${process.cwd()}:klue-web-portal`;
  const klueDeviceId =
    env.KLUE_DEVICE_ID?.trim() ||
    `web-${crypto.createHash('sha256').update(deviceSeed).digest('hex').slice(0, 16)}`;

  return {
    port: Number(env.PORT ?? 4010) || 4010,
    nodeEnv,
    sqlitePath,
    authMode: parseAuthMode(env.AUTH_MODE),
    jwtSecret,
    jwtExpiresIn: env.JWT_EXPIRES_IN?.trim() || '12h',
    masterEncryptionKey,
    adminEmail: env.ADMIN_EMAIL?.trim() || 'admin@klue.local',
    adminPassword: env.ADMIN_PASSWORD?.trim() || 'admin123',
    adminName: env.ADMIN_NAME?.trim() || 'Portal Admin',
    klueServerUrl,
    klueServerKey,
    klueDeviceId,
    klueDeviceName: env.KLUE_DEVICE_NAME?.trim() || 'Klue Web Portal',
    defaultBrand: parseBrand(env.DEFAULT_BRAND),
  };
}
