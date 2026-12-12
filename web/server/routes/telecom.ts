import crypto from 'node:crypto';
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
import { CarrierFetchError } from '../engine/http.js';
import type { NativeTelecomEngine } from '../engine/nativeEngine.js';
import { TransferError } from '../engine/transfer.js';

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

export function createTelecomRouter(
  config: PortalConfig,
  db: PortalDb,
  nativeEngine?: NativeTelecomEngine,
): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(config, db);
  const isNative = config.engineMode === 'native' && Boolean(nativeEngine);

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

  function handleError(res: Response, err: unknown): void {
    if (err instanceof CarrierFetchError) {
      const status =
        err.type === 'invalid_number' || err.type === 'unsupported'
          ? 400
          : err.type === 'already_added'
            ? 409
            : 422;
      res.status(status).json({
        error: err.message,
        code: err.type,
        detail: err.toRaw(),
      });
      return;
    }
    if (err instanceof KlueClientError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        detail: err.body,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected telecom error';
    res.status(502).json({ error: message, code: 'telecom_error' });
  }

  // ── GET /api/telecom/status ─────────────────────────────────────────────────
  router.get(
    '/status',
    requireAuth(),
    requirePermission('telecom_view'),
    async (_req, res) => {
      if (isNative && nativeEngine) {
        res.json({ ...nativeEngine.getStatus(), engineMode: 'native' });
        return;
      }

      const { client, host, envManaged } = getClient();
      if (!client) {
        const unconfigured: TelecomStatusResponse = {
          engineMode: 'klue-server',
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
        const { data } = await client.requestJson<RawKlueHealth>(
          'GET',
          '/v1/health',
          undefined,
          10000,
        );
        res.json({
          ...normalizeHealthResponse(data, host ?? '', envManaged),
          engineMode: 'klue-server',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to connect to Klue Server';
        const offline: TelecomStatusResponse = {
          engineMode: 'klue-server',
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
      if (isNative && nativeEngine) {
        res.json(nativeEngine.getLines());
        return;
      }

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
      const body = req.body as Partial<AddLinePayload>;
      const carrier = body.carrier;
      const lineType = body.lineType;
      const number = typeof body.number === 'string' ? body.number.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const nickname =
        typeof body.nickname === 'string' && body.nickname.trim()
          ? body.nickname.trim()
          : undefined;

      if (
        !carrier ||
        !['we', 'vodafone', 'orange'].includes(carrier) ||
        !lineType ||
        !['mobile', 'landline', 'voice'].includes(lineType) ||
        !number ||
        !password
      ) {
        res.status(400).json({
          error:
            'carrier (we|vodafone|orange), lineType (mobile|landline|voice), number, and password are required',
        });
        return;
      }

      if (isNative && nativeEngine) {
        try {
          const result = await nativeEngine.verifyAndAddLine({
            carrier,
            lineType,
            number,
            password,
            nickname,
            verifyOnly: body.verifyOnly,
          });
          if (body.verifyOnly) {
            res.json({ verified: true, usage: result.usage });
            return;
          }
          res.status(201).json({
            id: result.id,
            carrier,
            lineType,
            number,
            nickname: nickname ?? null,
            packageName: result.usage.package_name ?? null,
          });
        } catch (err) {
          handleError(res, err);
        }
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      try {
        const { data: usage } = await client.requestJson<RawKlueUsage>(
          'POST',
          '/v1/lines/verify',
          { carrier, line: lineType, number, password },
          90000,
        );

        if (body.verifyOnly) {
          res.json({ verified: true, usage });
          return;
        }

        const { data: added } = await client.requestJson<{ id: string }>(
          'POST',
          '/v1/lines',
          { carrier, line: lineType, number, password, nickname: nickname ?? null, usage },
          30000,
        );

        res.status(201).json({
          id: added.id,
          carrier,
          lineType,
          number,
          nickname: nickname ?? null,
          packageName: usage.package_name ?? null,
        });
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // ── POST /api/telecom/lines/:id/refresh ─────────────────────────────────────
  router.post(
    '/lines/:id/refresh',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const id = String(req.params.id).trim();
      if (!id) {
        res.status(400).json({ error: 'Line id is required' });
        return;
      }

      if (isNative && nativeEngine) {
        nativeEngine.triggerRefresh([id]);
        res.status(202).json({ accepted: true, ids: [id] });
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/refresh', { ids: [id] }, 15000);
        res.status(202).json({ accepted: true, ids: [id] });
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // ── POST /api/telecom/refresh-all ───────────────────────────────────────────
  router.post(
    '/refresh-all',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (_req, res) => {
      if (isNative && nativeEngine) {
        nativeEngine.triggerRefresh(null);
        res.status(202).json({ accepted: true, all: true });
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/refresh', { ids: null }, 15000);
        res.status(202).json({ accepted: true, all: true });
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // ── PATCH /api/telecom/lines/:id ────────────────────────────────────────────
  router.patch(
    '/lines/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const id = String(req.params.id).trim();
      const body = req.body as UpdateLinePayload;

      if (isNative && nativeEngine) {
        const ok = nativeEngine.updateLine(id, body);
        if (!ok) {
          res.status(404).json({ error: 'Line not found' });
          return;
        }
        res.json({ ok: true, id });
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      const ops: Array<Record<string, unknown>> = [];
      if (body.nickname !== undefined) ops.push({ op: 'rename', id, nickname: String(body.nickname ?? '') });
      if (body.refresh !== undefined) ops.push({ op: 'set_refresh', id, every: body.refresh });
      if (body.archived !== undefined) ops.push({ op: 'set_archived', id, archived: Boolean(body.archived) });
      if (body.mainBundle !== undefined) ops.push({ op: 'set_main_bundle', id, bundle: body.mainBundle });
      if (body.alerts !== undefined) ops.push({ op: 'set_alerts', id, alerts: body.alerts });
      if (body.reminderOn !== undefined) ops.push({ op: 'set_reminder', id, on: Boolean(body.reminderOn) });

      if (ops.length === 0) {
        res.status(400).json({ error: 'No valid line updates provided' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/ops', ops, 15000);
        res.json({ ok: true, id, applied: ops.length });
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // ── DELETE /api/telecom/lines/:id ───────────────────────────────────────────
  router.delete(
    '/lines/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const id = String(req.params.id).trim();
      if (!id) {
        res.status(400).json({ error: 'Line id is required' });
        return;
      }

      if (isNative && nativeEngine) {
        const deleted = nativeEngine.deleteLine(id);
        if (!deleted) {
          res.status(404).json({ error: 'Line not found' });
          return;
        }
        res.status(204).end();
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      try {
        await client.requestJson('POST', '/v1/ops', [{ op: 'remove_account', id }], 15000);
        res.status(204).end();
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // ── POST /api/telecom/captcha/:id ───────────────────────────────────────────
  router.post(
    '/captcha/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      const id = String(req.params.id).trim();
      const rawCode = req.body?.code;
      const code =
        typeof rawCode === 'string' && rawCode.trim().length > 0 ? rawCode.trim() : null;

      if (isNative && nativeEngine) {
        const accepted = nativeEngine.answerCaptcha(id, code);
        if (!accepted) {
          res.status(404).json({ error: 'Captcha challenge expired or already answered' });
          return;
        }
        res.status(204).end();
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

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
        handleError(res, err);
      }
    },
  );

  // ── GET /api/telecom/report ─────────────────────────────────────────────────
  router.get(
    '/report',
    requireAuth({ allowQueryToken: true }),
    requirePermission('telecom_view'),
    async (req, res) => {
      const period =
        req.query.period === 'cycle' ||
        req.query.period === 'week' ||
        req.query.period === 'month'
          ? (req.query.period as ReportPeriod)
          : undefined;

      const lang = req.query.lang === 'ar' || req.query.lang === 'en' ? req.query.lang : undefined;

      if (isNative && nativeEngine) {
        const pdf = await nativeEngine.generateReport(period, lang);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="klue-report.pdf"');
        res.setHeader('Cache-Control', 'no-store');
        res.send(pdf);
        return;
      }

      const { client } = getClient();
      if (!client) {
        res.status(503).json({ error: 'Klue Server is not configured' });
        return;
      }

      const params = new URLSearchParams();
      if (req.query.lang === 'en' || req.query.lang === 'ar') {
        params.set('lang', req.query.lang);
      }
      if (period) params.set('period', period);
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
        handleError(res, err);
      }
    },
  );

  // ── GET /api/telecom/events (SSE) ───────────────────────────────────────────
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

      if (isNative && nativeEngine) {
        const snap = nativeEngine.getSnapshotState();
        writeEvent({ type: 'status', connected: true, configured: true });
        writeEvent({ type: 'rev', epoch: snap.epoch, rev: snap.rev });
        writeEvent({ type: 'refreshing', ids: snap.refreshing, all: snap.refreshingAll });

        const onEvent = (evt: Record<string, unknown>) => {
          if (
            (evt.type === 'captcha' || evt.type === 'captcha_done' || evt.type === 'log') &&
            !canManage
          ) {
            return;
          }
          writeEvent(evt);
        };
        nativeEngine.events.on('event', onEvent);

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(': keepalive\n\n');
        }, 15000);

        req.on('close', () => {
          clearInterval(keepAlive);
          nativeEngine.events.off('event', onEvent);
        });
        return;
      }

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
      if (isNative && nativeEngine) {
        const prefs = nativeEngine.getPrefs();
        const payload: TelecomSettingsResponse = {
          engineMode: 'native',
          connection: {
            configured: true,
            klueUrl: 'native://nodejs-sqlite',
            hasKey: true,
            fingerprintPreview: null,
            envManagedUrl: false,
            envManagedKey: false,
            encryptionEnabled: Boolean(config.masterEncryptionKey),
          },
          shared: prefs.shared,
          server: {
            name: prefs.serverName,
            lang: prefs.reportLang,
            clock: prefs.clock,
            report: {
              period: prefs.reportPeriod,
              daily_at: prefs.dailyAt,
            },
          },
          authMode: config.authMode,
        };
        res.json(payload);
        return;
      }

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
        engineMode: 'klue-server',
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
      if (isNative) {
        res.json({ ok: true, host: 'local-node-engine', health: nativeEngine?.getStatus() ?? null });
        return;
      }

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
          handleError(res, err);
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
      if (isNative && nativeEngine) {
        nativeEngine.updatePrefs({
          refresh: req.body?.refresh,
          vatIncluded: req.body?.vatIncluded,
          consolidate: req.body?.consolidate,
          carrierOrder: req.body?.carrierOrder,
          server: req.body?.server,
        });
        res.json({ ok: true });
        return;
      }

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
            name:
              typeof srvPatch.name === 'string' && srvPatch.name.trim()
                ? srvPatch.name.trim()
                : current.name,
            lang: srvPatch.lang === 'ar' || srvPatch.lang === 'en' ? srvPatch.lang : current.lang,
            clock:
              srvPatch.clock === '12h' || srvPatch.clock === '24h' ? srvPatch.clock : current.clock,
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
        handleError(res, err);
      }
    },
  );

  // ── POST /api/telecom/lines/discover (Linked sibling lines on WE / Orange) ──
  router.post(
    '/lines/discover',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      if (!isNative || !nativeEngine) {
        res.json({ discovered: [] });
        return;
      }
      const { carrier, lineType, number, password } = req.body ?? {};
      if (!carrier || !lineType || !number || !password) {
        res.status(400).json({ error: 'carrier, lineType, number, and password are required' });
        return;
      }
      try {
        const discovered = await nativeEngine.discoverOtherLines({
          carrier,
          lineType,
          number: String(number),
          password: String(password),
        });
        res.json({ discovered });
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // ── Notification Channels (Telegram, Email SMTP, Webhooks) ──────────────────
  router.get(
    '/channels',
    requireAuth(),
    requirePermission('telecom_view'),
    (_req, res) => {
      if (!isNative || !nativeEngine) {
        res.status(400).json({ error: 'Channels API requires native engine mode' });
        return;
      }
      res.json(nativeEngine.channels.getConfigResponse());
    },
  );

  router.put(
    '/channels',
    requireAuth(),
    requirePermission('telecom_manage'),
    (req, res) => {
      if (!isNative || !nativeEngine) {
        res.status(400).json({ error: 'Channels API requires native engine mode' });
        return;
      }
      const current = nativeEngine.channels.getState();
      const next = {
        telegram: req.body?.telegram
          ? {
              bot: current.telegram.bot,
              chats: Array.isArray(req.body.telegram.chats)
                ? req.body.telegram.chats
                : current.telegram.chats,
            }
          : current.telegram,
        email: req.body?.email ? { ...current.email, ...req.body.email } : current.email,
        webhooks: Array.isArray(req.body?.webhooks) ? req.body.webhooks : current.webhooks,
      };
      nativeEngine.channels.saveState(next);
      res.json(nativeEngine.channels.getConfigResponse());
    },
  );

  router.put(
    '/channels/secret',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      if (!isNative || !nativeEngine) {
        res.status(400).json({ error: 'Channels API requires native engine mode' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const value = typeof req.body?.value === 'string' ? req.body.value : null;
      if (!name) {
        res.status(400).json({ error: 'Secret name is required' });
        return;
      }
      try {
        const updated = await nativeEngine.channels.setSecret(name, value);
        res.json(updated);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to save channel secret',
        });
      }
    },
  );

  router.post(
    '/channels/telegram/link',
    requireAuth(),
    requirePermission('telecom_manage'),
    (_req, res) => {
      if (!isNative || !nativeEngine) {
        res.status(400).json({ error: 'Channels API requires native engine mode' });
        return;
      }
      try {
        res.json(nativeEngine.channels.createTelegramLink());
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Could not create Telegram link',
        });
      }
    },
  );

  router.post(
    '/channels/test',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      if (!isNative || !nativeEngine) {
        res.status(400).json({ error: 'Channels API requires native engine mode' });
        return;
      }
      const kind = req.body?.kind;
      try {
        if (kind === 'telegram') {
          await nativeEngine.channels.testTelegramChat(Number(req.body?.chatId));
        } else if (kind === 'email') {
          await nativeEngine.channels.testEmailDestination(String(req.body?.destinationId));
        } else if (kind === 'webhook') {
          await nativeEngine.channels.testWebhook(String(req.body?.webhookId));
        } else {
          res.status(400).json({ error: 'Invalid test channel kind' });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Test send failed',
        });
      }
    },
  );

  // ── Custom Home Groups / Tabs ───────────────────────────────────────────────
  router.get('/groups', requireAuth(), requirePermission('telecom_view'), (_req, res) => {
    res.json({ groups: isNative && nativeEngine ? nativeEngine.listGroups() : [] });
  });

  router.post('/groups', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Groups require native engine mode' });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const lineIds = Array.isArray(req.body?.lineIds) ? (req.body.lineIds as string[]) : [];
    const extraBundles = Array.isArray(req.body?.extraBundles)
      ? (req.body.extraBundles as Array<{ lineId: string; bundleKey: string }>)
      : [];
    if (!name) {
      res.status(400).json({ error: 'Group name is required' });
      return;
    }
    res.status(201).json({ group: nativeEngine.createGroup(name, lineIds, extraBundles) });
  });

  router.patch('/groups/:id', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Groups require native engine mode' });
      return;
    }
    const updated = nativeEngine.updateGroup(String(req.params.id), {
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      lineIds: Array.isArray(req.body?.lineIds) ? (req.body.lineIds as string[]) : undefined,
      extraBundles: Array.isArray(req.body?.extraBundles)
        ? (req.body.extraBundles as Array<{ lineId: string; bundleKey: string }>)
        : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Group not found' });
      return;
    }
    res.json({ group: updated });
  });

  router.delete('/groups/:id', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Groups require native engine mode' });
      return;
    }
    const deleted = nativeEngine.deleteGroup(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'Group not found' });
      return;
    }
    res.status(204).end();
  });

  // ── Global Default Alerts ("Alerts for all numbers") ────────────────────────
  router.get('/alerts/defaults', requireAuth(), requirePermission('telecom_view'), (_req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Global alert defaults require native engine mode' });
      return;
    }
    res.json({ defaults: nativeEngine.getGlobalAlerts() });
  });

  router.put('/alerts/defaults', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Global alert defaults require native engine mode' });
      return;
    }
    res.json({ defaults: nativeEngine.saveGlobalAlerts(req.body ?? {}) });
  });

  router.post(
    '/alerts/apply-all',
    requireAuth(),
    requirePermission('telecom_manage'),
    (req, res) => {
      if (!isNative || !nativeEngine) {
        res.status(400).json({ error: 'Global alert defaults require native engine mode' });
        return;
      }
      const result = nativeEngine.applyGlobalAlertsToAll(req.body ?? undefined);
      res.json({ ok: true, ...result });
    },
  );

  // ── Live Debug Console Logs ─────────────────────────────────────────────────
  router.get('/logs', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 300));
    res.json({ logs: isNative && nativeEngine ? nativeEngine.logs.list(limit) : [] });
  });

  router.delete('/logs', requireAuth(), requirePermission('telecom_manage'), (_req, res) => {
    if (isNative && nativeEngine) nativeEngine.logs.clear();
    res.status(204).end();
  });

  // ── Browser-Side Internet Speed Test (VPS-Safe Probes + SQLite History) ─────
  // Pre-allocated incompressible chunk for same-origin VPS fallback download tests.
  const speedTestChunk = crypto.randomBytes(65_536);

  const extractClientIp = (req: Request): string | null => {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff)
      ? xff[0]
      : typeof xff === 'string'
        ? xff.split(',')[0]?.trim()
        : req.socket.remoteAddress ?? '';
    const cleaned = raw.replace(/^::ffff:/, '').trim();
    return cleaned || null;
  };

  router.get('/speedtest/history', requireAuth(), requirePermission('telecom_view'), (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const lineId =
      typeof req.query.lineId === 'string' && req.query.lineId.trim()
        ? req.query.lineId.trim()
        : undefined;
    res.json({ tests: db.listSpeedTests(limit, lineId) });
  });

  // Same-origin lightweight endpoints used when the browser tests against the Portal Server
  // (or as automatic fallback if Cloudflare edge is blocked by a local firewall).
  router.get('/speedtest/ping', requireAuth(), requirePermission('telecom_view'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.json({ ok: true, ts: Date.now(), clientIp: extractClientIp(req) });
  });

  router.get('/speedtest/download', requireAuth(), requirePermission('telecom_view'), (req, res) => {
    const requested = Math.floor(Number(req.query.bytes) || 1_000_000);
    const totalBytes = Math.min(10_000_000, Math.max(0, Number.isFinite(requested) ? requested : 0));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(totalBytes));
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    if (totalBytes === 0) {
      res.end();
      return;
    }

    let remaining = totalBytes;
    const writeMore = () => {
      while (remaining > 0 && !res.destroyed) {
        const len = Math.min(speedTestChunk.length, remaining);
        const slice = len === speedTestChunk.length ? speedTestChunk : speedTestChunk.subarray(0, len);
        remaining -= len;
        if (!res.write(slice)) {
          res.once('drain', writeMore);
          return;
        }
      }
      if (!res.writableEnded && !res.destroyed) res.end();
    };
    writeMore();
  });

  router.post('/speedtest/upload', requireAuth(), requirePermission('telecom_view'), (req, res) => {
    const maxBytes = 10_500_000;
    let receivedBytes = 0;
    let failed = false;

    req.on('data', (chunk: Buffer) => {
      receivedBytes += chunk.length;
      if (receivedBytes > maxBytes && !failed) {
        failed = true;
        res.status(413).json({ error: 'Upload probe exceeds maximum size' });
        req.destroy();
      }
    });
    req.on('end', () => {
      if (failed || res.writableEnded) return;
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.json({ ok: true, receivedBytes });
    });
    req.on('error', () => {
      if (!res.writableEnded) res.status(499).end();
    });
  });

  router.post(
    '/speedtest/results',
    requireAuth(),
    requirePermission('telecom_manage'),
    (req, res) => {
      const body = req.body ?? {};
      const downloadMbps = Number(body.downloadMbps);
      const uploadMbps = Number(body.uploadMbps);
      const pingMs = Number(body.pingMs);
      const jitterMs = Number(body.jitterMs);
      const bytesUsed = Math.max(0, Math.round(Number(body.bytesUsed) || 0));

      if (
        !Number.isFinite(downloadMbps) ||
        downloadMbps < 0 ||
        !Number.isFinite(uploadMbps) ||
        uploadMbps < 0 ||
        !Number.isFinite(pingMs) ||
        pingMs < 0 ||
        !Number.isFinite(jitterMs) ||
        jitterMs < 0
      ) {
        res.status(400).json({ error: 'Invalid speed test metrics' });
        return;
      }

      const lineId =
        typeof body.lineId === 'string' && body.lineId.trim() ? body.lineId.trim() : null;
      const lineLabel =
        typeof body.lineLabel === 'string' && body.lineLabel.trim()
          ? body.lineLabel.trim().slice(0, 140)
          : null;
      const serverLocation =
        typeof body.serverLocation === 'string' && body.serverLocation.trim()
          ? body.serverLocation.trim().slice(0, 120)
          : null;
      const publicIp =
        typeof body.publicIp === 'string' && body.publicIp.trim()
          ? body.publicIp.trim().slice(0, 80)
          : extractClientIp(req);

      const saved = db.insertSpeedTest({
        lineId,
        lineLabel,
        downloadMbps: Math.round(downloadMbps * 100) / 100,
        uploadMbps: Math.round(uploadMbps * 100) / 100,
        pingMs: Math.round(pingMs * 10) / 10,
        jitterMs: Math.round(jitterMs * 10) / 10,
        bytesUsed,
        serverLocation,
        publicIp,
      });

      nativeEngine?.logs.info(
        'speedtest',
        `Browser speed test saved: ${saved.downloadMbps} Mbps down / ${saved.uploadMbps} Mbps up / ${saved.pingMs} ms ping (${saved.serverLocation || 'Browser'})`,
      );

      res.status(201).json({ test: saved });
    },
  );

  router.delete(
    '/speedtest/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    (req, res) => {
      const deleted = db.deleteSpeedTest(String(req.params.id).trim());
      if (!deleted) {
        res.status(404).json({ error: 'Speed test entry not found' });
        return;
      }
      res.status(204).end();
    },
  );

  // ── .klue / JSON Export & Import (Argon2id + XChaCha20-Poly1305 compatible) ─
  router.get('/export', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Backup export requires native engine mode' });
      return;
    }
    const idsParam = typeof req.query.ids === 'string' ? req.query.ids : '';
    const ids = idsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const backup = nativeEngine.exportBackup({ ids: ids.length > 0 ? ids : undefined });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="klue-export-${new Date().toISOString().slice(0, 10)}.klue"`,
    );
    res.send(JSON.stringify(backup, null, 2));
  });

  router.post('/export', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Backup export requires native engine mode' });
      return;
    }
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : undefined;
    const passphrase =
      typeof req.body?.passphrase === 'string' && req.body.passphrase.length > 0
        ? req.body.passphrase
        : null;
    try {
      const backup = nativeEngine.exportBackup({ ids, passphrase });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="klue-export-${new Date().toISOString().slice(0, 10)}.klue"`,
      );
      res.send(JSON.stringify(backup));
    } catch (err) {
      if (err instanceof TransferError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Export failed' });
    }
  });

  router.post('/import', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    if (!isNative || !nativeEngine) {
      res.status(400).json({ error: 'Backup import requires native engine mode' });
      return;
    }
    const body = req.body ?? {};
    const payload =
      body && typeof body.payload === 'object' && body.payload !== null ? body.payload : body;
    const passphrase = typeof body.passphrase === 'string' ? body.passphrase : null;
    try {
      const result = nativeEngine.importBackup(payload, passphrase);
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof TransferError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed' });
    }
  });

  return router;
}
