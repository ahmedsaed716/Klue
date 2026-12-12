import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type http from 'node:http';
import { computeCertFingerprint } from './klueClient.js';

const PORT = Number(process.env.DEMO_KLUE_PORT ?? 8443);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const CERT_PATH = path.join(DATA_DIR, 'demo-klue.crt');
const KEY_PATH = path.join(DATA_DIR, 'demo-klue.key');
const SECRET_PATH = path.join(DATA_DIR, 'demo-klue.secret');

function ensureIdentity(): { certPem: string; keyPem: string; secret: string; fingerprint: string } {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (!fs.existsSync(CERT_PATH) || !fs.existsSync(KEY_PATH)) {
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
        KEY_PATH,
        '-out',
        CERT_PATH,
        '-days',
        '365',
        '-subj',
        '/CN=klue-server',
      ],
      { stdio: 'pipe' },
    );
  }

  let secret: string;
  if (fs.existsSync(SECRET_PATH)) {
    secret = fs.readFileSync(SECRET_PATH, 'utf8').trim();
  } else {
    secret = crypto.randomBytes(24).toString('base64url');
    fs.writeFileSync(SECRET_PATH, secret, 'utf8');
  }

  const certPem = fs.readFileSync(CERT_PATH, 'utf8');
  const keyPem = fs.readFileSync(KEY_PATH, 'utf8');
  const x509 = new crypto.X509Certificate(certPem);
  const fingerprint = computeCertFingerprint(Buffer.from(x509.raw));

  // Auto-provision web/.env for local demo if not present
  const envPath = path.resolve(process.cwd(), '.env');
  const klueKey = `${secret}.${fingerprint}`;
  const klueUrl = `https://127.0.0.1:${PORT}`;
  if (!fs.existsSync(envPath)) {
    const envContent = [
      'PORT=4010',
      'NODE_ENV=development',
      'SQLITE_PATH=./data/portal.db',
      'AUTH_MODE=hybrid',
      'JWT_SECRET=klue-portal-dev-jwt-secret-change-in-production',
      'JWT_EXPIRES_IN=12h',
      `MASTER_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('hex')}`,
      'ADMIN_EMAIL=admin@klue.local',
      'ADMIN_PASSWORD=admin123',
      'ADMIN_NAME=Portal Admin',
      `KLUE_SERVER_URL=${klueUrl}`,
      `KLUE_SERVER_KEY=${klueKey}`,
      'KLUE_DEVICE_NAME=Klue Web Portal',
      'DEFAULT_BRAND=odoo',
      '',
    ].join('\n');
    fs.writeFileSync(envPath, envContent, 'utf8');
  }

  return { certPem, keyPem, secret, fingerprint };
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function daysFromNowIso(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function makeDailyStats(daysCount: number, avgDaily: number, seed: number): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (let i = daysCount; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000);
    const key = d.toISOString().slice(0, 10);
    const wave = 0.65 + (((i * 37 + seed * 13) % 100) / 100) * 0.85;
    out[key] = [Math.round(avgDaily * wave * 100) / 100];
  }
  return out;
}

function makeSamples(total: number, remaining: number, days: number): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const used = Math.max(0, total - remaining);
  const steps = Math.max(10, days * 2);
  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const ts = Math.floor((Date.now() - (1 - frac) * days * 86_400_000) / 1000);
    const rem = Math.max(0, Math.round((total - used * frac) * 100) / 100);
    out.push([ts, rem, total]);
  }
  return out;
}

const startedAt = new Date().toISOString();
const epoch = `demo-${Date.now()}`;
let rev = 1;
const refreshing = new Set<string>();
let refreshingAll = false;

const sharedSettings = {
  refresh: '1h',
  carrier_order: ['we', 'vodafone', 'orange', 'etisalat'],
  alerts: {
    main_quota: true,
    other_bundles: false,
    percent: 15,
    more: [],
    renewal: { enabled: true, value: 2, unit: 'days' },
    renewal_day: true,
  },
  vat_included: false,
  consolidate: true,
};

let serverSettings = {
  name: 'Klue Demo Server',
  lang: 'en',
  clock: '24h',
  proxy: { enabled: false, url: '', username: '', carriers: [] },
  telegram: { bot: null, chats: [] },
  email: { enabled: false, host: '', port: 465, security: 'tls', username: '', from: '', destinations: [] },
  webhooks: [],
  report: { period: 'cycle', daily_at: '21:30' },
  secrets: [] as string[],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const accounts: any[] = [
  {
    id: 'demo-we-hq',
    carrier: 'we',
    line: 'landline',
    number: '0223584417',
    nickname: 'HQ Office Fiber',
    owner_name: 'Ahmed Saeed',
    refresh: null,
    archived: false,
    created_at: daysAgoIso(180),
    main_bundle: null,
    last_error: null,
    last_attempt: daysAgoIso(0.01),
    alerts: {
      bundles: { 'home-internet': { enabled: true, value: 20, mode: 'amount', more: [] } },
      renewal: { enabled: true, value: 2, unit: 'days' },
      renewal_day: true,
    },
    usage: {
      owner_name: 'Ahmed Saeed',
      package_name: 'Super 140',
      package_name_ar: 'سرعة سوبر 140',
      balance_egp: 214.35,
      owed_egp: null,
      renewal_egp: 360.0,
      subscribed_at: daysAgoIso(16),
      renews_at: daysFromNowIso(14),
      fetched_at: new Date(Date.now() - 120_000).toISOString(),
      info: {
        plan: 'WE IOE VDSL Primary Prepaid',
        plan_ar: null,
        speed: { down_kbps: 30720, up_kbps: 3072, throttled_kbps: 256 },
        payment: 'prepaid',
        status: 'Active',
      },
      bundles: [
        {
          key: 'home-internet',
          kind: 'data',
          name: 'Home internet',
          name_ar: 'سرعة سوبر 140',
          unit: 'gb',
          total: 140,
          remaining: 62.4,
          starts_at: daysAgoIso(16),
          expires_at: daysFromNowIso(14),
          state: 'active',
        },
        {
          key: 'extra-25-gb',
          kind: 'addon',
          name: 'Extra 25 GB',
          name_ar: '25 جيجا إضافية',
          unit: 'gb',
          total: 25,
          remaining: 18.5,
          starts_at: daysAgoIso(5),
          expires_at: daysFromNowIso(14),
          state: 'active',
        },
      ],
      payments: [
        { at: daysAgoIso(17), amount_egp: 410, method: 'Card •••• 4242', balance_after: 624.35 },
        { at: daysAgoIso(47), amount_egp: 410, method: 'Fawry', balance_after: 418.2 },
      ],
      consumption: null,
    },
    history: {
      bundles: {
        'home-internet': makeSamples(140, 62.4, 16),
        'extra-25-gb': makeSamples(25, 18.5, 5),
      },
    },
    stats: {
      bundles: {
        'home-internet': { days: makeDailyStats(210, 4.8, 1), renewals: [], seen: Math.floor(Date.now() / 1000) },
      },
    },
  },
  {
    id: 'demo-we-alex',
    carrier: 'we',
    line: 'landline',
    number: '0348712290',
    nickname: 'Alexandria Branch',
    owner_name: 'Ahmed Saeed',
    refresh: '15m',
    archived: false,
    created_at: daysAgoIso(120),
    main_bundle: null,
    last_error: null,
    last_attempt: daysAgoIso(0.02),
    alerts: {
      bundles: { 'home-internet': { enabled: true, value: 5, mode: 'amount', more: [] } },
      renewal: { enabled: true, value: 3, unit: 'days' },
      renewal_day: true,
    },
    usage: {
      owner_name: 'Ahmed Saeed',
      package_name: 'Super 25',
      package_name_ar: 'سرعة سوبر 25',
      balance_egp: 12.4,
      owed_egp: null,
      renewal_egp: 145.0,
      subscribed_at: daysAgoIso(28),
      renews_at: daysFromNowIso(2),
      fetched_at: new Date(Date.now() - 240_000).toISOString(),
      info: {
        plan: 'WE IOE ADSL Primary Prepaid',
        speed: { down_kbps: 30720, up_kbps: 3072, throttled_kbps: 256 },
        payment: 'prepaid',
        status: 'Active',
      },
      bundles: [
        {
          key: 'home-internet',
          kind: 'data',
          name: 'Home internet',
          name_ar: 'سرعة سوبر 25',
          unit: 'gb',
          total: 25,
          remaining: 2.9,
          starts_at: daysAgoIso(28),
          expires_at: daysFromNowIso(2),
          state: 'active',
        },
        {
          key: 'all-network-minutes',
          kind: 'minutes',
          name: 'All-network minutes',
          name_ar: 'دقائق لكل الشبكات',
          unit: 'minutes',
          total: 1000,
          remaining: 610,
          starts_at: daysAgoIso(28),
          expires_at: daysFromNowIso(2),
          state: 'active',
        },
      ],
      payments: [{ at: daysAgoIso(29), amount_egp: 165, method: 'EVC', balance_after: 177.4 }],
      consumption: null,
    },
    history: {
      bundles: { 'home-internet': makeSamples(25, 2.9, 28) },
    },
    stats: {
      bundles: {
        'home-internet': { days: makeDailyStats(140, 0.82, 2), renewals: [], seen: Math.floor(Date.now() / 1000) },
      },
    },
  },
  {
    id: 'demo-vf-mobile',
    carrier: 'vodafone',
    line: 'mobile',
    number: '01001285532',
    nickname: 'Executive Mobile',
    owner_name: 'Ahmed Saeed',
    refresh: null,
    archived: false,
    created_at: daysAgoIso(240),
    main_bundle: null,
    last_error: null,
    last_attempt: daysAgoIso(0.01),
    alerts: {
      bundles: { 'plus-98': { enabled: true, value: 15, mode: 'percent', more: [] } },
      renewal: { enabled: true, value: 2, unit: 'days' },
      renewal_day: false,
    },
    usage: {
      owner_name: 'Ahmed Saeed',
      package_name: 'New Plus Bundle 98 LE',
      package_name_ar: 'باقة بلس 98 الجديدة',
      balance_egp: 48.75,
      owed_egp: null,
      renewal_egp: 98.0,
      subscribed_at: daysAgoIso(13),
      renews_at: daysFromNowIso(17),
      fetched_at: new Date(Date.now() - 180_000).toISOString(),
      info: {
        plan: 'Worry Free 14 PT',
        plan_ar: 'ريح بالك 14 قرش',
        payment: 'prepaid',
        status: 'Active',
      },
      bundles: [
        {
          key: 'plus-98',
          kind: 'data',
          name: 'New Plus Bundle 98 LE',
          name_ar: 'باقة بلس 98 الجديدة',
          unit: 'mb',
          total: 4750,
          remaining: 1310,
          starts_at: daysAgoIso(13),
          expires_at: daysFromNowIso(17),
          state: 'active',
        },
        {
          key: 'plus-rollover',
          kind: 'addon',
          name: 'Plus Rollover',
          name_ar: 'الميجابايتس المرحلة من باقة Plus',
          unit: 'mb',
          total: 3000,
          remaining: 820,
          starts_at: daysAgoIso(13),
          expires_at: daysFromNowIso(17),
          state: 'active',
        },
        {
          key: 'vf-minutes',
          kind: 'minutes',
          name: 'All-network minutes',
          name_ar: 'دقائق لكل الشبكات',
          unit: 'minutes',
          total: 1500,
          remaining: 1020,
          starts_at: daysAgoIso(13),
          expires_at: daysFromNowIso(17),
          state: 'active',
        },
      ],
      payments: [
        { at: daysAgoIso(12), amount_egp: 120, method: 'Card •••• 4242', balance_after: null },
        { at: daysAgoIso(40), amount_egp: 135, method: 'Fawry', balance_after: null },
      ],
      consumption: { calls: 118, calls_onnet: 74, calls_egp: 8.26, sms: 6 },
    },
    history: {
      bundles: { 'plus-98': makeSamples(4750, 1310, 13) },
    },
    stats: {
      bundles: {
        'plus-98': { days: makeDailyStats(180, 260, 3), renewals: [], seen: Math.floor(Date.now() / 1000) },
      },
    },
  },
  {
    id: 'demo-or-dsl',
    carrier: 'orange',
    line: 'landline',
    number: '0227531146',
    nickname: 'Cairo Studio DSL',
    owner_name: 'Operations Team',
    refresh: null,
    archived: false,
    created_at: daysAgoIso(90),
    main_bundle: null,
    last_error: null,
    last_attempt: daysAgoIso(0.03),
    alerts: {
      bundles: { 'home-internet-660': { enabled: true, value: 50, mode: 'amount', more: [] } },
      renewal: { enabled: true, value: 3, unit: 'days' },
      renewal_day: true,
    },
    usage: {
      owner_name: 'Operations Team',
      package_name: 'Home Internet 500 GB',
      package_name_ar: 'إنترنت منزلي 500 جيجا',
      balance_egp: 185.0,
      owed_egp: null,
      renewal_egp: 660.0,
      subscribed_at: daysAgoIso(19),
      renews_at: daysFromNowIso(11),
      fetched_at: new Date(Date.now() - 300_000).toISOString(),
      info: {
        plan: 'Home Internet 660',
        payment: 'prepaid',
        speed: { down_kbps: 71680, up_kbps: 7168 },
        status: 'Active',
      },
      bundles: [
        {
          key: 'home-internet-660',
          kind: 'data',
          name: 'Home Internet 500 GB',
          name_ar: 'إنترنت منزلي 500 جيجا',
          unit: 'gb',
          total: 500,
          remaining: 237.2,
          starts_at: daysAgoIso(19),
          expires_at: daysFromNowIso(11),
          state: 'active',
        },
      ],
      payments: [{ at: daysAgoIso(20), amount_egp: 755, method: 'Card •••• 1881', balance_after: 185 }],
      consumption: null,
    },
    history: {
      bundles: { 'home-internet-660': makeSamples(500, 237.2, 19) },
    },
    stats: {
      bundles: {
        'home-internet-660': { days: makeDailyStats(180, 14.2, 4), renewals: [], seen: Math.floor(Date.now() / 1000) },
      },
    },
  },
];

const sseClients = new Set<http.ServerResponse>();

function broadcast(event: Record<string, unknown>) {
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) {
    if (!client.writableEnded) {
      client.write(line);
    }
  }
}

function buildMinimalPdf(title: string): Buffer {
  const text = `${title} - Generated ${new Date().toISOString().slice(0, 10)}`;
  const stream = `BT /F1 14 Tf 50 750 Td (${text.replace(/[()\\]/g, '')}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const o of objs) {
    offsets.push(pdf.length);
    pdf += `${o}\n`;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

const id = ensureIdentity();

const server = https.createServer({ cert: id.certPem, key: id.keyPem }, (req, res) => {
  const url = new URL(req.url || '/', `https://127.0.0.1:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/v1/ping') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (req.headers.authorization !== `Bearer ${id.secret}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'bad_request', detail: 'wrong key' }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'rev', epoch, rev })}\n\n`);
    res.write(
      `data: ${JSON.stringify({ type: 'refreshing', ids: Array.from(refreshing), all: refreshingAll })}\n\n`,
    );
    const ka = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, 15000);
    req.on('close', () => {
      clearInterval(ka);
      sseClients.delete(res);
    });
    return;
  }

  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = raw ? JSON.parse(raw) : null;

    if (req.method === 'GET' && url.pathname === '/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          name: serverSettings.name,
          version: '0.8.2-demo',
          started_at: startedAt,
          now: new Date().toISOString(),
          lines: accounts.filter((a) => !a.archived).length,
          failing: accounts.filter((a) => !a.archived && a.last_error).map((a) => a.id),
          last_refresh: new Date().toISOString(),
          devices: [
            {
              id: 'portal-web',
              name: 'Klue Web Portal',
              version: 'portal-1.0.0',
              first_seen: startedAt,
              last_seen: new Date().toISOString(),
              connected: sseClients.size > 0,
              key: null,
            },
          ],
          disk_free: 120 * 1024 * 1024 * 1024,
          problems: [],
          time_zone: 'Africa/Cairo',
          storage: { lines: 48_200, settings: 4_100, leftovers: 0, disk_total: 256 * 1024 ** 3 },
          host: { cpu: 4.2, cores: 4, ram_used: 180 * 1024 ** 2, ram_total: 4 * 1024 ** 3 },
          offline: false,
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/sync') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          epoch,
          rev,
          full: true,
          settings: sharedSettings,
          accounts,
          refreshing: Array.from(refreshing),
          refreshing_all: refreshingAll,
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(serverSettings));
      return;
    }

    if (req.method === 'PUT' && url.pathname === '/v1/settings') {
      serverSettings = { ...serverSettings, ...body };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(serverSettings));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/lines/verify') {
      if (String(body?.password ?? '').toLowerCase().includes('wrong')) {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'fetch', detail: { type: 'bad_credentials' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          owner_name: 'Demo Subscriber',
          package_name: body.carrier === 'we' ? 'Super 200' : body.carrier === 'orange' ? 'FREEmax 80' : 'Flex 100',
          package_name_ar: body.carrier === 'we' ? 'سرعة سوبر 200' : null,
          balance_egp: 75.5,
          renewal_egp: 250,
          subscribed_at: daysAgoIso(6),
          renews_at: daysFromNowIso(24),
          fetched_at: new Date().toISOString(),
          info: { plan: 'Prepaid Demo', payment: 'prepaid', status: 'Active' },
          bundles: [
            {
              key: `main-${body.number}`,
              kind: 'data',
              name: body.line === 'landline' ? 'Home internet' : 'Mobile data',
              unit: 'gb',
              total: 200,
              remaining: 168.4,
              starts_at: daysAgoIso(6),
              expires_at: daysFromNowIso(24),
              state: 'active',
            },
          ],
          payments: [],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/lines') {
      const newId = `demo-${crypto.randomUUID().slice(0, 8)}`;
      accounts.push({
        id: newId,
        carrier: body.carrier,
        line: body.line,
        number: body.number,
        nickname: body.nickname ?? null,
        owner_name: body.usage?.owner_name ?? 'Demo Subscriber',
        refresh: null,
        archived: false,
        created_at: new Date().toISOString(),
        main_bundle: null,
        last_error: null,
        last_attempt: new Date().toISOString(),
        alerts: { bundles: {}, renewal: { enabled: true, value: 2, unit: 'days' }, renewal_day: false },
        usage: body.usage,
        history: { bundles: {} },
        stats: { bundles: {} },
      });
      rev++;
      broadcast({ type: 'rev', epoch, rev });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: newId }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/ops') {
      for (const op of body ?? []) {
        if (op.op === 'rename') {
          const a = accounts.find((x) => x.id === op.id);
          if (a) a.nickname = op.nickname?.trim() || null;
        } else if (op.op === 'set_refresh') {
          const a = accounts.find((x) => x.id === op.id);
          if (a) a.refresh = op.every ?? null;
        } else if (op.op === 'set_archived') {
          const a = accounts.find((x) => x.id === op.id);
          if (a) a.archived = Boolean(op.archived);
        } else if (op.op === 'set_main_bundle') {
          const a = accounts.find((x) => x.id === op.id);
          if (a) a.main_bundle = op.bundle ?? null;
        } else if (op.op === 'set_reminder') {
          const a = accounts.find((x) => x.id === op.id);
          if (a) a.alerts.renewal.enabled = Boolean(op.on);
        } else if (op.op === 'remove_account') {
          const idx = accounts.findIndex((x) => x.id === op.id);
          if (idx !== -1) accounts.splice(idx, 1);
        } else if (op.op === 'set_refresh_all') {
          sharedSettings.refresh = op.every;
        } else if (op.op === 'set_vat') {
          sharedSettings.vat_included = Boolean(op.included);
        } else if (op.op === 'set_consolidate') {
          sharedSettings.consolidate = Boolean(op.on);
        }
      }
      rev++;
      broadcast({ type: 'rev', epoch, rev });
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/refresh') {
      const targetIds: string[] = Array.isArray(body?.ids)
        ? body.ids
        : accounts.filter((a) => !a.archived).map((a) => a.id);
      if (!body?.ids) refreshingAll = true;
      for (const tid of targetIds) refreshing.add(tid);
      broadcast({ type: 'refreshing', ids: Array.from(refreshing), all: refreshingAll });

      setTimeout(() => {
        for (const tid of targetIds) {
          const acc = accounts.find((x) => x.id === tid);
          if (acc?.usage) {
            acc.usage.fetched_at = new Date().toISOString();
            acc.last_attempt = acc.usage.fetched_at;
          }
          refreshing.delete(tid);
        }
        refreshingAll = false;
        rev++;
        broadcast({ type: 'refreshing', ids: Array.from(refreshing), all: false });
        broadcast({ type: 'rev', epoch, rev });
      }, 900);

      res.writeHead(202);
      res.end();
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/v1/captcha/')) {
      const cid = url.pathname.slice('/v1/captcha/'.length);
      broadcast({ type: 'captcha_done', id: cid });
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/report') {
      const pdf = buildMinimalPdf('Klue Telecom Portal Report');
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="klue-report.pdf"',
      });
      res.end(pdf);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[klue-demo-server] Listening on https://127.0.0.1:${PORT}`);
  console.log(`[klue-demo-server] Pinned fingerprint: ${id.fingerprint}`);
});
