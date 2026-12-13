export type Carrier = 'we' | 'vodafone' | 'orange' | 'etisalat';
export type LineType = 'mobile' | 'landline' | 'voice';
export type Unit = 'gb' | 'mb' | 'minutes' | 'sms' | 'flex' | 'units' | 'egp';
export type BundleKind = 'data' | 'addon' | 'minutes' | 'social' | 'flex' | 'sms' | 'other';
export type BundleState = 'active' | 'borrowed' | 'frozen' | 'inactive';
export type RefreshEvery = '15m' | '1h' | '3h' | '6h';
export type ReportPeriod = 'cycle' | 'week' | 'month';
export type ThresholdMode = 'amount' | 'percent';
export type LeadUnit = 'days' | 'hours';
export type BrandTheme = 'odoo' | 'paradigm';
export type ColorMode = 'light' | 'dark';

export type Permission = 'telecom_view' | 'telecom_manage';
export type UserRole = 'super_admin' | 'admin' | 'viewer';
export type AuthMode = 'standalone' | 'sso' | 'hybrid';
export type EngineMode = 'native' | 'klue-server';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions: Permission[];
  authSource: 'standalone' | 'sso';
}

export interface AuthConfigResponse {
  mode: AuthMode;
  standaloneEnabled: boolean;
  ssoEnabled: boolean;
  defaultBrand: BrandTheme;
}

export interface PortalUserRecord {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'viewer';
  permissions: Permission[];
  active: boolean;
  createdAt: string;
}

export interface NormalizedPart {
  key: string;
  kind: BundleKind;
  name: string;
  nameAr: string | null;
  total: number;
  remaining: number;
  expiresAt: string | null;
}

export interface NormalizedBundle {
  key: string;
  kind: BundleKind;
  name: string;
  nameAr: string | null;
  unit: Unit;
  total: number;
  remaining: number;
  used: number;
  remainingPct: number;
  startsAt: string | null;
  expiresAt: string | null;
  state: BundleState;
  settleBy: string | null;
  parts: NormalizedPart[];
  isLowQuota: boolean;
  alertThreshold: number | null;
}

export interface NormalizedPayment {
  at: string;
  amountEgp: number;
  method: string | null;
  reference: string | null;
  balanceAfter: number | null;
}

export interface NormalizedConsumption {
  calls: number | null;
  callsOnnet: number | null;
  callsEgp: number | null;
  sms: number | null;
}

export interface NormalizedSpeed {
  downKbps: number;
  upKbps: number | null;
  throttledKbps: number | null;
}

export interface NormalizedFetchError {
  type: string;
  detail?: unknown;
  message: string;
}

export interface DailyUsagePoint {
  date: string; // YYYY-MM-DD
  used: number;
}

export interface HourlyUsagePoint {
  date: string; // YYYY-MM-DD
  hour: number; // 0..23
  label: string; // e.g. "14:00"
  used: number;
}

export interface MonthlyUsagePoint {
  month: string; // YYYY-MM
  used: number;
}

export interface CycleUsagePoint {
  label: string;
  startDate: string;
  endDate: string;
  used: number;
}

export interface HistorySamplePoint {
  at: string;
  remaining: number;
  total: number;
}

export interface BundleUsageHistory {
  bundleKey: string;
  bundleName: string;
  bundleNameAr: string | null;
  unit: Unit;
  daily: DailyUsagePoint[];
  hourly: HourlyUsagePoint[];
  cycles: CycleUsagePoint[];
  monthly: MonthlyUsagePoint[];
  samples: HistorySamplePoint[];
  avgPerDay: number | null;
  estimatedRunsOutAt: string | null;
}

export interface BundleAlertThreshold {
  value: number;
  mode: ThresholdMode;
}

export interface BundleAlertPref {
  enabled: boolean;
  value: number;
  mode: ThresholdMode;
  more?: BundleAlertThreshold[];
}

export interface LineAlertPrefs {
  bundles: Record<string, BundleAlertPref>;
  renewal: {
    enabled: boolean;
    value: number;
    unit: LeadUnit;
  };
  renewal_day: boolean;
}

export interface GlobalAlertDefaults {
  mainQuotaEnabled: boolean;
  mainQuotaValue: number;
  mainQuotaMore: number[];
  otherBundlesEnabled: boolean;
  renewalEnabled: boolean;
  renewalValue: number;
  renewalUnit: LeadUnit;
  renewalDay: boolean;
}

export interface NormalizedLine {
  id: string;
  carrier: Carrier;
  lineType: LineType;
  number: string;
  prettyNumber: string;
  displayName: string;
  nickname: string | null;
  ownerName: string | null;
  archived: boolean;
  refreshInterval: RefreshEvery | null;
  effectiveRefreshInterval: RefreshEvery;
  packageName: string | null;
  packageNameAr: string | null;
  plan: string | null;
  planAr: string | null;
  speed: NormalizedSpeed | null;
  paymentKind: 'prepaid' | 'postpaid' | null;
  status: string | null;
  since: string | null;
  validUntil: string | null;
  balanceEgp: number | null;
  owedEgp: number | null;
  renewalEgp: number | null;
  rechargeNeededEgp: number | null;
  rechargeNeededWithVatEgp: number | null;
  subscribedAt: string | null;
  renewsAt: string | null;
  fetchedAt: string | null;
  lastAttempt: string | null;
  blockedUntil: string | null;
  lastError: NormalizedFetchError | null;
  mainBundleKey: string | null;
  mainQuota: NormalizedBundle | null;
  bundles: NormalizedBundle[];
  rawBundles: NormalizedBundle[];
  payments: NormalizedPayment[];
  consumption: NormalizedConsumption | null;
  alerts: LineAlertPrefs;
  isLowQuota: boolean;
  isRenewalSoon: boolean;
  refreshing: boolean;
  usageHistory: Record<string, BundleUsageHistory>;
}

export interface SharedTelecomSettings {
  refresh: RefreshEvery;
  carrierOrder: Carrier[];
  vatIncluded: boolean;
  consolidate: boolean;
}

export interface TelecomLinesResponse {
  connected: boolean;
  configured: boolean;
  error?: string;
  epoch: string | null;
  rev: number;
  refreshing: string[];
  refreshingAll: boolean;
  settings: SharedTelecomSettings;
  lines: NormalizedLine[];
}

export interface ServerDeviceInfo {
  id: string;
  name: string;
  version: string | null;
  firstSeen: string;
  lastSeen: string;
  connected: boolean;
  key: string | null;
}

export interface ServerProblem {
  kind: 'lines_failing' | 'disk_low' | 'channel';
  count?: number;
  free?: number;
  channel?: string;
  error?: string;
}

export interface TelecomStatusResponse {
  engineMode?: EngineMode;
  connected: boolean;
  configured: boolean;
  klueHost: string | null;
  envManaged: boolean;
  error: string | null;
  serverName: string | null;
  version: string | null;
  startedAt: string | null;
  now: string | null;
  linesCount: number;
  failingCount: number;
  failingIds: string[];
  lastRefresh: string | null;
  offline: boolean;
  timeZone: string | null;
  diskFree: number | null;
  problems: ServerProblem[];
  devices: ServerDeviceInfo[];
  host: {
    cpu: number | null;
    cores: number;
    ramUsed: number;
    ramTotal: number;
  } | null;
  storage: {
    lines: number;
    settings: number;
    leftovers: number;
    diskTotal: number | null;
  } | null;
}

export interface TelecomSettingsResponse {
  engineMode: EngineMode;
  connection: {
    configured: boolean;
    klueUrl: string;
    hasKey: boolean;
    fingerprintPreview: string | null;
    envManagedUrl: boolean;
    envManagedKey: boolean;
    encryptionEnabled: boolean;
  };
  shared: SharedTelecomSettings;
  server: {
    name: string;
    lang: 'en' | 'ar';
    clock: '24h' | '12h';
    report: {
      period: ReportPeriod;
      daily_at: string;
    };
  } | null;
  authMode: AuthMode;
}

export interface CaptchaChallenge {
  id: string;
  image: string; // base64 image payload from klue-server
  receivedAt: string;
}

export interface AddLinePayload {
  carrier: Exclude<Carrier, 'etisalat'>;
  lineType: LineType;
  number: string;
  password: string;
  nickname?: string;
  verifyOnly?: boolean;
}

export interface UpdateLinePayload {
  nickname?: string;
  refresh?: RefreshEvery | null;
  archived?: boolean;
  mainBundle?: string | null;
  reminderOn?: boolean;
  alerts?: LineAlertPrefs;
  password?: string;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  at: string;
  level: LogLevel;
  target: string;
  message: string;
}

// ── Notification Channels (Telegram, Email SMTP, Webhooks) ───────────────────

export interface AlertKinds {
  quota: boolean;
  renewal: boolean;
}

export interface TelegramChatConfig {
  id: number;
  name: string;
  lines: string[] | null; // null = all lines
  alerts: AlertKinds;
  dailyReport: boolean;
}

export interface TelegramConfig {
  bot: string | null;
  chats: TelegramChatConfig[];
}

export interface TelegramLinkResponse {
  url: string;
  expires: string;
}

export type SmtpSecurity = 'tls' | 'starttls' | 'none';

export interface EmailDestinationConfig {
  id: string;
  name: string;
  to: string[];
  lines: string[] | null;
  alerts: AlertKinds;
  dailyReport: boolean;
}

export interface EmailConfig {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  from: string;
  destinations: EmailDestinationConfig[];
}

export type WebhookKind = 'discord' | 'slack' | 'google_chat' | 'teams' | 'ntfy' | 'json';

export interface WebhookConfig {
  id: string;
  name: string;
  kind: WebhookKind;
  lines: string[] | null;
  alerts: AlertKinds;
  dailyReport: boolean;
}

export interface ChannelsConfigResponse {
  telegram: TelegramConfig;
  email: EmailConfig;
  webhooks: WebhookConfig[];
  secretsSet: string[];
  errors: Record<string, string>;
  captchaModelLoaded: boolean;
}

// ── Custom Home Groups / Tabs ────────────────────────────────────────────────

export interface GroupPinnedBundle {
  lineId: string;
  bundleKey: string;
}

export interface LineGroup {
  id: string;
  name: string;
  lineIds: string[];
  extraBundles?: GroupPinnedBundle[];
}

// ── Linked-Line Auto-Discovery ───────────────────────────────────────────────

export interface DiscoveredLine {
  carrier: Exclude<Carrier, 'etisalat'>;
  lineType: LineType;
  number: string;
  packageName: string | null;
  balanceEgp: number | null;
  mainSummary: string | null;
  alreadyAdded: boolean;
}

// ── Internet Speed Test (Browser-Side, VPS-Safe) ─────────────────────────────

export type SpeedTestPhase = 'idle' | 'ping' | 'download' | 'upload' | 'done' | 'error';

export type SpeedTestTarget = 'cloudflare' | 'server';

export interface SaveSpeedTestPayload {
  lineId?: string | null;
  lineLabel?: string | null;
  downloadMbps: number;
  uploadMbps: number;
  pingMs: number;
  jitterMs: number;
  bytesUsed: number;
  serverLocation?: string | null;
  publicIp?: string | null;
}

export interface SpeedTestResult {
  id: string;
  lineId: string | null;
  lineLabel: string | null;
  downloadMbps: number;
  uploadMbps: number;
  pingMs: number;
  jitterMs: number;
  bytesUsed: number;
  serverLocation: string | null;
  publicIp: string | null;
  createdAt: string;
}

export interface SpeedTestProgressEvent {
  type: 'progress' | 'done' | 'error';
  phase: SpeedTestPhase;
  progress: number; // 0..100
  pingMs?: number;
  jitterMs?: number;
  downloadMbps?: number;
  uploadMbps?: number;
  currentMbps?: number;
  bytesUsed?: number;
  serverLocation?: string | null;
  publicIp?: string | null;
  result?: SpeedTestResult;
  error?: string;
}

// ── Sophos Central Monitoring & WAN Quota Failover ───────────────────────────

export type GatewayFailoverOverride = 'auto' | 'force_healthy' | 'force_low';
export type GatewayQuotaState = 'healthy' | 'low' | 'unknown';

export interface GatewayFailoverRule {
  id: string;
  name: string;
  slug: string;
  lineId: string;
  enabled: boolean;
  thresholdGb: number;
  maxStaleMinutes: number;
  tcpPort: number | null;
  override: GatewayFailoverOverride;
  probeToken: string | null;
}

export interface GatewayFailoverRuleStatus extends GatewayFailoverRule {
  state: GatewayQuotaState;
  remainingGb: number | null;
  reason: string;
  httpStatus: 200 | 503;
  httpProbePath: string;
  tcpListening: boolean;
  tcpBoundPort: number | null;
  tcpError: string | null;
  lineDisplayName: string | null;
  lineNumber: string | null;
  lineCarrier: Carrier | null;
  lineFetchedAt: string | null;
}

export interface SophosMonitorResponse {
  configured: boolean;
  envManaged?: boolean;
  hasStoredCredentials?: boolean;
  encryptionEnabled?: boolean;
  checkedAt?: string;
  firewalls?: Array<{
    name?: string;
    model?: string;
    firmwareVersion?: string;
    connected: boolean | null;
  }>;
  alerts?: Array<{
    id?: string;
    severity?: string;
    description?: string;
    raisedAt?: string;
    type?: string;
  }>;
}
