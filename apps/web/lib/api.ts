'use client';

import { getToken } from './auth';

const BASE =
  (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_API_URL) || 'http://localhost:3002';

export class ApiError extends Error {
  status: number;
  details: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export interface Importer {
  id: string;
  legalName: string;
  ein: string | null;
  bondId: string;
  stellarAddress: string;
  stellarSecret?: string;
  registeredOnChainTx: string | null;
  stellarTxUrl?: string;
  createdAt: string;
  email?: string;
}

export interface OnChainAccount {
  bondId: string;
  collateralBalance: string;
  requiredCollateral: string;
  reserveBalance: string;
  yieldAccrued: string;
  isClawbacked: boolean;
}

export interface ContractEvent {
  id: string;
  kind: string;
  amount: string | null;
  txHash: string;
  txUrl: string | null;
  createdAt: string;
}

export interface ImporterDetail {
  importer: Importer;
  onChainAccount: OnChainAccount;
}

export interface EventsPage {
  data: ContractEvent[];
  nextCursor: string | null;
}

export interface BondDocument {
  id: string;
  kind: string;
  filename: string;
  mimeType?: string | null;
  sizeBytes?: number | null;
  expiresAt?: string | null;
  createdAt: string;
  downloadUrl?: string;
  expiresInSeconds?: number;
}

export interface ImporterMetrics {
  totalImporters: number;
  totalBondValue: string;
  avgBalance: string;
  complianceRate: number;
  topupCount30d: number;
  refreshedAt: string;
}

export interface BondAnnotation {
  id: string;
  eventId: string;
  importerId: string;
  authorId: string;
  authorRole: 'importer' | 'surety_admin';
  note: string;
  createdAt: string;
  updatedAt: string;
}

// ── Developer usage dashboard (#1043) ──────────────────────────────────────
export interface UsageBucket {
  windowStart: string;
  requestCount: number;
}

export interface ApiKeyUsageSummary {
  apiKeyId: string | null;
  rateLimitPerMin: number | null;
  currentMinuteCount: number;
  remaining: number | null;
  approachingLimit: boolean;
  last24hByHour: UsageBucket[];
  last30dByDay: UsageBucket[];
  last24hByCategory: { category: string; requestCount: number }[];
}

export interface DeveloperKey {
  id: string;
  prefix: string;
  label: string | null;
  scopes: string[];
  rate_limit_per_min: number | null;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; auth?: boolean } = {}
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.auth !== false) {
    const t = getToken();
    if (t) headers['Authorization'] = `Bearer ${t}`;
  }
  const res = await fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `HTTP ${res.status}`, data?.details);
  return data as T;
}

// One-shot cache for importer detail prefetches: populated on row hover, consumed
// by the first getImporter() call after navigation so the detail page can render
// without waiting on the network. Cleared on read so later refreshes stay fresh.
const importerPrefetchCache = new Map<string, Promise<ImporterDetail>>();

export const api = {
  signup: (b: {
    email: string;
    password: string;
    role: 'importer' | 'surety_admin';
    referralCode?: string;
    accept_tos: boolean;
  }) =>
    request<{ token: string; user: import('./auth').AuthUser }>('/auth/signup', {
      method: 'POST',
      body: b,
      auth: false,
    }),
  login: (b: { email: string; password: string }) =>
    request<{ token: string; user: import('./auth').AuthUser }>('/auth/login', {
      method: 'POST',
      body: b,
      auth: false,
    }),

  createImporter: (b: {
    legalName: string;
    ein?: string;
    bondId: number;
    initialRequiredCollateral: string;
  }) => request<{ importer: Importer }>('/importers', { method: 'POST', body: b }),
  listImporters: () => request<{ importers: Importer[] }>('/importers'),
  getStats: () => request<{ metrics: ImporterMetrics }>('/importers/stats'),
  // #255: cursor-paginated event log — fetched lazily by the dashboard's
  // infinite-scroll section instead of being inlined into getImporter().
  getImporterEventsCursor: (id: string, cursor?: string | null, limit = 20) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return request<EventsPage>(`/importers/${id}/events?${params.toString()}`);
  },
  getImporterEventsForPrint: (id: string) => api.getImporterEventsCursor(id, null, 10000),
  prefetchImporter: (id: string) => {
    if (importerPrefetchCache.has(id)) return;
    const p = request<ImporterDetail>(`/importers/${id}`);
    importerPrefetchCache.set(id, p);
    p.catch(() => importerPrefetchCache.delete(id));
  },
  getImporter: (id: string) => {
    const cached = importerPrefetchCache.get(id);
    if (cached) {
      importerPrefetchCache.delete(id);
      return cached;
    }
    return request<ImporterDetail>(`/importers/${id}`);
  },
  uploadTariffCsv: (id: string, b: { filename?: string; annualDutyTotal: number }) =>
    request<{
      annualDutyTotal: number;
      bondFaceValue: number;
      requiredCollateralStroops: string;
      txHash: string;
      txUrl: string;
    }>(`/importers/${id}/upload-tariff-csv`, { method: 'POST', body: b }),
  deposit: (id: string, b: { amountStroops: string; bucket: 'collateral' | 'reserve' }) =>
    request<{ txHash: string; txUrl: string }>(`/importers/${id}/deposit`, {
      method: 'POST',
      body: b,
    }),
  autoTopUp: (id: string) =>
    request<{ movedStroops: string; txHash: string; txUrl: string }>(
      `/importers/${id}/auto-top-up`,
      { method: 'POST' }
    ),
  withdraw: (id: string, b: { amountStroops: string }) =>
    request<{ txHash: string; txUrl: string }>(`/importers/${id}/withdraw`, {
      method: 'POST',
      body: b,
    }),
  accrueYield: (id: string, b: { amountStroops: string }) =>
    request<{ txHash: string; txUrl: string }>(`/importers/${id}/accrue-yield`, {
      method: 'POST',
      body: b,
    }),
  clawback: (id: string) =>
    request<{ clawedStroops: string; txHash: string; txUrl: string }>(`/importers/${id}/clawback`, {
      method: 'POST',
    }),

  // ── Bond timeline annotations (#1046) ─────────────────────────────────────
  getEventAnnotations: (eventId: string) =>
    request<{ annotations: BondAnnotation[] }>(`/bond-annotations/event/${eventId}`),
  getImporterAnnotations: (importerId: string) =>
    request<{ annotations: BondAnnotation[] }>(`/bond-annotations/${importerId}`),
  addAnnotation: (b: { event_id: string; importer_id: string; note: string }) =>
    request<{ annotation: BondAnnotation }>('/bond-annotations', { method: 'POST', body: b }),
  updateAnnotation: (id: string, note: string) =>
    request<{ annotation: BondAnnotation }>(`/bond-annotations/${id}`, {
      method: 'PATCH',
      body: { note },
    }),
  deleteAnnotation: (id: string) =>
    request<{ success: boolean }>(`/bond-annotations/${id}`, { method: 'DELETE' }),

  // ── Bond documents (#201) ────────────────────────────────────────────────
  listDocuments: (importerIdOrOpts: string | { page?: number; limit?: number; importerId?: string }, opts?: { page?: number; limit?: number }) => {
    const importerId = typeof importerIdOrOpts === 'string' ? importerIdOrOpts : (importerIdOrOpts.importerId ?? '');
    const o = (typeof importerIdOrOpts === 'string' ? opts : importerIdOrOpts) || {};
    const params = new URLSearchParams();
    if (o.page) params.set('page', String(o.page));
    if (o.limit) params.set('limit', String(o.limit));
    const q = params.toString();
    return request<{ documents: BondDocument[]; page?: number; limit?: number }>(`/importers/${importerId}/documents${q ? `?${q}` : ''}`);
  },
  uploadDocument: async (
    fileOrImporterId: File | string,
    importerIdOrFile: string | File,
    onProgress?: (percent: number) => void
  ): Promise<{ document: BondDocument }> => {
    const file = fileOrImporterId instanceof File ? fileOrImporterId : (importerIdOrFile as File);
    const importerId = typeof fileOrImporterId === 'string' ? fileOrImporterId : (importerIdOrFile as string);
    const b64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result ?? '');
        resolve(dataUrl.split(',')[1] ?? '');
      };
      reader.onerror = () => reject(reader.error ?? new Error('failed to read file'));
      reader.readAsDataURL(file);
    });
    const body = JSON.stringify({
      kind: 'cbp_form_301',
      filename: file.name,
      mimeType: file.type || 'application/pdf',
      fileBase64: b64,
      sizeBytes: file.size,
    });
    const url = `${BASE}/importers/${importerId}/documents`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) onProgress(Math.round((evt.loaded / evt.total) * 100));
      };
      xhr.onerror = () => reject(new ApiError(0, 'Network error'));
      xhr.onload = () => {
        const text = xhr.responseText || '';
        let data: unknown = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve((data ?? { document: null }) as { document: BondDocument });
        } else {
          const d = data as { error?: string; details?: unknown } | null;
          reject(new ApiError(xhr.status, d?.error ?? `HTTP ${xhr.status}`, d?.details));
        }
      };
      xhr.send(body);
    });
  },
  deleteDocument: (importerIdOrDocId: string, docIdMaybe?: string) => {
    const docId = docIdMaybe ?? importerIdOrDocId;
    const importerId = docIdMaybe ? importerIdOrDocId : '';
    return request<{ success: boolean }>(`/importers/${importerId}/documents/${docId}`, { method: 'DELETE' });
  },

  // ── Developer usage dashboard (#1043) ────────────────────────────────────
  developerKeys: () => request<{ keys: DeveloperKey[] }>('/developer/keys'),
  developerUsage: () =>
    request<{ usage: ApiKeyUsageSummary; keyCount: number }>('/developer/usage'),
  developerKeyUsage: (id: string) =>
    request<{ usage: ApiKeyUsageSummary }>(`/developer/keys/${id}/usage`),

  // ── Onboarding drip (#1044) ──────────────────────────────────────────────
  onboardingDrip: () =>
    request<{
      enrolled: boolean;
      enrolledAt?: string;
      completedAt?: string | null;
      unsubscribedAt?: string | null;
      sends: { step_key: string; status: string; sent_at: string; subject: string | null }[];
    }>('/onboarding/drip'),
  onboardingDripUnsubscribe: () =>
    request<{ success: boolean }>('/onboarding/drip/unsubscribe', { method: 'POST' }),

  dashboardPreferences: () =>
    request<{ widgetOrder: DashboardWidgetId[]; hiddenWidgets: DashboardWidgetId[] }>(
      '/importer-experience/dashboard-preferences'
    ),
  saveDashboardPreferences: (preferences: {
    widgetOrder: DashboardWidgetId[];
    hiddenWidgets: DashboardWidgetId[];
  }) =>
    request<{ widgetOrder: DashboardWidgetId[]; hiddenWidgets: DashboardWidgetId[] }>(
      '/importer-experience/dashboard-preferences',
      { method: 'PUT', body: preferences }
    ),
  onboardingChecklist: () =>
    request<{
      steps: { id: string; label: string; href: string; complete: boolean }[];
      complete: boolean;
      dismissed: boolean;
    }>('/importer-experience/onboarding-checklist'),
  dismissOnboardingChecklist: () =>
    request<{ success: boolean }>('/importer-experience/onboarding-checklist/dismiss', {
      method: 'POST',
    }),
  referrals: () =>
    request<{
      code: string;
      referrals: {
        id: string;
        email: string;
        status: 'pending' | 'converted';
        created_at: string;
      }[];
    }>('/importer-experience/referrals'),
  referralReport: () =>
    request<{
      referrals: {
        referral_code: string;
        status: 'pending' | 'converted';
        created_at: string;
        converted_at: string | null;
        referrer_id: string;
        referrer_email: string;
        referred_id: string;
        referred_email: string;
      }[];
    }>('/importer-experience/referrals/report'),

  getProfile: () =>
    request<{ user: { id: string; email: string; role: string; fullName?: string | null; companyName?: string | null } }>(
      '/auth/me'
    ),
  getXlmPrice: () => request<{ usd: number }>('/price/xlm', { auth: false }),
  updateProfile: (b: { fullName?: string; email?: string; companyName?: string }) =>
    request<{ user: AuthUser; profile?: { fullName?: string; companyName?: string } }>(
      '/auth/profile',
      { method: 'PATCH', body: b }
    ),
  getNotificationPreferences: () =>
    request<{
      preferences: Array<{
        eventType: string;
        channel: string;
        enabled: boolean;
        locked: boolean;
      }>;
    }>('/notifications/preferences'),
  updateNotificationPreferences: (
    preferences: Array<{ eventType: string; channel: string; enabled: boolean }>
  ) =>
    request<{
      preferences: Array<{
        eventType: string;
        channel: string;
        enabled: boolean;
        locked: boolean;
      }>;
    }>('/notifications/preferences', { method: 'PUT', body: { preferences } }),
  getNotifications: (cursor?: string | null, limit = 20) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return request<{
      notifications: Array<{
        id: string;
        kind: string;
        message: string;
        readAt: string | null;
        createdAt: string;
      }>;
      nextCursor: string | null;
    }>(`/notifications?${params.toString()}`);
  },
  getUnreadNotificationCount: () =>
    request<{ unreadCount: number }>('/notifications/unread-count'),
  markNotificationRead: (id: string) =>
    request<{ notification: { id: string; readAt: string | null } }>(`/notifications/${id}/read`, {
      method: 'PATCH',
    }),
  markNotificationsRead: () =>
    request<{ updated: number }>('/notifications/read-all', { method: 'POST' }),
  changePassword: (b: { currentPassword: string; newPassword: string }) =>
    request<{ success: boolean }>('/auth/change-password', { method: 'POST', body: b }),
  initiate2FA: () =>
    request<{ secret: string; otpauthUrl: string; qrCodeDataUrl?: string; recoveryCodes?: string[] }>(
      '/auth/mfa/setup',
      { method: 'POST' }
    ),
  verify2FA: (b: { token: string }) =>
    request<{ success: boolean; recoveryCodes?: string[] }>('/auth/mfa/enable', {
      method: 'POST',
      body: { code: b.token },
    }),
  disable2FA: (b: { token: string; password?: string }) =>
    request<{ success: boolean }>('/auth/mfa/disable', {
      method: 'POST',
      body: { code: b.token, password: b.password },
    }),
  get2FAStatus: () => request<{ mfaEnabled: boolean }>('/auth/mfa/status'),
  coSureties: (importerId: string) =>
    request<{
      participants: { id: string; name: string; reference: string; participationBps: number }[];
    }>(`/importer-experience/importers/${importerId}/co-sureties`),
  saveCoSureties: (
    importerId: string,
    participants: { name: string; reference: string; percentage: number }[]
  ) =>
    request<{ participants: { name: string; reference: string; percentage: number }[] }>(
      `/importer-experience/importers/${importerId}/co-sureties`,
      { method: 'PUT', body: { participants } }
    ),
  coSuretyExposure: () =>
    request<{
      participants: { name: string; reference: string; bond_count: number; exposure: string }[];
    }>('/importer-experience/co-surety-exposure'),

  // ── Dual Sign-Off Approvals (#1038) ───────────────────────────────────────
  getDualApprovalConfig: (importerId: string) =>
    request<DualApprovalConfig>(`/importers/${importerId}/dual-approval`),
  updateDualApprovalConfig: (importerId: string, b: Partial<DualApprovalConfig>) =>
    request<DualApprovalConfig>(`/importers/${importerId}/dual-approval`, {
      method: 'PUT',
      body: b,
    }),
  listWithdrawalRequests: (importerId: string) =>
    request<{ requests: WithdrawalRequest[] }>(`/importers/${importerId}/withdrawal-requests`),
  approveWithdrawalRequest: (importerId: string, requestId: string) =>
    request<{ status: string; jobId?: string; statusUrl?: string }>(
      `/importers/${importerId}/withdrawal-requests/${requestId}/approve`,
      { method: 'POST' }
    ),
  rejectWithdrawalRequest: (importerId: string, requestId: string, reason?: string) =>
    request<{ status: string }>(
      `/importers/${importerId}/withdrawal-requests/${requestId}/reject`,
      { method: 'POST', body: { reason } }
    ),
  cancelWithdrawalRequest: (importerId: string, requestId: string) =>
    request<{ status: string }>(
      `/importers/${importerId}/withdrawal-requests/${requestId}/cancel`,
      { method: 'POST' }
    ),

  // ── Bulk HS Code Mappings (#1040) ─────────────────────────────────────────
  uploadSkuMappingsBulk: (
    importerId: string,
    b: {
      mappings?: Array<{ sku: string; htsCode: string; description?: string; dutyRate?: number }>;
      csvText?: string;
    }
  ) =>
    request<{ success: boolean; version: number; count: number }>(
      `/importers/${importerId}/sku-mappings/bulk`,
      { method: 'POST', body: b }
    ),
  listSkuMappings: (
    importerId: string,
    query?: { search?: string; version?: number; page?: number; per_page?: number }
  ) => {
    const params = new URLSearchParams();
    if (query?.search) params.set('search', query.search);
    if (query?.version) params.set('version', String(query.version));
    if (query?.page) params.set('page', String(query.page));
    if (query?.per_page) params.set('per_page', String(query.per_page));
    return request<SkuMappingsPage>(`/importers/${importerId}/sku-mappings?${params.toString()}`);
  },
  createSkuMapping: (
    importerId: string,
    mapping: { sku: string; htsCode: string; description?: string; dutyRate?: number }
  ) =>
    request<{ mapping: SkuMapping }>(`/importers/${importerId}/sku-mappings`, {
      method: 'POST',
      body: mapping,
    }),
  updateSkuMapping: (
    importerId: string,
    mappingId: string,
    mapping: { sku: string; htsCode: string; description?: string; dutyRate?: number }
  ) =>
    request<{ mapping: SkuMapping }>(`/importers/${importerId}/sku-mappings/${mappingId}`, {
      method: 'PUT',
      body: mapping,
    }),
  deleteSkuMapping: (importerId: string, mappingId: string) =>
    request<{ success: boolean }>(`/importers/${importerId}/sku-mappings/${mappingId}`, {
      method: 'DELETE',
    }),

  // ── Compliance Document Expiration Calendar (#1041) ───────────────────────
  getComplianceCalendar: (importerId: string) =>
    request<{ items: ComplianceExpirationItem[] }>(`/importers/${importerId}/compliance-calendar`),

  // ── Admin Audit Log Search & Filter (#1039) ───────────────────────────────
  getAuditLog: (query?: {
    actor_user_id?: string;
    action?: string;
    from?: string;
    to?: string;
    search?: string;
    page?: number;
    per_page?: number;
  }) => {
    const params = new URLSearchParams();
    if (query?.actor_user_id) params.set('actor_user_id', query.actor_user_id);
    if (query?.action) params.set('action', query.action);
    if (query?.from) params.set('from', query.from);
    if (query?.to) params.set('to', query.to);
    if (query?.search) params.set('search', query.search);
    if (query?.page) params.set('page', String(query.page));
    if (query?.per_page) params.set('per_page', String(query.per_page));
    return request<AuditLogPage>(`/admin/audit-log?${params.toString()}`);
  },
  // ── NPS/Feedback Survey (#1035) ───────────────────────────────────────────
  npsPromptStatus: () =>
    request<{ shouldShow: boolean; cadenceDays: number; lastShownAt: string | null }>(
      '/nps/prompt-status'
    ),
  npsDismiss: () => request<{ success: boolean }>('/nps/dismiss', { method: 'POST' }),
  npsRespond: (score: number, comment?: string) =>
    request<{ success: boolean }>('/nps/respond', { method: 'POST', body: { score, comment } }),
  npsAdminTrend: () => request<{ trend: NpsTrendPoint[] }>('/nps/admin/trend'),

  // ── Branded Report Export Templates (#1032) ───────────────────────────────
  getReportTemplate: () =>
    request<{ template: ReportTemplate; isDefault: boolean }>('/report-templates'),
  saveReportTemplate: (b: Partial<ReportTemplate>) =>
    request<{ template: ReportTemplate }>('/report-templates', { method: 'PUT', body: b }),

  // ── White-label Branding (#998) ───────────────────────────────────────────
  getBranding: () => request<{ branding: Branding; isDefault: boolean }>('/branding'),
  getPublicBranding: (slug: string) =>
    request<{ branding: Branding; isDefault: boolean }>(
      `/branding/public/${encodeURIComponent(slug)}`,
      { auth: false }
    ),
  saveBranding: (b: {
    slug: string;
    brandName: string | null;
    logoDataUrl: string | null;
    primaryColor: string | null;
  }) => request<{ branding: Branding }>('/branding', { method: 'PUT', body: b }),
  resetBranding: () =>
    request<{ branding: Branding; isDefault: boolean }>('/branding', { method: 'DELETE' }),

  getAuditLogCsvUrl: (query?: {
    actor_user_id?: string;
    action?: string;
    from?: string;
    to?: string;
    search?: string;
  }) => {
    const params = new URLSearchParams({ format: 'csv' });
    if (query?.actor_user_id) params.set('actor_user_id', query.actor_user_id);
    if (query?.action) params.set('action', query.action);
    if (query?.from) params.set('from', query.from);
    if (query?.to) params.set('to', query.to);
    if (query?.search) params.set('search', query.search);
    return `${BASE}/admin/audit-log?${params.toString()}`;
  },

  // ── Bulk KYC drag-and-drop upload (#1006) ────────────────────────────────
  listKycDocuments: (importerId: string) =>
    request<{ documents: KycDocument[] }>(`/importers/${importerId}/kyc`),
  uploadKycDocuments: (
    importerId: string,
    documents: {
      documentType: KycDocumentType;
      fileBase64: string;
      mimeType: string;
      fileName?: string;
    }[]
  ) =>
    request<KycBatchUploadResult>(`/importers/${importerId}/kyc/batch`, {
      method: 'POST',
      body: { documents },
    }),

  // ── Importer credit-line pre-approvals (#1007) ───────────────────────────
  getCollateralHealth: (importerId: string) =>
    request<{ health: CollateralHealth; strict: CollateralHealth }>(
      `/importers/${importerId}/collateral-health`
    ),
  listCreditLines: (importerId?: string) => {
    const params = new URLSearchParams();
    if (importerId) params.set('importer_id', importerId);
    const qs = params.toString();
    return request<{ creditLines: CreditLine[] }>(`/admin/credit-lines${qs ? `?${qs}` : ''}`);
  },
  grantCreditLine: (b: {
    importerId: string;
    amount: string;
    expiresAt?: string;
    durationHours?: number;
    reason?: string;
  }) => request<{ creditLine: CreditLine }>('/admin/credit-lines', { method: 'POST', body: b }),
  revokeCreditLine: (id: string, reason?: string) =>
    request<{ creditLine: CreditLine }>(`/admin/credit-lines/${id}/revoke`, {
      method: 'POST',
      body: { reason },
    }),

  // ── Dispute resolution recommendations (#1008) ───────────────────────────
  listOpenDisputes: () => request<{ disputes: CollateralDispute[] }>('/admin/disputes'),
  getDisputeRecommendation: (importerId: string) =>
    request<{ recommendation: DisputeRecommendation }>(
      `/admin/disputes/${importerId}/recommendation`
    ),
  resolveDispute: (disputeId: string, accept: boolean, note?: string) =>
    request<{ dispute: CollateralDispute; txUrl: string }>(
      `/admin/disputes/${disputeId}/resolve`,
      { method: 'POST', body: { accept, note } }
    ),
};

export type DashboardWidgetId = 'health' | 'balance' | 'yield' | 'activity';

export interface DualApprovalConfig {
  enabled: boolean;
  thresholdStroops: string;
  secondApproverId: string | null;
  secondApproverEmail: string | null;
}

export interface WithdrawalRequest {
  id: string;
  importer_id: string;
  requested_by: string;
  requested_by_email: string | null;
  amount_stroops: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  second_approver_id: string | null;
  second_approver_email: string | null;
  approved_by: string | null;
  approved_by_email: string | null;
  rejected_by: string | null;
  rejected_by_email: string | null;
  rejection_reason: string | null;
  job_id: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface SkuMapping {
  id: string;
  importer_id: string;
  version: number;
  sku: string;
  hts_code: string;
  description: string | null;
  duty_rate: number | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SkuMappingsPage {
  mappings: SkuMapping[];
  pagination: {
    total: number;
    page: number;
    per_page: number;
    total_pages: number;
  };
}

export interface ComplianceExpirationItem {
  id: string;
  entityType: 'kyc' | 'surety_license';
  title: string;
  documentType: string;
  expirationDate: string;
  daysUntilExpiration: number;
  urgency: 'critical' | 'warning' | 'upcoming' | 'normal';
  deepLink: string;
  metadata?: Record<string, unknown>;
}

export interface NpsTrendPoint {
  weekStart: string;
  promoters: number;
  passives: number;
  detractors: number;
  total: number;
  nps: number;
}

export interface ReportTemplate {
  logoUrl: string | null;
  headerText: string | null;
  footerText: string | null;
}

export interface Branding {
  slug: string | null;
  brandName: string;
  logoDataUrl: string | null;
  primaryColor: string | null;
}

export interface AuditLogEntry {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  action: string;
  target_id: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditLogPage {
  data: AuditLogEntry[];
  pagination: {
    total: number;
    page: number;
    per_page: number;
    total_pages: number;
  };
}

// ── Bulk KYC drag-and-drop upload (#1006) ──────────────────────────────────
export type KycDocumentType =
  | 'articles_of_incorporation'
  | 'ein_confirmation'
  | 'beneficial_ownership_fincen_102';

export type KycVirusScanStatus = 'pending' | 'clean' | 'infected';

export interface KycDocument {
  id: string;
  document_type: KycDocumentType;
  document_name?: string | null;
  upload_timestamp: string;
  review_status: 'pending' | 'approved' | 'rejected';
  reviewed_at?: string | null;
  reviewer_note?: string | null;
  scheduled_deletion_date: string;
  virus_scan_status?: KycVirusScanStatus;
  deleted_at?: string | null;
}

export interface KycUploadFileResult {
  index: number;
  fileName: string | null;
  documentType: KycDocumentType;
  status: 'success' | 'failed' | 'virus-scan-pending';
  virusScanStatus: KycVirusScanStatus | null;
  document?: KycDocument;
  error?: string;
}

export interface KycBatchUploadResult {
  results: KycUploadFileResult[];
  succeeded: number;
  failed: number;
  pending: number;
}

// ── Importer credit-line pre-approvals (#1007) ─────────────────────────────
export interface CreditLine {
  id: string;
  importer_id: string;
  importer_legal_name?: string;
  granted_by: string | null;
  amount: string;
  reason: string | null;
  status: 'active' | 'expired' | 'revoked';
  granted_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
  notified_expiring: boolean;
  created_at: string;
}

export interface CollateralHealth {
  balance: string;
  requiredCollateral: string;
  shortfall: string;
  creditLineTotal: string;
  creditLineRemaining: string;
  status: 'healthy' | 'covered_by_credit_line' | 'shortfall';
  creditLines: CreditLine[];
}

// ── Dispute resolution recommendations (#1008) ─────────────────────────────
export interface CollateralDispute {
  id: string;
  importer_id: string;
  importer_legal_name?: string;
  stellar_address?: string;
  old_required: string;
  new_required: string;
  raise_tx_hash: string | null;
  status: 'open' | 'resolved_accepted' | 'resolved_rejected';
  raised_at: string;
  resolved_at: string | null;
  resolve_tx_hash: string | null;
}

export interface DisputeRecommendationFactor {
  key: string;
  label: string;
  detail: string;
  direction: 'accept' | 'reject' | 'neutral';
  weight: number;
}

export interface DisputeRecommendation {
  importerId: string;
  suggestion: 'accept' | 'reject';
  confidence: 'low' | 'medium' | 'high';
  score: number;
  advisoryOnly: true;
  factors: DisputeRecommendationFactor[];
  rationale: string;
  inputs: {
    collateralBalance: string;
    requiredCollateral: string;
    preDisputeRequired: string;
    coverageRatio: number | null;
    latestOracleChangePct: number | null;
    historyEntries: number;
    depositsLast90d: number;
    depositAmountLast90d: string;
    resolvedDisputes: { accepted: number; rejected: number };
    chainDataAvailable: boolean;
  };
  generatedAt: string;
}

export function stroopsToXlm(stroops: string | bigint | number): string {
  const n = typeof stroops === 'string' ? BigInt(stroops) : BigInt(stroops);
  const whole = n / 10000000n;
  const frac = n % 10000000n;
  return `${whole}.${frac.toString().padStart(7, '0').slice(0, 4)}`;
}

/**
 * Formats a raw duty-estimate input value as grouped USD for display only —
 * e.g. '5000000' renders as '$5,000,000'. Returns null when the value is empty
 * or not a finite number so callers can skip the preview rather than showing
 * '$NaN' while the field is being typed into. The underlying input keeps its
 * plain numeric string; nothing here touches submitted payloads.
 */
export function formatUsd(value: string | number): string | null {
  const n = typeof value === 'number' ? value : Number(value.trim());
  if (typeof value === 'string' && value.trim() === '') return null;
  if (!Number.isFinite(n)) return null;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    // Whole dollar amounts (the common case for a duty estimate) render as
    // '$5,000,000' rather than '$5,000,000.00'; cents still show when entered.
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
}
