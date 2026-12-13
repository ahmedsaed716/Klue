import type {
  AddLinePayload,
  AuthConfigResponse,
  AuthUser,
  Carrier,
  ChannelsConfigResponse,
  DiscoveredLine,
  EmailConfig,
  GatewayFailoverOverride,
  GatewayFailoverRuleStatus,
  GlobalAlertDefaults,
  GroupPinnedBundle,
  LineGroup,
  LogEntry,
  Permission,
  PortalUserRecord,
  RefreshEvery,
  ReportPeriod,
  SaveSpeedTestPayload,
  SophosMonitorResponse,
  SpeedTestResult,
  TelegramConfig,
  TelegramLinkResponse,
  TelecomLinesResponse,
  TelecomSettingsResponse,
  TelecomStatusResponse,
  UpdateLinePayload,
  WebhookConfig,
} from '../../shared/types';

const TOKEN_STORAGE_KEY = 'klue_portal_token';
// Also check HR Portal common storage keys when running in shared-origin SSO mode
const FALLBACK_SSO_KEYS = ['token', 'auth_token', 'hr_portal_token'];

export function getStoredToken(): string | null {
  try {
    const direct = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    if (direct) return direct;
    for (const k of FALLBACK_SSO_KEYS) {
      const val = window.localStorage.getItem(k);
      if (val) return val;
    }
  } catch {
    // ignore storage failures
  }
  return null;
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly detail?: unknown;

  constructor(message: string, status: number, code?: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body && typeof init.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });
  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const msg =
      typeof data === 'object' && data && 'error' in data && typeof data.error === 'string'
        ? data.error
        : typeof data === 'string' && data.trim()
          ? data
          : `Request failed with HTTP ${res.status}`;
    const code =
      typeof data === 'object' && data && 'code' in data && typeof data.code === 'string'
        ? data.code
        : undefined;
    const detail =
      typeof data === 'object' && data && 'detail' in data ? data.detail : undefined;
    throw new ApiError(msg, res.status, code, detail);
  }

  return data as T;
}

export const api = {
  // Sophos Central Monitoring & WAN Quota Failover
  getSophosMonitor: () => request<SophosMonitorResponse>('/api/sophos/monitor'),
  saveSophosCredentials: (payload: { clientId?: string; clientSecret?: string; clear?: boolean }) =>
    request<{ ok: boolean; configured: boolean }>('/api/sophos/credentials', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  listSophosFailoverRules: () =>
    request<{ rules: GatewayFailoverRuleStatus[]; bindHost: string }>('/api/sophos/failover'),
  createSophosFailoverRule: (payload: {
    name: string;
    slug?: string;
    lineId: string;
    enabled?: boolean;
    thresholdGb?: number;
    maxStaleMinutes?: number;
    tcpPort?: number | null;
    override?: GatewayFailoverOverride;
    probeToken?: string | null;
  }) =>
    request<{ rule: GatewayFailoverRuleStatus }>('/api/sophos/failover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSophosFailoverRule: (
    id: string,
    patch: Partial<{
      name: string;
      slug: string;
      lineId: string;
      enabled: boolean;
      thresholdGb: number;
      maxStaleMinutes: number;
      tcpPort: number | null;
      override: GatewayFailoverOverride;
      probeToken: string | null;
    }>,
  ) =>
    request<{ rule: GatewayFailoverRuleStatus }>(
      `/api/sophos/failover/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),
  deleteSophosFailoverRule: (id: string) =>
    request<void>(`/api/sophos/failover/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // Auth
  getAuthConfig: () => request<AuthConfigResponse>('/api/auth/config'),
  login: (email: string, password: string) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  getMe: () => request<{ user: AuthUser }>('/api/auth/me'),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  // Standalone user management
  listUsers: () => request<{ users: PortalUserRecord[] }>('/api/auth/users'),
  createUser: (payload: {
    email: string;
    name: string;
    password: string;
    role: 'admin' | 'viewer';
    permissions?: Permission[];
  }) =>
    request<{ user: PortalUserRecord }>('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteUser: (id: string) =>
    request<void>(`/api/auth/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Telecom
  getStatus: () => request<TelecomStatusResponse>('/api/telecom/status'),
  getLines: () => request<TelecomLinesResponse>('/api/telecom/lines'),
  addLine: (payload: AddLinePayload) =>
    request<{ id: string }>('/api/telecom/lines', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateLine: (id: string, payload: UpdateLinePayload) =>
    request<{ ok: boolean }>(`/api/telecom/lines/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteLine: (id: string) =>
    request<void>(`/api/telecom/lines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  refreshLine: (id: string) =>
    request<{ accepted: boolean }>(`/api/telecom/lines/${encodeURIComponent(id)}/refresh`, {
      method: 'POST',
    }),
  refreshAll: () =>
    request<{ accepted: boolean }>('/api/telecom/refresh-all', { method: 'POST' }),
  submitCaptcha: (id: string, code: string | null) =>
    request<void>(`/api/telecom/captcha/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  discoverLines: (payload: {
    carrier: 'we' | 'vodafone' | 'orange';
    lineType: 'mobile' | 'landline' | 'voice';
    number: string;
    password: string;
  }) =>
    request<{ discovered: DiscoveredLine[] }>('/api/telecom/lines/discover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Notification Channels (Telegram, Email SMTP, Webhooks)
  getChannels: () => request<ChannelsConfigResponse>('/api/telecom/channels'),
  saveChannels: (payload: {
    telegram?: Partial<TelegramConfig>;
    email?: Partial<EmailConfig>;
    webhooks?: WebhookConfig[];
  }) =>
    request<ChannelsConfigResponse>('/api/telecom/channels', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  saveChannelSecret: (name: string, value: string | null) =>
    request<ChannelsConfigResponse>('/api/telecom/channels/secret', {
      method: 'PUT',
      body: JSON.stringify({ name, value }),
    }),
  createTelegramLink: () =>
    request<TelegramLinkResponse>('/api/telecom/channels/telegram/link', {
      method: 'POST',
    }),
  testChannel: (
    payload:
      | { kind: 'telegram'; chatId: number }
      | { kind: 'email'; destinationId: string }
      | { kind: 'webhook'; webhookId: string },
  ) =>
    request<{ ok: boolean }>('/api/telecom/channels/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Custom Home Groups / Tabs
  listGroups: () => request<{ groups: LineGroup[] }>('/api/telecom/groups'),
  createGroup: (name: string, lineIds: string[], extraBundles?: GroupPinnedBundle[]) =>
    request<{ group: LineGroup }>('/api/telecom/groups', {
      method: 'POST',
      body: JSON.stringify({ name, lineIds, extraBundles }),
    }),
  updateGroup: (
    id: string,
    patch: { name?: string; lineIds?: string[]; extraBundles?: GroupPinnedBundle[] },
  ) =>
    request<{ group: LineGroup }>(`/api/telecom/groups/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteGroup: (id: string) =>
    request<void>(`/api/telecom/groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Global Default Alerts ("Alerts for all numbers")
  getGlobalAlerts: () => request<{ defaults: GlobalAlertDefaults }>('/api/telecom/alerts/defaults'),
  saveGlobalAlerts: (patch: Partial<GlobalAlertDefaults>) =>
    request<{ defaults: GlobalAlertDefaults }>('/api/telecom/alerts/defaults', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  applyGlobalAlertsToAll: (patch?: Partial<GlobalAlertDefaults>) =>
    request<{ ok: boolean; updated: number; defaults: GlobalAlertDefaults }>(
      '/api/telecom/alerts/apply-all',
      {
        method: 'POST',
        body: JSON.stringify(patch ?? {}),
      },
    ),

  // Live Debug Console Logs
  getLogs: (limit = 300) => request<{ logs: LogEntry[] }>(`/api/telecom/logs?limit=${limit}`),
  clearLogs: () => request<void>('/api/telecom/logs', { method: 'DELETE' }),

  // Internet Speed Test (Browser-Side, saved to SQLite)
  listSpeedTests: (limit = 50, lineId?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (lineId) params.set('lineId', lineId);
    return request<{ tests: SpeedTestResult[] }>(`/api/telecom/speedtest/history?${params.toString()}`);
  },
  saveSpeedTestResult: (payload: SaveSpeedTestPayload) =>
    request<{ test: SpeedTestResult }>('/api/telecom/speedtest/results', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteSpeedTest: (id: string) =>
    request<void>(`/api/telecom/speedtest/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Backup Export / Import (supports passphrase-sealed .klue files!)
  exportBackup: async (opts?: { ids?: string[]; passphrase?: string } | string[]) => {
    const token = getStoredToken();
    const ids = Array.isArray(opts) ? opts : opts?.ids;
    const passphrase = Array.isArray(opts) ? undefined : opts?.passphrase;
    const res = await fetch('/api/telecom/export', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        ids: ids && ids.length > 0 ? ids : undefined,
        passphrase: passphrase || undefined,
      }),
    });
    if (!res.ok) {
      let msg = `Export failed (HTTP ${res.status})`;
      try {
        const err = await res.json();
        if (err?.error) msg = err.error;
      } catch {
        // ignore
      }
      throw new ApiError(msg, res.status);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `klue-export-${new Date().toISOString().slice(0, 10)}.klue`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
  importBackup: (payload: unknown, passphrase?: string) =>
    request<{
      ok: boolean;
      importedLines: number;
      mergedLines: number;
      importedGroups: number;
      restoredPasswords?: number;
    }>('/api/telecom/import', {
      method: 'POST',
      body: JSON.stringify(passphrase !== undefined ? { payload, passphrase } : payload),
    }),

  // Settings
  getSettings: () => request<TelecomSettingsResponse>('/api/telecom/settings'),
  saveConnection: (payload: { klueUrl?: string; klueKey?: string; skipTest?: boolean }) =>
    request<{ ok: boolean; host: string; health: TelecomStatusResponse | null }>(
      '/api/telecom/settings/connection',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),
  savePreferences: (payload: {
    refresh?: RefreshEvery;
    vatIncluded?: boolean;
    consolidate?: boolean;
    carrierOrder?: Carrier[];
    server?: {
      name?: string;
      lang?: 'en' | 'ar';
      clock?: '24h' | '12h';
      report?: { period?: ReportPeriod; daily_at?: string };
    };
  }) =>
    request<{ ok: boolean }>('/api/telecom/settings/preferences', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Report PDF download via authenticated fetch + Blob
  downloadReport: async (opts?: { lang?: 'en' | 'ar'; period?: ReportPeriod }) => {
    const token = getStoredToken();
    const params = new URLSearchParams();
    if (opts?.lang) params.set('lang', opts.lang);
    if (opts?.period) params.set('period', opts.period);
    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`/api/telecom/report${query}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      let msg = `Failed to download report (HTTP ${res.status})`;
      try {
        const err = await res.json();
        if (err?.error) msg = err.error;
      } catch {
        // ignore
      }
      throw new ApiError(msg, res.status);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `klue-report-${new Date().toISOString().slice(0, 10)}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },

  // Live SSE EventSource stream
  openEvents: (onMessage: (event: Record<string, unknown>) => void, onError?: () => void) => {
    const token = getStoredToken();
    const url = token
      ? `/api/telecom/events?token=${encodeURIComponent(token)}`
      : '/api/telecom/events';
    const es = new EventSource(url);
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as Record<string, unknown>;
        onMessage(parsed);
      } catch {
        // ignore malformed frames
      }
    };
    es.onerror = () => {
      onError?.();
    };
    return () => es.close();
  },
};
