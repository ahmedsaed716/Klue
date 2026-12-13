import assert from 'node:assert/strict';
import { it } from 'node:test';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { createApp } from '../app.js';

it('restricts Sophos monitoring and reads only the configured tenant data', async () => {
  const originalFetch = globalThis.fetch;
  const oldId = process.env.SOPHOS_CLIENT_ID;
  const oldSecret = process.env.SOPHOS_CLIENT_SECRET;
  process.env.SOPHOS_CLIENT_ID = 'test-id';
  process.env.SOPHOS_CLIENT_SECRET = 'test-secret';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klue-sophos-'));
  const config = loadConfig({ NODE_ENV: 'test', SQLITE_PATH: path.join(dir, 'portal.db'), JWT_SECRET: 'test-secret-key', MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', AUTH_MODE: 'hybrid' });
  const instance = createApp(config, { enableScheduler: false });
  const server = instance.app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as import('node:net').AddressInfo).port;
  const url = `http://127.0.0.1:${port}/api/sophos/monitor`;
  globalThis.fetch = (async (input, init) => {
    const target = String(input);
    if (target === 'https://id.sophos.com/api/v2/oauth2/token') return Response.json({ access_token: 'token' });
    if (target === 'https://api.central.sophos.com/whoami/v1') return Response.json({ id: 'tenant', idType: 'tenant', apiHosts: { dataRegion: 'https://api-us03.central.sophos.com' } });
    if (target.includes('/firewall/v1/firewalls')) return Response.json({ items: [{ name: 'Firewall', status: { connected: true }, externalIpv4Addresses: ['private'] }] });
    if (target.includes('/common/v1/alerts')) return Response.json({ items: [{ id: 'alert', description: 'Gateway down', raisedAt: '2026-01-01T00:00:00Z' }] });
    return originalFetch(input, init);
  }) as typeof fetch;
  try {
    assert.equal((await originalFetch(url)).status, 401);
    const viewer = jwt.sign({ sub: 'viewer', role: 'viewer', permissions: ['telecom_view'] }, config.jwtSecret);
    assert.equal((await originalFetch(url, { headers: { Authorization: `Bearer ${viewer}` } })).status, 403);
    const admin = jwt.sign({ sub: 'admin', role: 'admin' }, config.jwtSecret);
    const response = await originalFetch(url, { headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(response.status, 200);
    const body = await response.json() as { configured: boolean; firewalls: Array<Record<string, unknown>>; alerts: Array<Record<string, unknown>> };
    assert.equal(body.configured, true);
    assert.equal(body.firewalls[0].connected, true);
    assert.equal(body.firewalls[0].externalIpv4Addresses, undefined);
    assert.equal(body.alerts[0].description, 'Gateway down');
  } finally {
    globalThis.fetch = originalFetch;
    if (oldId === undefined) delete process.env.SOPHOS_CLIENT_ID; else process.env.SOPHOS_CLIENT_ID = oldId;
    if (oldSecret === undefined) delete process.env.SOPHOS_CLIENT_SECRET; else process.env.SOPHOS_CLIENT_SECRET = oldSecret;
    await new Promise<void>(resolve => server.close(() => resolve()));
    instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('manages WAN quota failover rules, HTTP 200/503 probes, manual overrides, and encrypted Sophos credentials', async () => {
  const oldId = process.env.SOPHOS_CLIENT_ID;
  const oldSecret = process.env.SOPHOS_CLIENT_SECRET;
  delete process.env.SOPHOS_CLIENT_ID;
  delete process.env.SOPHOS_CLIENT_SECRET;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klue-sophos-failover-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    SQLITE_PATH: path.join(dir, 'portal.db'),
    JWT_SECRET: 'test-failover-jwt-secret',
    MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    AUTH_MODE: 'hybrid',
  });
  const instance = createApp(config, {
    enableScheduler: false,
    carrierFetcher: async () => ({
      owner_name: 'Office WE',
      package_name: 'Mega 1 Speed',
      balance_egp: 50,
      renewal_egp: 750,
      subscribed_at: new Date(Date.now() - 86_400_000 * 5).toISOString(),
      renews_at: new Date(Date.now() + 86_400_000 * 25).toISOString(),
      fetched_at: new Date().toISOString(),
      info: { payment: 'prepaid', status: 'Active' },
      bundles: [
        {
          key: 'home-internet',
          kind: 'data',
          name: 'Home internet',
          unit: 'gb',
          total: 750,
          remaining: 12,
          state: 'active',
        },
      ],
    }),
  });
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as import('node:net').AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const adminToken = jwt.sign({ sub: 'admin', role: 'admin' }, config.jwtSecret);
  const authHeaders = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };

  try {
    // 1. Add a WE line (12 GB remaining)
    const addRes = await fetch(`${base}/api/telecom/lines`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        carrier: 'we',
        lineType: 'landline',
        number: '0237489149',
        password: 'pw',
        nickname: 'Office WAN 1',
      }),
    });
    assert.equal(addRes.status, 201);
    const { id: lineId } = (await addRes.json()) as { id: string };

    // 2. Save encrypted Sophos Central credentials via UI route
    const credRes = await fetch(`${base}/api/sophos/credentials`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ clientId: 'cid-123', clientSecret: 'csec-456' }),
    });
    assert.equal(credRes.status, 200);
    const rawRow = instance.db.sqlite
      .prepare('SELECT value, encrypted FROM settings WHERE key = ?')
      .get('sophos:client_secret') as { value: string; encrypted: number };
    assert.equal(rawRow.encrypted, 1);
    assert.notEqual(rawRow.value, 'csec-456');

    // 3. Create a WAN Failover Rule (threshold 5 GB, protected by probeToken)
    const createRes = await fetch(`${base}/api/sophos/failover`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'WAN 1 - Office WE',
        lineId,
        thresholdGb: 5,
        probeToken: 'sec-wan-1',
      }),
    });
    assert.equal(createRes.status, 201);
    const { rule } = (await createRes.json()) as {
      rule: { id: string; slug: string; state: string; httpStatus: number };
    };
    assert.equal(rule.state, 'healthy');
    assert.equal(rule.httpStatus, 200);

    // 4. HTTP probe requires valid token and returns 200 OK when healthy
    assert.equal((await fetch(`${base}/api/sophos/probe/${rule.slug}`)).status, 401);
    const healthyProbe = await fetch(`${base}/api/sophos/probe/${rule.slug}?token=sec-wan-1`);
    assert.equal(healthyProbe.status, 200);

    // 5. Raising threshold to 15 GB (above 12 GB remaining) flips probe to 503 Service Unavailable
    const lowRes = await fetch(`${base}/api/sophos/failover/${rule.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ thresholdGb: 15 }),
    });
    assert.equal(lowRes.status, 200);
    const lowProbe = await fetch(`${base}/api/sophos/probe/${rule.slug}?token=sec-wan-1`);
    assert.equal(lowProbe.status, 503);

    // 6. Manual override Force Healthy flips probe back to 200 OK immediately
    await fetch(`${base}/api/sophos/failover/${rule.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ override: 'force_healthy' }),
    });
    const forcedOk = await fetch(`${base}/api/sophos/probe/${rule.slug}?token=sec-wan-1`);
    assert.equal(forcedOk.status, 200);

    // 7. Delete rule -> probe returns 404
    const delRes = await fetch(`${base}/api/sophos/failover/${rule.id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delRes.status, 204);
    assert.equal((await fetch(`${base}/api/sophos/probe/${rule.slug}?token=sec-wan-1`)).status, 404);
  } finally {
    if (oldId !== undefined) process.env.SOPHOS_CLIENT_ID = oldId;
    if (oldSecret !== undefined) process.env.SOPHOS_CLIENT_SECRET = oldSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
