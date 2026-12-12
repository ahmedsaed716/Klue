import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import type { PortalConfig } from '../config.js';
import { decryptSecret, encryptSecret, isEncryptedPayload } from '../crypto.js';
import {
  computeCertFingerprint,
  KlueClient,
  parseKlueKey,
  resolveKlueEndpoint,
} from '../klueClient.js';
import { createApp } from '../app.js';
import {
  buildWeUsage,
  findOwnerName,
  parseWeAssociatedLines,
  parseWeMainOffering,
  parseWeRenewalPrice,
} from '../engine/carriers/we.js';
import {
  parseVodafoneConsumption,
  parseVodafonePayments,
  parseVodafoneUsage,
} from '../engine/carriers/vodafone.js';
import { parseOrangeDate, parseOrangeDslUsage } from '../engine/carriers/orange.js';
import { WeCaptchaOnnxSolver } from '../engine/captchaModel.js';
import { runBrowserSpeedTest } from '../../src/lib/speedTestClient.js';

function generateSelfSignedCert(): { certPem: string; keyPem: string; fingerprint: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'klue-test-cert-'));
  const keyPath = path.join(tmpDir, 'cert.key');
  const certPath = path.join(tmpDir, 'cert.pem');
  try {
    const opensslBin =
      process.platform === 'win32' && fs.existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe')
        ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
        : 'openssl';
    execFileSync(
      opensslBin,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=klue-server',
      ],
      { stdio: 'pipe' },
    );
    const keyPem = fs.readFileSync(keyPath, 'utf8');
    const certPem = fs.readFileSync(certPath, 'utf8');
    const x509 = new crypto.X509Certificate(certPem);
    const fingerprint = computeCertFingerprint(Buffer.from(x509.raw));
    return { certPem, keyPem, fingerprint };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('AES-256-GCM crypto & key parsing', () => {
  it('encrypts and decrypts secrets cleanly and rejects tampering', () => {
    const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const secret = 'klue://127.0.0.1:8443#secret1234567890abcdef.fp1234567890abcdef';
    const encrypted = encryptSecret(secret, masterKey);
    assert.equal(isEncryptedPayload(encrypted), true);
    assert.notEqual(encrypted, secret);
    assert.equal(decryptSecret(encrypted, masterKey), secret);

    const tampered = `${encrypted.slice(0, -4)}AAAA`;
    assert.throws(() => decryptSecret(tampered, masterKey));
  });

  it('parses both bare and klue:// key formats', () => {
    const bare = parseKlueKey('mySecretToken_1234567890.myFingerprint_1234567890');
    assert.deepEqual(bare, {
      secret: 'mySecretToken_1234567890',
      fingerprint: 'myFingerprint_1234567890',
      address: null,
    });

    const full = parseKlueKey(
      'klue://127.0.0.1:8443#mySecretToken_1234567890.myFingerprint_1234567890',
    );
    assert.deepEqual(full, {
      secret: 'mySecretToken_1234567890',
      fingerprint: 'myFingerprint_1234567890',
      address: '127.0.0.1:8443',
    });

    assert.equal(parseKlueKey('invalid'), null);
  });
});

describe('Klue Portal BFF end-to-end integration with pinned mock klue-server', () => {
  const KLUE_SECRET = 'mock_klue_server_secret_0123456789';
  const JWT_SECRET = 'shared-hr-portal-jwt-secret-test-key';
  const MASTER_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  let cert: { certPem: string; keyPem: string; fingerprint: string };
  let mockKlueServer: https.Server;
  let mockKluePort: number;
  let portalServer: http.Server;
  let portalBaseUrl: string;
  let portalDb: ReturnType<typeof createApp>['db'];

  const receivedOps: unknown[] = [];
  const receivedRefresh: unknown[] = [];
  const receivedCaptchas: Array<{ id: string; code: string | null }> = [];
  let leakedBadPinAuthHeader = false;

  before(async () => {
    cert = generateSelfSignedCert();

    mockKlueServer = https.createServer(
      { cert: cert.certPem, key: cert.keyPem },
      (req, res) => {
        const auth = req.headers.authorization;
        if (auth === 'Bearer SHOULD_NEVER_BE_SENT_ON_BAD_PIN') {
          leakedBadPinAuthHeader = true;
        }
        if (auth !== `Bearer ${KLUE_SECRET}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad_request', detail: 'wrong key' }));
          return;
        }

        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const bodyStr = Buffer.concat(chunks).toString('utf8');
          const body = bodyStr ? JSON.parse(bodyStr) : null;
          const url = new URL(req.url || '/', 'https://127.0.0.1');

          if (req.method === 'GET' && url.pathname === '/v1/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                name: 'Mock Klue VPS',
                version: '0.8.2',
                started_at: '2026-12-12T10:00:00Z',
                now: '2026-12-12T18:00:00Z',
                lines: 1,
                failing: [],
                last_refresh: '2026-12-12T17:55:00Z',
                devices: [],
                problems: [],
                time_zone: 'Africa/Cairo',
                offline: false,
              }),
            );
            return;
          }

          if (req.method === 'GET' && url.pathname === '/v1/sync') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                epoch: 'ep-1',
                rev: 4,
                full: true,
                settings: {
                  refresh: '1h',
                  carrier_order: ['we', 'vodafone', 'orange', 'etisalat'],
                  vat_included: false,
                  consolidate: true,
                },
                refreshing: [],
                refreshing_all: false,
                accounts: [
                  {
                    id: 'line-we-1',
                    carrier: 'we',
                    line: 'landline',
                    number: '0223584417',
                    nickname: 'HQ Fiber',
                    owner_name: 'Ahmed',
                    archived: false,
                    created_at: '2026-11-01T00:00:00Z',
                    alerts: {
                      bundles: {
                        'home-internet': { enabled: true, value: 20, mode: 'percent' },
                      },
                      renewal: { enabled: true, value: 2, unit: 'days' },
                      renewal_day: false,
                    },
                    usage: {
                      owner_name: 'Ahmed',
                      package_name: 'Super 140',
                      package_name_ar: 'سرعة سوبر 140',
                      balance_egp: 100.0,
                      renewal_egp: 360.0,
                      subscribed_at: '2026-12-01T00:00:00Z',
                      renews_at: '2026-12-31T00:00:00Z',
                      fetched_at: '2026-12-12T17:55:00Z',
                      info: {
                        plan: 'WE IOE VDSL',
                        payment: 'prepaid',
                        speed: { down_kbps: 30720, up_kbps: 3072 },
                      },
                      bundles: [
                        {
                          key: 'home-internet',
                          kind: 'data',
                          name: 'Home internet',
                          unit: 'gb',
                          total: 140,
                          remaining: 15,
                          state: 'active',
                        },
                        {
                          key: 'extra-25',
                          kind: 'addon',
                          name: 'Extra 25 GB',
                          unit: 'gb',
                          total: 25,
                          remaining: 10,
                          state: 'active',
                        },
                      ],
                    },
                    stats: {
                      bundles: {
                        'home-internet': {
                          days: {
                            '2026-12-10': [6.5],
                            '2026-12-11': [7.2],
                          },
                          renewals: [],
                          seen: 1797000000,
                        },
                      },
                    },
                  },
                ],
              }),
            );
            return;
          }

          if (req.method === 'POST' && url.pathname === '/v1/lines/verify') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                owner_name: 'Verified User',
                package_name: 'Flex 100',
                balance_egp: 50,
                bundles: [],
                fetched_at: new Date().toISOString(),
              }),
            );
            return;
          }

          if (req.method === 'POST' && url.pathname === '/v1/lines') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'line-new-123' }));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/v1/ops') {
            receivedOps.push(body);
            res.writeHead(204);
            res.end();
            return;
          }

          if (req.method === 'POST' && url.pathname === '/v1/refresh') {
            receivedRefresh.push(body);
            res.writeHead(202);
            res.end();
            return;
          }

          if (req.method === 'POST' && url.pathname.startsWith('/v1/captcha/')) {
            const id = url.pathname.slice('/v1/captcha/'.length);
            receivedCaptchas.push({ id, code: body?.code ?? null });
            res.writeHead(204);
            res.end();
            return;
          }

          if (req.method === 'GET' && url.pathname === '/v1/report') {
            res.writeHead(200, {
              'Content-Type': 'application/pdf',
              'Content-Disposition': 'attachment; filename="klue-report.pdf"',
            });
            res.end(Buffer.from('%PDF-1.4 mock report'));
            return;
          }

          if (req.method === 'GET' && url.pathname === '/v1/events') {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            });
            res.write(`data: ${JSON.stringify({ type: 'rev', epoch: 'ep-1', rev: 5 })}\n\n`);
            res.write(
              `data: ${JSON.stringify({ type: 'captcha', id: 'cap-99', image: 'AAAA' })}\n\n`,
            );
            setTimeout(() => res.end(), 120);
            return;
          }

          res.writeHead(404);
          res.end();
        });
      },
    );

    await new Promise<void>((resolve) => mockKlueServer.listen(0, '127.0.0.1', resolve));
    mockKluePort = (mockKlueServer.address() as { port: number }).port;

    const config: PortalConfig = {
      port: 0,
      nodeEnv: 'test',
      sqlitePath: ':memory:',
      engineMode: 'klue-server',
      authMode: 'hybrid',
      jwtSecret: JWT_SECRET,
      jwtExpiresIn: '1h',
      masterEncryptionKey: MASTER_KEY,
      adminEmail: 'admin@klue.local',
      adminPassword: 'secret-password',
      adminName: 'Admin',
      klueServerUrl: `https://127.0.0.1:${mockKluePort}`,
      klueServerKey: `${KLUE_SECRET}.${cert.fingerprint}`,
      klueDeviceId: 'test-device',
      klueDeviceName: 'Test Portal',
      defaultBrand: 'odoo',
    };

    const instance = createApp(config);
    portalDb = instance.db;
    portalServer = http.createServer(instance.app);
    await new Promise<void>((resolve) => portalServer.listen(0, '127.0.0.1', resolve));
    const portalPort = (portalServer.address() as { port: number }).port;
    portalBaseUrl = `http://127.0.0.1:${portalPort}`;
  });

  after(async () => {
    portalDb?.close();
    await new Promise<void>((resolve) => portalServer?.close(() => resolve()));
    await new Promise<void>((resolve) => mockKlueServer?.close(() => resolve()));
  });

  it('rejects mismatched certificate fingerprint without ever sending Bearer secret', async () => {
    const wrongEndpoint = resolveKlueEndpoint(
      `https://127.0.0.1:${mockKluePort}`,
      'SHOULD_NEVER_BE_SENT_ON_BAD_PIN.WrongFingerprint_0123456789abcdef',
    );
    assert.ok(wrongEndpoint);
    const badClient = new KlueClient(wrongEndpoint, {
      deviceId: 'bad',
      deviceName: 'bad',
    });
    await assert.rejects(
      () => badClient.requestJson('GET', '/v1/health'),
      /fingerprint mismatch/i,
    );
    assert.equal(leakedBadPinAuthHeader, false);
  });

  it('supports standalone admin login, shared HR Portal SSO JWTs, and RBAC', async () => {
    // 1. Standalone login
    const loginRes = await fetch(`${portalBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@klue.local', password: 'secret-password' }),
    });
    assert.equal(loginRes.status, 200);
    const { token: adminToken, user } = (await loginRes.json()) as {
      token: string;
      user: { role: string; permissions: string[] };
    };
    assert.equal(user.role, 'admin');
    assert.ok(user.permissions.includes('telecom_manage'));

    // 2. Shared HR Portal SSO JWT (viewer with telecom_view only)
    const ssoViewerToken = jwt.sign(
      { sub: 'hr-emp-42', email: 'viewer@company.com', name: 'Viewer', role: 'employee', permissions: ['telecom_view'] },
      JWT_SECRET,
      { expiresIn: '1h' },
    );

    // Viewer can read lines & status
    const statusRes = await fetch(`${portalBaseUrl}/api/telecom/status`, {
      headers: { Authorization: `Bearer ${ssoViewerToken}` },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { connected: boolean; version: string };
    assert.equal(statusBody.connected, true);
    assert.equal(statusBody.version, '0.8.2');

    // Viewer CANNOT trigger refresh or add lines (403)
    const deniedRefresh = await fetch(`${portalBaseUrl}/api/telecom/refresh-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ssoViewerToken}` },
    });
    assert.equal(deniedRefresh.status, 403);

    // 3. Shared HR Portal SSO JWT with super_admin gets full access
    const superAdminSso = jwt.sign(
      { sub: 'hr-super', email: 'ceo@company.com', name: 'Super', role: 'super_admin' },
      JWT_SECRET,
      { expiresIn: '1h' },
    );
    const refreshAllRes = await fetch(`${portalBaseUrl}/api/telecom/refresh-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminSso}` },
    });
    assert.equal(refreshAllRes.status, 202);
    assert.deepEqual(receivedRefresh.at(-1), { ids: null });

    // 4. Lines normalization (bundle consolidation + low quota + history + VAT calc)
    const linesRes = await fetch(`${portalBaseUrl}/api/telecom/lines`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(linesRes.status, 200);
    const linesBody = (await linesRes.json()) as {
      lines: Array<{
        id: string;
        mainQuota: { total: number; remaining: number; parts: unknown[] };
        isLowQuota: boolean;
        rechargeNeededEgp: number;
        rechargeNeededWithVatEgp: number;
        usageHistory: Record<string, { daily: unknown[]; monthly: unknown[] }>;
      }>;
    };
    assert.equal(linesBody.lines.length, 1);
    const line = linesBody.lines[0];
    // Consolidated 140 + 25 = 165 GB total, 15 + 10 = 25 GB remaining
    assert.equal(line.mainQuota.total, 165);
    assert.equal(line.mainQuota.remaining, 25);
    assert.equal(line.mainQuota.parts.length, 2);
    // 25 GB <= 20% of 165 (33 GB) => low quota alert!
    assert.equal(line.isLowQuota, true);
    assert.equal(line.rechargeNeededEgp, 260);
    assert.equal(line.rechargeNeededWithVatEgp, 296.4);
    assert.equal(line.usageHistory['home-internet'].daily.length, 2);
    assert.equal(line.usageHistory['home-internet'].monthly.length, 1);

    // 5. Add, patch, delete, refresh single line, captcha, PDF report
    const addRes = await fetch(`${portalBaseUrl}/api/telecom/lines`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        carrier: 'vodafone',
        lineType: 'mobile',
        number: '01001285532',
        password: 'pw',
        nickname: 'Work Mobile',
      }),
    });
    assert.equal(addRes.status, 201);

    const patchRes = await fetch(`${portalBaseUrl}/api/telecom/lines/line-we-1`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ nickname: 'Main Office Fiber', refresh: '3h' }),
    });
    assert.equal(patchRes.status, 200);
    assert.deepEqual(receivedOps.at(-1), [
      { op: 'rename', id: 'line-we-1', nickname: 'Main Office Fiber' },
      { op: 'set_refresh', id: 'line-we-1', every: '3h' },
    ]);

    const captchaRes = await fetch(`${portalBaseUrl}/api/telecom/captcha/cap-99`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: 'AB12' }),
    });
    assert.equal(captchaRes.status, 204);
    assert.deepEqual(receivedCaptchas.at(-1), { id: 'cap-99', code: 'AB12' });

    const delRes = await fetch(`${portalBaseUrl}/api/telecom/lines/line-we-1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delRes.status, 204);
    assert.deepEqual(receivedOps.at(-1), [{ op: 'remove_account', id: 'line-we-1' }]);

    const pdfRes = await fetch(`${portalBaseUrl}/api/telecom/report?lang=ar&period=week`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfText = await pdfRes.text();
    assert.ok(pdfText.startsWith('%PDF-1.4'));

    // 6. SSE events: admin gets captcha events, viewer does NOT
    const readSse = async (token: string): Promise<string> => {
      const controller = new AbortController();
      const res = await fetch(`${portalBaseUrl}/api/telecom/events?token=${encodeURIComponent(token)}`, {
        signal: controller.signal,
      });
      const reader = res.body!.getReader();
      let text = '';
      setTimeout(() => controller.abort(), 250);
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          text += new TextDecoder().decode(value);
        }
      } catch {
        // expected abort after collecting stream
      }
      return text;
    };

    const [adminSse, viewerSse] = await Promise.all([
      readSse(adminToken),
      readSse(ssoViewerToken),
    ]);
    assert.ok(adminSse.includes('"type":"rev"'));
    assert.ok(adminSse.includes('"type":"captcha"'));
    assert.ok(viewerSse.includes('"type":"rev"'));
    assert.ok(!viewerSse.includes('"type":"captcha"'));
  });
});

describe('Pure Node.js Native Engine (SQLite + WE/Vodafone/Orange parsers, zero Rust binary)', () => {
  const FIXTURES = path.resolve(process.cwd(), '../crates/klue-core/tests/fixtures');
  const readFixture = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

  it('parses real WE, Vodafone, and Orange Klue carrier fixtures accurately', () => {
    // WE fixture
    const weOffers = readFixture('we_offerings.json');
    const wePkg = parseWeMainOffering(weOffers);
    assert.ok(wePkg);
    assert.equal(wePkg.id, '820058');
    assert.equal(wePkg.speed?.down_kbps, 30720);
    assert.equal(parseWeRenewalPrice(weOffers), 395);

    const weUsage = buildWeUsage(readFixture('we_free_units_topups.json'), wePkg, 50, 'Ahmed');
    assert.equal(weUsage.bundles.length, 3);
    assert.equal(weUsage.package_name, 'Super 3 speed (250 GB)');
    assert.equal(parseWeAssociatedLines(readFixture('we_lines.json')).length, 3);

    // WE owner name: deep case-insensitive lookup like klue-core `we::owner_name`
    assert.equal(
      findOwnerName({ customer: { custName: 'MOSTAFA HASSAN ALI' } }, '0223584417'),
      'Mostafa Hassan Ali',
    );
    assert.equal(
      findOwnerName({ subscriber: { firstName: 'Mostafa', lastName: 'Ali' } }, '0223584417'),
      'Mostafa Ali',
    );
    assert.equal(
      findOwnerName(
        {
          token: 't',
          account: { acctId: '1', acctName: '0237612622' },
          subscriber: { subscriberId: 2, serviceInfo: { CustomerName: 'الجمعيه التعاونيه الزراعيه' } },
        },
        '0237612622',
      ),
      'الجمعيه التعاونيه الزراعيه',
    );
    assert.equal(findOwnerName({ account: { acctName: '0223584417' } }, '0223584417'), null);

    // Vodafone fixture
    const vfUsage = parseVodafoneUsage(readFixture('vf_usage.json'), 'Mostafa', null, null);
    assert.equal(vfUsage.balance_egp, 37.25);
    assert.equal(vfUsage.package_name, 'Flex 70');
    assert.equal(vfUsage.bundles[0].unit, 'mb');
    assert.equal(parseVodafoneConsumption(readFixture('vf_consumption.json'))?.calls, 95.5);
    assert.equal(parseVodafonePayments(readFixture('vf_payments.json'))?.length, 3);

    // Orange DSL fixture
    const orUsage = parseOrangeDslUsage(
      readFixture('or_dsl_usage.json'),
      { number: '0233456789', ownerName: 'Mostafa Hassan Ali', status: 'Active' },
      null,
    );
    assert.equal(orUsage.renewal_egp, 660);
    assert.equal(orUsage.bundles.length, 2);
    assert.equal(orUsage.bundles[0].total, 500);
    assert.ok(parseOrangeDate('20261216000000'));
    assert.ok(parseOrangeDate('/Date(1764892800000+0200)/'));
  });

  it('runs end-to-end native SQLite lifecycle with encrypted passwords, captcha, refresh, and PDF', async () => {
    let fetchCalls = 0;
    const config: PortalConfig = {
      port: 0,
      nodeEnv: 'test',
      sqlitePath: ':memory:',
      engineMode: 'native',
      authMode: 'standalone',
      jwtSecret: 'native-test-jwt-secret',
      jwtExpiresIn: '1h',
      masterEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      adminEmail: 'admin@klue.local',
      adminPassword: 'native-password',
      adminName: 'Native Admin',
      klueServerUrl: null,
      klueServerKey: null,
      klueDeviceId: 'native',
      klueDeviceName: 'Native',
      defaultBrand: 'paradigm',
    };

    const instance = createApp(config, {
      enableScheduler: false,
      carrierFetcher: async (_carrier, _line, _signIn, _target, _pw, ctx) => {
        fetchCalls++;
        if (fetchCalls === 2 && ctx.askCaptcha) {
          const code = await ctx.askCaptcha(Buffer.from('fake-jpeg'));
          assert.equal(code, 'XY77');
        }
        const rem = fetchCalls === 1 ? 80 : 72;
        return {
          owner_name: 'Ahmed',
          package_name: 'Super 140',
          balance_egp: 150,
          renewal_egp: 360,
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
              total: 140,
              remaining: rem,
              state: 'active',
            },
          ],
        };
      },
    });

    const server = http.createServer(instance.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Login
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@klue.local', password: 'native-password' }),
      });
      assert.equal(loginRes.status, 200);
      const { token } = (await loginRes.json()) as { token: string };

      // Status reports native engine connected immediately
      const stRes = await fetch(`${base}/api/telecom/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const st = (await stRes.json()) as { engineMode: string; connected: boolean };
      assert.equal(st.engineMode, 'native');
      assert.equal(st.connected, true);

      // Add line -> verifies via carrierFetcher & encrypts password in SQLite
      const addRes = await fetch(`${base}/api/telecom/lines`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          carrier: 'we',
          lineType: 'landline',
          number: '0223584417',
          password: 'my-secret-carrier-pw',
          nickname: 'Office Line',
        }),
      });
      assert.equal(addRes.status, 201);
      const { id } = (await addRes.json()) as { id: string };

      // Confirm password in SQLite is AES-256-GCM encrypted (never plaintext)
      const rawRow = instance.db.sqlite
        .prepare('SELECT password_enc FROM telecom_lines WHERE id = ?')
        .get(id) as { password_enc: string };
      assert.ok(isEncryptedPayload(rawRow.password_enc));
      assert.notEqual(rawRow.password_enc, 'my-secret-carrier-pw');

      // Listen for captcha event & trigger refresh (fetchCalls === 2 triggers captcha)
      let captchaId: string | null = null;
      const onEvent = (evt: Record<string, unknown>) => {
        if (evt.type === 'captcha' && typeof evt.id === 'string') {
          captchaId = evt.id;
          void fetch(`${base}/api/telecom/captcha/${encodeURIComponent(captchaId)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: 'XY77' }),
          });
        }
      };
      instance.nativeEngine!.events.on('event', onEvent);
      await instance.nativeEngine!.refreshLine(id);
      instance.nativeEngine!.events.off('event', onEvent);
      assert.ok(captchaId);

      // Verify updated quota (80 -> 72 GB) and daily delta (8 GB) recorded in history/stats
      const linesRes = await fetch(`${base}/api/telecom/lines`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const linesJson = (await linesRes.json()) as {
        lines: Array<{
          mainQuota: { remaining: number };
          usageHistory: Record<string, { daily: Array<{ used: number }> }>;
        }>;
      };
      assert.equal(linesJson.lines[0].mainQuota.remaining, 72);
      assert.equal(linesJson.lines[0].usageHistory['home-internet'].daily[0].used, 8);

      // Generate native PDF report (PDFKit graphical report)
      const pdfRes = await fetch(`${base}/api/telecom/report?lang=en`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      assert.ok(pdfBuf.subarray(0, 5).toString('latin1').startsWith('%PDF-'));
      assert.ok(pdfBuf.length > 1000, 'Expected rich PDFKit report bytes');

      // Also verify Arabic PDF generation succeeds cleanly
      const pdfArRes = await fetch(`${base}/api/telecom/report?lang=ar`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(pdfArRes.status, 200);
      const pdfArBuf = Buffer.from(await pdfArRes.arrayBuffer());
      assert.ok(pdfArBuf.subarray(0, 5).toString('latin1').startsWith('%PDF-'));
    } finally {
      instance.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('solves real Klue WE captcha fixtures with the embedded ONNX AI model', async () => {
    const captchaDir = path.resolve(process.cwd(), '../crates/klue-core/tests/captchas');
    assert.ok(fs.existsSync(captchaDir), 'Expected crates/klue-core/tests/captchas fixtures');

    const solver = new WeCaptchaOnnxSolver();
    assert.equal(solver.isAvailable(), true);

    const files = fs
      .readdirSync(captchaDir)
      .filter((f) => f.endsWith('.jpg'))
      .slice(0, 10);
    assert.ok(files.length >= 5);

    let solvedCorrectly = 0;
    let confidentWrong = 0;
    for (const file of files) {
      const expected = path.basename(file, '.jpg');
      const bytes = fs.readFileSync(path.join(captchaDir, file));
      const answer = await solver.solve(bytes);
      if (answer !== null) {
        if (answer === expected) {
          solvedCorrectly++;
        } else {
          confidentWrong++;
        }
      }
    }
    assert.equal(confidentWrong, 0, 'Confident ONNX answers should not misclassify');
    assert.ok(
      solvedCorrectly >= Math.floor(files.length * 0.7),
      `Expected >=70% solved, got ${solvedCorrectly}/${files.length}`,
    );
  });

  it('supports hourly stats, multi-threshold alerts, HMAC webhooks, groups, and JSON backup roundtrip', async () => {
    const webhookHits: Array<{ signature: string | undefined; rawBody: string; json: Record<string, unknown> }> = [];
    const webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        webhookHits.push({
          signature: typeof req.headers['x-klue-signature'] === 'string'
            ? req.headers['x-klue-signature']
            : undefined,
          rawBody,
          json: JSON.parse(rawBody) as Record<string, unknown>,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
    const webhookPort = (webhookServer.address() as { port: number }).port;
    const webhookUrl = `http://127.0.0.1:${webhookPort}/hook`;
    const webhookSecret = 'super-secret-hmac-key';

    let fetchCount = 0;
    const config: PortalConfig = {
      port: 0,
      nodeEnv: 'test',
      sqlitePath: ':memory:',
      engineMode: 'native',
      authMode: 'standalone',
      jwtSecret: 'native-parity-jwt-secret',
      jwtExpiresIn: '1h',
      masterEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      adminEmail: 'admin@klue.local',
      adminPassword: 'native-password',
      adminName: 'Native Admin',
      klueServerUrl: null,
      klueServerKey: null,
      klueDeviceId: 'native',
      klueDeviceName: 'Native',
      defaultBrand: 'odoo',
    };

    const instance = createApp(config, {
      enableScheduler: false,
      carrierFetcher: async () => {
        fetchCount++;
        // First add: 100 GB remaining; second refresh: 18 GB remaining (triggers 20% alert!)
        const rem = fetchCount === 1 ? 100 : 18;
        return {
          owner_name: 'Ahmed',
          package_name: 'Super 140',
          balance_egp: 90,
          renewal_egp: 360,
          subscribed_at: new Date(Date.now() - 86_400_000 * 5).toISOString(),
          renews_at: new Date(Date.now() + 86_400_000 * 20).toISOString(),
          fetched_at: new Date().toISOString(),
          info: { payment: 'prepaid', status: 'Active' },
          bundles: [
            {
              key: 'home-internet',
              kind: 'data',
              name: 'Home internet',
              unit: 'gb',
              total: 100,
              remaining: rem,
              state: 'active',
            },
          ],
        };
      },
    });

    const server = http.createServer(instance.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@klue.local', password: 'native-password' }),
      });
      const { token } = (await loginRes.json()) as { token: string };
      const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // 1. Add line
      const addRes = await fetch(`${base}/api/telecom/lines`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          carrier: 'we',
          lineType: 'landline',
          number: '0223589999',
          password: 'carrier-password',
          nickname: 'Branch 1',
        }),
      });
      assert.equal(addRes.status, 201);
      const { id: lineId } = (await addRes.json()) as { id: string };

      // 2. Configure multi-threshold alerts on the line
      const patchRes = await fetch(`${base}/api/telecom/lines/${encodeURIComponent(lineId)}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          alerts: {
            bundles: {
              'home-internet': {
                enabled: true,
                value: 20,
                mode: 'percent',
                more: [{ value: 10, mode: 'amount' }],
              },
            },
            renewal: { enabled: true, value: 3, unit: 'days' },
            renewal_day: true,
          },
        }),
      });
      assert.equal(patchRes.status, 200);

      // 3. Configure HMAC-signed JSON webhook + encrypted secrets
      const whId = 'wh-ops-1';
      const chRes = await fetch(`${base}/api/telecom/channels`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          webhooks: [
            {
              id: whId,
              name: 'Ops Webhook',
              kind: 'json',
              lines: null,
              alerts: { quota: true, renewal: true },
              dailyReport: true,
            },
          ],
        }),
      });
      assert.equal(chRes.status, 200);

      const urlRes = await fetch(`${base}/api/telecom/channels/secret`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ name: `webhook.${whId}.url`, value: webhookUrl }),
      });
      assert.equal(urlRes.status, 200);
      const signRes = await fetch(`${base}/api/telecom/channels/secret`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ name: `webhook.${whId}.signing`, value: webhookSecret }),
      });
      assert.equal(signRes.status, 200);

      // Verify secret stored encrypted in SQLite and never leaked in GET /api/telecom/channels
      const rawSecretRow = instance.db.sqlite
        .prepare('SELECT value, encrypted FROM settings WHERE key = ?')
        .get(`secret:webhook.${whId}.url`) as { value: string; encrypted: number };
      assert.equal(rawSecretRow.encrypted, 1);
      assert.ok(isEncryptedPayload(rawSecretRow.value));
      assert.notEqual(rawSecretRow.value, webhookUrl);

      const getCh = await fetch(`${base}/api/telecom/channels`, { headers: authHeaders });
      const chJson = (await getCh.json()) as { secretsSet: string[]; captchaModelLoaded: boolean };
      assert.ok(chJson.secretsSet.includes(`webhook.${whId}.url`));
      assert.ok(chJson.secretsSet.includes(`webhook.${whId}.signing`));
      assert.equal(chJson.captchaModelLoaded, true);
      assert.ok(!JSON.stringify(chJson).includes(webhookUrl));

      // 4. Send test webhook & verify HMAC-SHA256 signature
      const testRes = await fetch(`${base}/api/telecom/channels/test`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'webhook', webhookId: whId }),
      });
      assert.equal(testRes.status, 200);
      assert.equal(webhookHits.length, 1);
      const expectedTestSig =
        'sha256=' + crypto.createHmac('sha256', webhookSecret).update(webhookHits[0].rawBody).digest('hex');
      assert.equal(webhookHits[0].signature, expectedTestSig);
      assert.equal(webhookHits[0].json.event, 'test');

      // 5. Refresh line (100 -> 18 GB) -> records hourly usage + fires low-quota alert to webhook
      await instance.nativeEngine!.refreshLine(lineId);
      const deadline = Date.now() + 1500;
      while (webhookHits.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(webhookHits.length, 2);
      assert.equal(webhookHits[1].json.event, 'quota_low');

      const linesAfter = (await (await fetch(`${base}/api/telecom/lines`, { headers: authHeaders })).json()) as {
        lines: Array<{
          usageHistory: Record<
            string,
            { daily: Array<{ used: number }>; hourly: Array<{ used: number }> }
          >;
        }>;
      };
      const hist = linesAfter.lines[0].usageHistory['home-internet'];
      assert.equal(hist.daily[0].used, 82);
      assert.ok(hist.hourly.length >= 1, 'Expected hourly usage bucket to be populated');
      assert.equal(hist.hourly.reduce((s, p) => s + p.used, 0), 82);

      // 6. Custom Home Groups / Tabs CRUD (including pinned extraBundles)
      const createGroupRes = await fetch(`${base}/api/telecom/groups`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: 'Cairo Branches', lineIds: [lineId] }),
      });
      assert.equal(createGroupRes.status, 201);
      const { group } = (await createGroupRes.json()) as {
        group: { id: string; name: string; extraBundles?: Array<{ lineId: string; bundleKey: string }> };
      };
      assert.equal(group.name, 'Cairo Branches');

      const patchGroupRes = await fetch(`${base}/api/telecom/groups/${encodeURIComponent(group.id)}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Ahmed Naseem',
          lineIds: [lineId],
          extraBundles: [{ lineId, bundleKey: 'social-1' }],
        }),
      });
      assert.equal(patchGroupRes.status, 200);
      const { group: patchedGroup } = (await patchGroupRes.json()) as {
        group: { name: string; extraBundles: Array<{ lineId: string; bundleKey: string }> };
      };
      assert.equal(patchedGroup.name, 'Ahmed Naseem');
      assert.deepEqual(patchedGroup.extraBundles, [{ lineId, bundleKey: 'social-1' }]);

      // 7. Global Alert Defaults & Apply to all numbers
      const applyRes = await fetch(`${base}/api/telecom/alerts/apply-all`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          mainQuotaEnabled: true,
          mainQuotaValue: 15,
          mainQuotaMore: [5],
          otherBundlesEnabled: true,
          renewalEnabled: true,
          renewalValue: 3,
          renewalUnit: 'days',
          renewalDay: true,
        }),
      });
      assert.equal(applyRes.status, 200);
      const applyJson = (await applyRes.json()) as { ok: boolean; updated: number };
      assert.equal(applyJson.ok, true);
      assert.equal(applyJson.updated, 1);

      // 8. Passphrase-Sealed .klue Export & Import (Argon2id + XChaCha20-Poly1305)
      const sealedRes = await fetch(`${base}/api/telecom/export`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ids: [lineId], passphrase: 'my-strong-passphrase' }),
      });
      assert.equal(sealedRes.status, 200);
      const sealedBackup = (await sealedRes.json()) as {
        format: string;
        version: number;
        seal: { kdf: string };
        lines: Array<{ password?: string }>;
        groups: unknown[];
      };
      assert.equal(sealedBackup.format, 'klue-export');
      assert.equal(sealedBackup.version, 1);
      assert.equal(sealedBackup.seal.kdf, 'argon2id');
      assert.equal(sealedBackup.lines.length, 1);
      assert.ok(sealedBackup.lines[0].password && sealedBackup.lines[0].password !== 'carrier-password');

      // Importing sealed .klue with WRONG passphrase must fail cleanly (400)
      const wrongPassRes = await fetch(`${base}/api/telecom/import`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ payload: sealedBackup, passphrase: 'wrong-passphrase' }),
      });
      assert.equal(wrongPassRes.status, 400);

      // Importing sealed .klue with CORRECT passphrase decrypts & restores password
      const importRes = await fetch(`${base}/api/telecom/import`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ payload: sealedBackup, passphrase: 'my-strong-passphrase' }),
      });
      assert.equal(importRes.status, 200);
      const importSummary = (await importRes.json()) as {
        ok: boolean;
        mergedLines: number;
        restoredPasswords: number;
      };
      assert.equal(importSummary.ok, true);
      assert.equal(importSummary.mergedLines, 1);
      assert.equal(importSummary.restoredPasswords, 1);
      assert.equal(instance.db.getTelecomPassword(lineId), 'carrier-password');

      // 9. In-place password update & Live Debug Console Logs & Carrier order
      const pwUpdateRes = await fetch(`${base}/api/telecom/lines/${encodeURIComponent(lineId)}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ password: 'rotated-carrier-pw' }),
      });
      assert.equal(pwUpdateRes.status, 200);
      assert.equal(instance.db.getTelecomPassword(lineId), 'rotated-carrier-pw');

      const orderRes = await fetch(`${base}/api/telecom/settings/preferences`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ carrierOrder: ['orange', 'vodafone', 'we', 'etisalat'] }),
      });
      assert.equal(orderRes.status, 200);

      const logsRes = await fetch(`${base}/api/telecom/logs`, { headers: authHeaders });
      assert.equal(logsRes.status, 200);
      const logsJson = (await logsRes.json()) as { logs: Array<{ target: string; message: string }> };
      assert.ok(logsJson.logs.length >= 2);
      assert.ok(logsJson.logs.some((l) => l.target === 'transfer'));

      // 10. Browser-side Speed Test (Cloudflare edge + Portal Server probes + SQLite history CRUD)
      const mockEdge = http.createServer((req, res) => {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname === '/__down') {
          const n = Math.min(256_000, Math.max(0, Number(u.searchParams.get('bytes')) || 0));
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Access-Control-Allow-Origin': '*',
            'cf-meta-ip': '197.55.1.10',
            'cf-meta-colo': 'CAI',
          });
          res.end(Buffer.alloc(n, 0x61));
          return;
        }
        if (u.pathname === '/__up') {
          req.resume();
          req.on('end', () => {
            res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
            res.end('ok');
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => mockEdge.listen(0, '127.0.0.1', resolve));
      const edgePort = (mockEdge.address() as { port: number }).port;
      try {
        // 10a. Cloudflare Edge browser-side test
        const phases: string[] = [];
        const cfMeasured = await runBrowserSpeedTest({
          target: 'cloudflare',
          cloudflareBaseUrl: `http://127.0.0.1:${edgePort}`,
          downloadStages: [32_000, 128_000],
          uploadStages: [32_000, 64_000],
          onProgress: (e) => phases.push(e.phase),
        });
        assert.equal(cfMeasured.usedTarget, 'cloudflare');
        assert.equal(cfMeasured.serverLocation, 'Cloudflare (CAI)');
        assert.equal(cfMeasured.publicIp, '197.55.1.10');
        assert.ok(cfMeasured.downloadMbps > 0);
        assert.ok(cfMeasured.uploadMbps > 0);
        assert.ok(phases.includes('ping') && phases.includes('download') && phases.includes('upload'));

        // 10b. Portal Server browser-side test (same-origin VPS endpoints)
        const srvMeasured = await runBrowserSpeedTest({
          target: 'server',
          portalBaseUrl: base,
          authToken: token,
          downloadStages: [32_000, 128_000],
          uploadStages: [32_000, 64_000],
        });
        assert.equal(srvMeasured.usedTarget, 'server');
        assert.ok(srvMeasured.downloadMbps > 0);
        assert.ok(srvMeasured.uploadMbps > 0);

        // 10c. Save via POST /api/telecom/speedtest/results, list, and delete
        const saveRes = await fetch(`${base}/api/telecom/speedtest/results`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            lineId,
            lineLabel: 'Branch 1',
            ...cfMeasured,
          }),
        });
        assert.equal(saveRes.status, 201);
        const { test: saved } = (await saveRes.json()) as {
          test: { id: string; serverLocation: string };
        };
        assert.equal(saved.serverLocation, 'Cloudflare (CAI)');

        const histRes = await fetch(`${base}/api/telecom/speedtest/history`, {
          headers: authHeaders,
        });
        assert.equal(histRes.status, 200);
        const histJson = (await histRes.json()) as { tests: Array<{ id: string; serverLocation: string }> };
        assert.equal(histJson.tests.length, 1);
        assert.equal(histJson.tests[0].id, saved.id);

        const delSpeedRes = await fetch(`${base}/api/telecom/speedtest/${encodeURIComponent(saved.id)}`, {
          method: 'DELETE',
          headers: authHeaders,
        });
        assert.equal(delSpeedRes.status, 204);
      } finally {
        await new Promise<void>((resolve) => mockEdge.close(() => resolve()));
      }
    } finally {
      instance.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => webhookServer.close(() => resolve()));
    }
  });
});
