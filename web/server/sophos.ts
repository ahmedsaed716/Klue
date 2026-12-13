import crypto from 'node:crypto';
import { Router } from 'express';
import { createAuthMiddleware } from './auth.js';
import type { PortalConfig } from './config.js';
import type { PortalDb } from './db.js';
import type { GatewayFailoverManager } from './engine/gatewayFailover.js';

const SOPHOS_CLIENT_ID_KEY = 'sophos:client_id';
const SOPHOS_CLIENT_SECRET_KEY = 'sophos:client_secret';

function decodeHtmlEntities(text: string | undefined): string | undefined {
  if (!text) return text;
  return text
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function safeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createSophosRouter(
  config: PortalConfig,
  db: PortalDb,
  gatewayFailover?: GatewayFailoverManager,
): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(config, db);

  const resolveCredentials = () => {
    const envId = process.env.SOPHOS_CLIENT_ID?.trim() || '';
    const envSecret = process.env.SOPHOS_CLIENT_SECRET?.trim() || '';
    if (envId && envSecret) {
      return {
        clientId: envId,
        clientSecret: envSecret,
        envManaged: true,
        hasStoredCredentials: false,
      };
    }
    const storedId = db.getSetting(SOPHOS_CLIENT_ID_KEY)?.trim() || '';
    const storedSecret = db.getSetting(SOPHOS_CLIENT_SECRET_KEY)?.trim() || '';
    return {
      clientId: storedId,
      clientSecret: storedSecret,
      envManaged: false,
      hasStoredCredentials: Boolean(storedId && storedSecret),
    };
  };

  // ── GET /api/sophos/monitor (Sophos Central Firewalls & Alerts) ────────────
  router.get('/monitor', requireAuth(), requirePermission('telecom_manage'), async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { clientId, clientSecret, envManaged, hasStoredCredentials } = resolveCredentials();
    const encryptionEnabled = Boolean(config.masterEncryptionKey);

    if (!clientId || !clientSecret) {
      res.json({
        configured: false,
        envManaged,
        hasStoredCredentials,
        encryptionEnabled,
      });
      return;
    }

    try {
      const tokenResponse = await fetch('https://id.sophos.com/api/v2/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_secret: clientSecret,
          scope: 'token',
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!tokenResponse.ok) {
        throw new Error('Sophos authentication failed. Check the service principal credentials.');
      }
      const tokenData = (await tokenResponse.json()) as { access_token?: string };
      if (!tokenData.access_token) {
        throw new Error('Sophos returned an invalid authentication response.');
      }
      const authorization = `Bearer ${tokenData.access_token}`;
      const who = await fetch('https://api.central.sophos.com/whoami/v1', {
        headers: { Authorization: authorization },
        signal: AbortSignal.timeout(12000),
      });
      if (!who.ok) throw new Error('Could not identify the Sophos tenant.');
      const identity = (await who.json()) as {
        id?: string;
        idType?: string;
        apiHosts?: { dataRegion?: string };
      };
      const host = identity.apiHosts?.dataRegion ?? '';
      if (
        identity.idType !== 'tenant' ||
        !identity.id ||
        !/^https:\/\/api-[a-z0-9]+\.central\.sophos\.com$/.test(host)
      ) {
        throw new Error('Use tenant-level Sophos API credentials.');
      }
      const headers = { Authorization: authorization, 'X-Tenant-ID': identity.id };
      const [firewalls, alerts] = await Promise.all([
        fetch(`${host}/firewall/v1/firewalls?pageSize=100`, {
          headers,
          signal: AbortSignal.timeout(12000),
        }),
        fetch(`${host}/common/v1/alerts?product=firewall&pageSize=20&sort=raisedAt:desc`, {
          headers,
          signal: AbortSignal.timeout(12000),
        }),
      ]);
      if (!firewalls.ok || !alerts.ok) {
        throw new Error('Could not read Sophos firewalls or alerts. Check API permissions.');
      }
      const firewallData = (await firewalls.json()) as {
        items?: Array<{
          name?: string;
          model?: string;
          firmwareVersion?: string;
          status?: { connected?: boolean };
        }>;
      };
      const alertData = (await alerts.json()) as {
        items?: Array<{
          id?: string;
          severity?: string;
          description?: string;
          raisedAt?: string;
          type?: string;
        }>;
      };
      res.json({
        configured: true,
        envManaged,
        hasStoredCredentials,
        encryptionEnabled,
        checkedAt: new Date().toISOString(),
        firewalls: (firewallData.items ?? []).map((f) => ({
          name: f.name,
          model: f.model,
          firmwareVersion: f.firmwareVersion,
          connected: f.status?.connected ?? null,
        })),
        alerts: (alertData.items ?? []).map((a) => ({
          id: a.id,
          severity: a.severity,
          description: decodeHtmlEntities(a.description),
          raisedAt: a.raisedAt,
          type: a.type,
        })),
      });
    } catch (err) {
      console.error(
        '[sophos] Monitoring request failed:',
        err instanceof Error ? err.message : 'Unknown error',
      );
      res.status(502).json({
        error:
          'Could not retrieve Sophos monitoring data. Check credentials, permissions, and connectivity.',
      });
    }
  });

  // ── PUT /api/sophos/credentials (Save/Clear AES-256-GCM Encrypted Creds) ───
  router.put('/credentials', requireAuth(), requirePermission('telecom_manage'), (req, res) => {
    const { envManaged } = resolveCredentials();
    if (envManaged) {
      res.status(400).json({
        error:
          'Sophos Central credentials are managed by environment variables (SOPHOS_CLIENT_ID / SOPHOS_CLIENT_SECRET).',
      });
      return;
    }

    if (req.body?.clear === true) {
      db.deleteSetting(SOPHOS_CLIENT_ID_KEY);
      db.deleteSetting(SOPHOS_CLIENT_SECRET_KEY);
      res.json({ ok: true, configured: false });
      return;
    }

    const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '';
    const clientSecret =
      typeof req.body?.clientSecret === 'string' ? req.body.clientSecret.trim() : '';
    if (!clientId || !clientSecret) {
      res.status(400).json({ error: 'Both Client ID and Client Secret are required' });
      return;
    }

    try {
      db.setSetting(SOPHOS_CLIENT_ID_KEY, clientId, true);
      db.setSetting(SOPHOS_CLIENT_SECRET_KEY, clientSecret, true);
      res.json({ ok: true, configured: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to store encrypted Sophos credentials',
      });
    }
  });

  // ── WAN Quota Failover Rules CRUD ──────────────────────────────────────────
  router.get('/failover', requireAuth(), requirePermission('telecom_manage'), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      rules: gatewayFailover ? gatewayFailover.listStatuses() : [],
      bindHost: process.env.SOPHOS_PROBE_BIND_HOST?.trim() || '127.0.0.1',
    });
  });

  router.post(
    '/failover',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      if (!gatewayFailover) {
        res.status(400).json({ error: 'WAN failover probes are not available' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const lineId = typeof req.body?.lineId === 'string' ? req.body.lineId.trim() : '';
      if (!name || !lineId) {
        res.status(400).json({ error: 'Gateway name and linked telecom line are required' });
        return;
      }
      try {
        const rule = await gatewayFailover.createRule({
          name,
          slug: typeof req.body?.slug === 'string' ? req.body.slug : undefined,
          lineId,
          enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : true,
          thresholdGb: req.body?.thresholdGb !== undefined ? Number(req.body.thresholdGb) : 1,
          maxStaleMinutes:
            req.body?.maxStaleMinutes !== undefined ? Number(req.body.maxStaleMinutes) : 120,
          tcpPort:
            req.body?.tcpPort === null || req.body?.tcpPort === '' || req.body?.tcpPort === undefined
              ? null
              : Number(req.body.tcpPort),
          override: req.body?.override,
          probeToken: typeof req.body?.probeToken === 'string' ? req.body.probeToken : null,
        });
        res.status(201).json({ rule });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to create WAN failover rule',
        });
      }
    },
  );

  router.patch(
    '/failover/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      if (!gatewayFailover) {
        res.status(400).json({ error: 'WAN failover probes are not available' });
        return;
      }
      try {
        const updated = await gatewayFailover.updateRule(String(req.params.id).trim(), {
          name: typeof req.body?.name === 'string' ? req.body.name : undefined,
          slug: typeof req.body?.slug === 'string' ? req.body.slug : undefined,
          lineId: typeof req.body?.lineId === 'string' ? req.body.lineId : undefined,
          enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
          thresholdGb:
            req.body?.thresholdGb !== undefined ? Number(req.body.thresholdGb) : undefined,
          maxStaleMinutes:
            req.body?.maxStaleMinutes !== undefined ? Number(req.body.maxStaleMinutes) : undefined,
          tcpPort:
            req.body?.tcpPort === undefined
              ? undefined
              : req.body.tcpPort === null || req.body.tcpPort === ''
                ? null
                : Number(req.body.tcpPort),
          override: req.body?.override,
          probeToken:
            req.body?.probeToken === undefined
              ? undefined
              : typeof req.body.probeToken === 'string'
                ? req.body.probeToken
                : null,
        });
        if (!updated) {
          res.status(404).json({ error: 'Failover rule not found' });
          return;
        }
        res.json({ rule: updated });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to update WAN failover rule',
        });
      }
    },
  );

  router.delete(
    '/failover/:id',
    requireAuth(),
    requirePermission('telecom_manage'),
    async (req, res) => {
      if (!gatewayFailover) {
        res.status(400).json({ error: 'WAN failover probes are not available' });
        return;
      }
      const deleted = await gatewayFailover.deleteRule(String(req.params.id).trim());
      if (!deleted) {
        res.status(404).json({ error: 'Failover rule not found' });
        return;
      }
      res.status(204).end();
    },
  );

  // ── GET /api/sophos/probe/:slug (Sophos Firewall SFOS HTTP Health Check) ───
  // Returns 200 OK when WAN quota is healthy (or fail-safe unknown), 503 when low.
  router.get('/probe/:slug', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-transform');
    if (!gatewayFailover) {
      res.status(404).json({ ok: false, error: 'Probe not configured' });
      return;
    }
    const rule = gatewayFailover.findBySlug(String(req.params.slug));
    if (!rule || !rule.enabled) {
      res.status(404).json({ ok: false, error: 'Gateway probe not found or disabled' });
      return;
    }
    if (rule.probeToken) {
      const provided =
        (typeof req.query.token === 'string' ? req.query.token : '') ||
        (typeof req.headers['x-probe-token'] === 'string' ? req.headers['x-probe-token'] : '');
      if (!provided || !safeTokenEqual(provided, rule.probeToken)) {
        res.status(401).json({ ok: false, error: 'Invalid probe token' });
        return;
      }
    }

    const status = gatewayFailover.evaluateRule(rule);
    res.status(status.httpStatus).json({
      ok: status.httpStatus === 200,
      gateway: status.name,
      slug: status.slug,
      state: status.state,
      remainingGb: status.remainingGb,
      thresholdGb: status.thresholdGb,
      reason: status.reason,
      checkedAt: new Date().toISOString(),
    });
  });

  return router;
}
