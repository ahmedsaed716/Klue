import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { PortalConfig } from './config.js';
import { PortalDb } from './db.js';
import { createAuthRouter } from './auth.js';
import { createSophosRouter } from './sophos.js';
import { GatewayFailoverManager } from './engine/gatewayFailover.js';
import { createTelecomRouter } from './routes/telecom.js';
import {
  defaultCarrierFetcher,
  NativeTelecomEngine,
  type CarrierFetcher,
} from './engine/nativeEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppInstance {
  app: express.Express;
  db: PortalDb;
  config: PortalConfig;
  nativeEngine?: NativeTelecomEngine;
  close: () => void;
}

export interface CreateAppOptions {
  existingDb?: PortalDb;
  carrierFetcher?: CarrierFetcher;
  enableScheduler?: boolean;
}

export function createApp(config: PortalConfig, options: CreateAppOptions = {}): AppInstance {
  const db = options.existingDb ?? new PortalDb(config);
  const nativeEngine =
    config.engineMode === 'native'
      ? new NativeTelecomEngine(
          db,
          options.carrierFetcher ?? defaultCarrierFetcher,
          options.enableScheduler ?? config.nodeEnv !== 'test',
        )
      : undefined;

  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'klue-portal-web',
      engineMode: config.engineMode,
      authMode: config.authMode,
      now: new Date().toISOString(),
    });
  });

  const gatewayFailover = new GatewayFailoverManager(
    db,
    nativeEngine,
    options.enableScheduler ?? config.nodeEnv !== 'test',
  );

  app.use('/api/auth', createAuthRouter(config, db));
  app.use('/api/telecom', createTelecomRouter(config, db, nativeEngine));
  app.use('/api/sophos', createSophosRouter(config, db, gatewayFailover));

  const clientDir = path.resolve(__dirname, '../client');
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  return {
    app,
    db,
    config,
    nativeEngine,
    close: () => {
      void gatewayFailover.close();
      nativeEngine?.close();
      db.close();
    },
  };
}
