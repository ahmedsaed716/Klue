import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { PortalConfig } from './config.js';
import { PortalDb } from './db.js';
import { createAuthRouter } from './auth.js';
import { createTelecomRouter } from './routes/telecom.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppInstance {
  app: express.Express;
  db: PortalDb;
  config: PortalConfig;
}

export function createApp(config: PortalConfig, existingDb?: PortalDb): AppInstance {
  const db = existingDb ?? new PortalDb(config);
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Basic health probe for reverse proxies / container orchestrators
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'klue-portal-web',
      authMode: config.authMode,
      now: new Date().toISOString(),
    });
  });

  app.use('/api/auth', createAuthRouter(config, db));
  app.use('/api/telecom', createTelecomRouter(config, db));

  // Serve built Vite SPA in production when dist/client exists
  const clientDir = path.resolve(__dirname, '../client');
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  return { app, db, config };
}
