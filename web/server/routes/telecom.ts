import { Router } from 'express';
import type { Request, Response } from 'express';
import type {
  AddLinePayload,
  RefreshEvery,
  ReportPeriod,
  SharedTelecomSettings,
  TelecomLinesResponse,
  TelecomSettingsResponse,
  TelecomStatusResponse,
  UpdateLinePayload,
} from '../../shared/types.js';
import type { PortalConfig } from '../config.js';
import type { PortalDb } from '../db.js';
import { createAuthMiddleware } from '../auth.js';
import {
  KlueClient,
  KlueClientError,
  parseKlueKey,
  resolveKlueEndpoint,
} from '../klueClient.js';
import {
  normalizeHealthResponse,
  normalizeSyncResponse,
  type RawKlueHealth,
  type RawKlueSync,
  type RawKlueUsage,
} from '../normalizer.js';

interface RawKlueServerSettings {
  name: string;
  lang: 'en' | 'ar';
  clock: '24h' | '12h';
  proxy: Record<string, unknown>;
  telegram: Record<string, unknown>;
  email: Record<string, unknown>;
  webhooks: unknown[];
  report: {
    period: ReportPeriod;
    daily_at: string;
  };
  secrets: string[];
}

export function createTelecomRouter(config: PortalConfig, db: PortalDb): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(config, db);

  function getClient(): {
    client: KlueClient | null;
    host: string | null;
    envManaged: boolean;
    conn: ReturnType<PortalDb['getKlueConnection']>;
  } {
    const conn = db.getKlueConnection();
    const endpoint = resolveKlueEndpoint(conn.url, conn.key);
    const envManaged = conn.envManagedUrl || conn.envManagedKey;
    if (!endpoint) {
      return { client: null, host: conn.url, envManaged, conn };
    }
    const client = new KlueClient(endpoint, {
      deviceId: config.klueDeviceId,
      deviceName: config.klueDeviceName,
    });
    return { client, host: endpoint.baseUrl.host, envManaged, conn };
  }

  function handleKlueError(res: Response, err: unknown): void {
    if (err instanceof KlueClientError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        detail: err.body,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected proxy error';
    res.status(502).json({ error: message, code: 'proxy_error' });
  }

  // ── GET /api/telecom/status ─────────────────────────────────────────────────
  router.get(
    '/status',
    requireAuth(),
    requirePermission('telecom_view'),
    async (_req, res) => {
      const { client, host, envManaged } = getClient();
      if (!client) {
        const unconfigured: TelecomStatusResponse = {
          connected: false,
          configured: false,
          klueHost: host,
          envManaged,
          error: 'Klue Server URL and key are not configured yet',
          serverName: null,
          version: null,
          startedAt: null,
          now: null,
          linesCount: 0,
          failingCount: 0,
          failingIds: [],
          lastRefresh: null,
          offline: false,
          timeZone: null,
          diskFree: null,
          problems: [],
          devices: [],
          host: null,
          storage: null,
        };
        res.json(unconfigured);
        return;
      }

      try {
        const { data } = await client.requestJson<RawKlueHealth>('GET', '/v1/health', undefined, 10000);
        res.json(normalizeHealthResponse(data, host ?? '', envManaged));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to connect to Klue Server';
        const offline: TelecomStatusResponse = {
          connected: false,
          configured: true,
          klueHost: host,
          envManaged,
          error: message,
          serverName: null,
          version: null,
          startedAt: null,
          now: null,
          linesCount: 0,
          failingCount: 0,
          failingIds: [],
          lastRefresh: null,
          offline: true,
          timeZone: null,
          diskFree: null,
          problems: [],
          devices: [],
          host: null,
          storage: null,
        };
        res.json(offline);
      }
    },
  );

  // ── GET /api/telecom/lines ──────────────────────────────────────────────────
  router.get(
    '/lines',
    requireAuth(),
    requirePermission('telecom_view'),
    async (_req, res) => {
      const { client } = getClient();
      const emptySettings: SharedTelecomSettings = {
        refresh: '1h',
        carrierOrder: ['we', 'vodafone', 'orange', 'etisalat'],
        vatIncluded: false,
        consolidate: true,
      };
      if (!client) {
        const payload: TelecomLinesResponse = {
          connected: false,
          configured: false,
          error: 'Klue Server is not configured',
          epoch: null,
          rev: 0,
          refreshing: [],
          refreshingAll: false,
          settings: emptySettings,
          lines: [],
        };
        res.json(payload);
        return;
      }

      try {
        const { data } = await client.requestJson<RawKlueSync>('GET', '/v1/sync', undefined, 20000);
        res.json(normalizeSyncResponse(data));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to sync lines from Klue Server';
        const payload: TelecomLinesResponse = {
          connected: false,
          configured: true,
          error: message,
          epoch: null,
          rev: 0,
          refreshing: [],
          refreshingAll: false,
          settings: emptySettings,
          lines: [],
        };
        res.json(payload);
      }
    },
  );

  // ── POST /api/telecom/lines ─────────────────────────────────────────────────
  router.post(
    '/lines',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req: Request, res: Response) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      const body = req.body as Partial<AddLinePayload>;
      const carrier = body.carrier;
      const lineType = body.lineType;
      const number = typeof body.number === 'string' ? body.number.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const nickname =
        typeof body.nickname === 'string' && body.nickname.trim()
          ? body.nickname.trim()
          : null;

      if (
        !carrier ||
        !['we', 'vodafone', 'orange'].includes(carrier) ||
        !lineType ||
        !['mobile', 'landline', 'voice'].includes(lineType) ||
        !number ||
        !password
      ) {
        res.status(400).json({
          error: 'carrier (we|vodafone|orange), lineType (mobile|landline|voice), number, and password are required',
        });
        return;
      }

      try {
        // Step 1: Verify credentials & fetch initial usage via Klue Server
        const { data: usage } = await client.requestJson<RawKlueUsage>(
          'POST',
          '/v1/lines/verify',
          {
            carrier,
            line: lineType,
            number,
            password,
          },
          90000,
        );

        if (body.verifyOnly) {
          res.json({ verified: true, usage });
          return;
        }

        // Step 2: Persist line & sealed password in Klue Server's vault
        const { data: added } = await client.requestJson<{ id: string }>(
          'POST',
          '/v1/lines',
          {
            carrier,
            line: lineType,
            number,
            password,
            nickname,
            usage,
          },
          30000,
        );

        res.status(201).json({
          id: added.id,
          carrier,
          lineType,
          number,
          nickname,
          packageName: usage.package_name ?? null,
        });
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── POST /api/telecom/lines/:id/refresh ─────────────────────────────────────
  router.post(
    '/lines/:id/refresh',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }
      const id = String(req.params.id).trim();
      if (!id) {
        res.status(400).json({ error: 'Line id is required' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/refresh', { ids: [id] }, 15000);
        res.status(202).json({ accepted: true, ids: [id] });
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── POST /api/telecom/refresh-all ───────────────────────────────────────────
  router.post(
    '/refresh-all',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (_req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/refresh', { ids: null }, 15000);
        res.status(202).json({ accepted: true, all: true });
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── PATCH /api/telecom/lines/:id ────────────────────────────────────────────
  router.patch(
    '/lines/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }
      const id = String(req.params.id).trim();
      const body = req.body as UpdateLinePayload;
      const ops: Array<Record<string, unknown>> = [];

      if (body.nickname !== undefined) {
        ops.push({ op: 'rename', id, nickname: String(body.nickname ?? '') });
      }
      if (body.refresh !== undefined) {
        ops.push({ op: 'set_refresh', id, every: body.refresh });
      }
      if (body.archived !== undefined) {
        ops.push({ op: 'set_archived', id, archived: Boolean(body.archived) });
      }
      if (body.mainBundle !== undefined) {
        ops.push({ op: 'set_main_bundle', id, bundle: body.mainBundle });
      }
      if (body.alerts !== undefined) {
        ops.push({ op: 'set_alerts', id, alerts: body.alerts });
      }
      if (body.reminderOn !== undefined) {
        ops.push({ op: 'set_reminder', id, on: Boolean(body.reminderOn) });
      }

      if (ops.length === 0) {
        res.status(400).json({ error: 'No valid line updates provided' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/ops', ops, 15000);
        res.json({ ok: true, id, applied: ops.length });
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── DELETE /api/telecom/lines/:id ───────────────────────────────────────────
  router.delete(
    '/lines/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }
      const id = String(req.params.id).trim();
      if (!id) {
        res.status(400).json({ error: 'Line id is required' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/ops', [{ op: 'remove_account', id }], 15000);
        res.status(204).end();
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── POST /api/telecom/captcha/:id ───────────────────────────────────────────
  router.post(
    '/captcha/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }
      const id = String(req.params.id).trim();
      const rawCode = req.body?.code;
      const code =
        typeof rawCode === 'string' && rawCode.trim().length > 0 ? rawCode.trim() : null;

      try {
        const result = await client.requestJson(
          'POST',
          `/v1/captcha/${encodeURIComponent(id)}`,
          { code },
          15000,
        );
        if (result.status === 404) {
          res.status(404).json({ error: 'Captcha challenge expired or already answered' });
          return;
        }
        res.status(204).end();
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── GET /api/telecom/report ─────────────────────────────────────────────────
  router.get(
    '/report',
    requireAuth({ allowQueryToken: true }),
    requirePermission('telecom_view'),
    async (req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      const params = new URLSearchParams();
      if (req.query.lang === 'en' || req.query.lang === 'ar') {
        params.set('lang', req.query.lang);
      }
      if (
        req.query.period === 'cycle' ||
        req.query.period === 'week' ||
        req.query.period === 'month'
      ) {
        params.set('period', req.query.period);
      }
      const query = params.toString() ? `?${params.toString()}` : '';

      try {
        const report = await client.requestBinary('GET', `/v1/report${query}`, 60000);
        res.setHeader('Content-Type', report.contentType || 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          report.contentDisposition || 'attachment; filename="klue-report.pdf"',
        );
        res.setHeader('Cache-Control', 'no-store');
        res.send(report.buffer);
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  // ── GET /api/telecom/events (SSE proxy) ─────────────────────────────────────
  router.get(
    '/events',
    requireAuth({ allowQueryToken: true }),
    requirePermission('telecom_view'),
    (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const canManage =
        req.user?.role.toLowerCase() === 'super_admin' ||
        Boolean(req.user?.permissions.includes('telecom_manage'));

      const writeEvent = (payload: Record<string, unknown>) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };

      const { client } = getClient();
      if (!client) {
        writeEvent({ type: 'status', connected: false, configured: false });
        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(': keepalive\n\n');
        }, 20000);
        req.on('close', () => clearInterval(keepAlive));
        return;
      }

      let upstream: { close: () => void } | null = null;
      let reconnectTimer: NodeJS.Timeout | null = null;
      let closed = false;

      const connectUpstream = () => {
        if (closed) return;
        const latest = getClient();
        if (!latest.client) {
          writeEvent({ type: 'status', connected: false, configured: false });
          return;
        }
        upstream = latest.client.openEventStream({
          onOpen: () => {
            writeEvent({ type: 'status', connected: true, configured: true });
          },
          onEvent: (event) => {
            // Only forward interactive WE captcha challenges to users who can solve them
            if ((event.type === 'captcha' || event.type === 'captcha_done') && !canManage) {
              return;
            }
            writeEvent(event);
          },
          onError: (err) => {
            writeEvent({
              type: 'status',
              connected: false,
              configured: true,
              error: err.message,
            });
            if (!closed) {
              reconnectTimer = setTimeout(connectUpstream, 5000);
            }
          },
          onClose: () => {
            writeEvent({ type: 'status', connected: false, configured: true });
            if (!closed) {
              reconnectTimer = setTimeout(connectUpstream, 3000);
            }
          },
        });
      };

      connectUpstream();

      const keepAlive = setInterval(() => {
        if (!res.writableEnded) {
          res.write(': keepalive\n\n');
        }
      }, 15000);

      req.on('close', () => {
        closed = true;
        clearInterval(keepAlive);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        upstream?.close();
      });
    },
  );

  // ── GET /api/telecom/settings ───────────────────────────────────────────────
  router.get(
    '/settings',
    requireAuth(),
    requirePermission('telecom_view'),
    async (_req, res) => {
      const { client, conn } = getClient();
      const parsedKey = parseKlueKey(conn.key);
      const fingerprintPreview = parsedKey
        ? `${parsedKey.fingerprint.slice(0, 10)}…${parsedKey.fingerprint.slice(-6)}`
        : null;

      let shared: SharedTelecomSettings = {
        refresh: '1h',
        carrierOrder: ['we', 'vodafone', 'orange', 'etisalat'],
        vatIncluded: false,
        consolidate: true,
      };
      let server: TelecomSettingsResponse['server'] = null;

      if (client) {
        try {
          const [syncRes, settingsRes] = await Promise.allSettled([
            client.requestJson<RawKlueSync>('GET', '/v1/sync', undefined, 10000),
            client.requestJson<RawKlueServerSettings>('GET', '/v1/settings', undefined, 10000),
          ]);
          if (syncRes.status === 'fulfilled' && syncRes.value.data.settings) {
            const s = syncRes.value.data.settings;
            shared = {
              refresh: s.refresh ?? '1h',
              carrierOrder: s.carrier_order ?? shared.carrierOrder,
              vatIncluded: Boolean(s.vat_included),
              consolidate: s.consolidate ?? true,
            };
          }
          if (settingsRes.status === 'fulfilled' && settingsRes.value.data) {
            const srv = settingsRes.value.data;
            server = {
              name: srv.name,
              lang: srv.lang,
              clock: srv.clock,
              report: srv.report,
            };
          }
        } catch {
          // leave defaults when server is offline
        }
      }

      const payload: TelecomSettingsResponse = {
        connection: {
          configured: Boolean(resolveKlueEndpoint(conn.url, conn.key)),
          klueUrl: conn.url || (parsedKey?.address ? `https://${parsedKey.address}` : ''),
          hasKey: Boolean(parsedKey),
          fingerprintPreview,
          envManagedUrl: conn.envManagedUrl,
          envManagedKey: conn.envManagedKey,
          encryptionEnabled: Boolean(config.masterEncryptionKey),
        },
        shared,
        server,
        authMode: config.authMode,
      };
      res.json(payload);
    },
  );

  // ── PUT /api/telecom/settings/connection ────────────────────────────────────
  router.put(
    '/settings/connection',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const conn = db.getKlueConnection();
      const rawUrl = typeof req.body?.klueUrl === 'string' ? req.body.klueUrl.trim() : undefined;
      const rawKey = typeof req.body?.klueKey === 'string' ? req.body.klueKey.trim() : undefined;

      const candidateUrl = conn.envManagedUrl ? conn.url : rawUrl !== undefined ? rawUrl : conn.url;
      const candidateKey =
        conn.envManagedKey
          ? conn.key
          : rawKey !== undefined && rawKey.length > 0
            ? rawKey
            : conn.key;

      if (rawKey && !parseKlueKey(rawKey)) {
        res.status(400).json({
          error:
            'Invalid Klue Server key format. Expected "<secret>.<fingerprint>" or "klue://<host>:<port>#<secret>.<fingerprint>".',
        });
        return;
      }

      const endpoint = resolveKlueEndpoint(candidateUrl, candidateKey);
      if (!endpoint) {
        res.status(400).json({
          error: 'A valid HTTPS Klue Server URL and key are required',
        });
        return;
      }

      // Optionally test connection before persisting (default true)
      const skipTest = req.body?.skipTest === true;
      let health: TelecomStatusResponse | null = null;
      if (!skipTest) {
        try {
          const testClient = new KlueClient(endpoint, {
            deviceId: config.klueDeviceId,
            deviceName: config.klueDeviceName,
          });
          const { data } = await testClient.requestJson<RawKlueHealth>(
            'GET',
            '/v1/health',
            undefined,
            10000,
          );
          health = normalizeHealthResponse(
            data,
            endpoint.baseUrl.host,
            conn.envManagedUrl || conn.envManagedKey,
          );
        } catch (err) {
          handleKlueError(res, err);
          return;
        }
      }

      try {
        db.saveKlueConnection({
          url: conn.envManagedUrl ? undefined : endpoint.baseUrl.origin,
          key: conn.envManagedKey ? undefined : rawKey || undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to save connection settings';
        res.status(400).json({ error: message });
        return;
      }

      res.json({ ok: true, host: endpoint.baseUrl.host, health });
    },
  );

  // ── PUT /api/telecom/settings/preferences ───────────────────────────────────
  router.put(
    '/settings/preferences',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      const ops: Array<Record<string, unknown>> = [];
      const refresh = req.body?.refresh as RefreshEvery | undefined;
      if (refresh && ['15m', '1h', '3h', '6h'].includes(refresh)) {
        ops.push({ op: 'set_refresh_all', every: refresh });
      }
      if (typeof req.body?.vatIncluded === 'boolean') {
        ops.push({ op: 'set_vat', included: req.body.vatIncluded });
      }
      if (typeof req.body?.consolidate === 'boolean') {
        ops.push({ op: 'set_consolidate', on: req.body.consolidate });
      }

      try {
        if (ops.length > 0) {
          await client.requestJson('POST', '/v1/ops', ops, 15000);
        }

        if (req.body?.server && typeof req.body.server === 'object') {
          const { data: current } = await client.requestJson<RawKlueServerSettings>(
            'GET',
            '/v1/settings',
            undefined,
            10000,
          );
          const srvPatch = req.body.server as {
            name?: string;
            lang?: 'en' | 'ar';
            clock?: '24h' | '12h';
            report?: { period?: ReportPeriod; daily_at?: string };
          };
          const merged: RawKlueServerSettings = {
            ...current,
            name: typeof srvPatch.name === 'string' && srvPatch.name.trim() ? srvPatch.name.trim() : current.name,
            lang: srvPatch.lang === 'ar' || srvPatch.lang === 'en' ? srvPatch.lang : current.lang,
            clock: srvPatch.clock === '12h' || srvPatch.clock === '24h' ? srvPatch.clock : current.clock,
            report: {
              period:
                srvPatch.report?.period &&
                ['cycle', 'week', 'month'].includes(srvPatch.report.period)
                  ? srvPatch.report.period
                  : current.report.period,
              daily_at:
                typeof srvPatch.report?.daily_at === 'string' &&
                /^\d{2}:\d{2}$/.test(srvPatch.report.daily_at)
                  ? srvPatch.report.daily_at
                  : current.report.daily_at,
            },
          };
          await client.requestJson('PUT', '/v1/settings', merged, 15000);
        }

        res.json({ ok: true });
      } catch (err) {
        handleKlueError(res, err);
      }
    },
  );

  return router;
}
