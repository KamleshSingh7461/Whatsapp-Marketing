const API_BASE = '/api';

export function getToken(): string | null {
  return localStorage.getItem('accessToken');
}

export function setToken(token: string) {
  localStorage.setItem('accessToken', token);
}

export function clearToken() {
  localStorage.removeItem('accessToken');
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });

  // Signed in, but the server no longer accepts this login (access removed, or the session ran out): sign this
  // browser out so the login screen shows, instead of a page that silently stops working.
  if (response.status === 401 && token && typeof window !== 'undefined') {
    clearToken();
    window.dispatchEvent(new CustomEvent('fgsn:session-ended'));
  }

  if (!response.ok) {
    let message = `API error ${response.status}`;
    try {
      const text = await response.text();
      try {
        const errorJson = JSON.parse(text);
        message = Array.isArray(errorJson?.message)
          ? errorJson.message.join(', ')
          : (errorJson?.message || message);
      } catch {
        if (text) message = text;
      }
    } catch {
      // fallback to default message
    }
    throw new Error(message);
  }

  return response.json() as Promise<T>;
}

// Auth API Calls
export async function loginApi(email: string, password: string) {
  const data = await apiFetch<{ accessToken: string; user: any }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setToken(data.accessToken);
  return data;
}

export async function getMeApi() {
  return apiFetch<any>('/auth/me');
}

export async function createInviteApi(email: string, role: string) {
  return apiFetch<{
    id: string;
    email: string;
    role: string;
    token: string;
    expiresAt: string;
    emailSent?: boolean;
    emailMessage?: string;
    inviteLink?: string;
  }>('/auth/invite', {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  });
}

export async function validateInviteApi(token: string) {
  return apiFetch<{ email: string; role: string; invitedByName: string; expiresAt: string }>(
    `/auth/invite/${token}`,
  );
}

export async function registerInviteApi(token: string, name: string, password: string) {
  const data = await apiFetch<{ accessToken: string; user: any }>('/auth/register-invite', {
    method: 'POST',
    body: JSON.stringify({ token, name, password }),
  });
  setToken(data.accessToken);
  return data;
}

export async function getTeamMembersApi() {
  return apiFetch<any[]>('/auth/team');
}

export async function deleteTeamMemberApi(id: string) {
  return apiFetch<{ success: boolean }>(`/auth/team/${id}`, {
    method: 'DELETE',
  });
}

export interface PendingInvite {
  id: string;
  email: string;
  role: string;
  invitedByName: string;
  createdAt: string;
  expiresAt: string;
  status: 'PENDING' | 'EXPIRED' | 'REVOKED';
  /** Only while the link still works. */
  token?: string;
}

/** Invites that were never accepted: pending, expired or revoked. */
export async function getInvitesApi() {
  return apiFetch<PendingInvite[]>('/auth/invites');
}

/** Revokes an invite: its link stops working for good. */
export async function revokeInviteApi(id: string) {
  return apiFetch<{ success: boolean; status: string }>(`/auth/invites/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// Billing & Payment Methods API Calls
export async function getPaymentMethodsApi() {
  return apiFetch<any[]>('/billing/payment-methods');
}

export async function addPaymentMethodApi(pm: {
  type: string;
  name: string;
  provider: string;
  last4?: string;
  expiry?: string;
  billingEmail?: string;
  isDefault?: boolean;
  metaBillingAccountId?: string;
}) {
  return apiFetch<any>('/billing/payment-methods', {
    method: 'POST',
    body: JSON.stringify(pm),
  });
}

export async function setDefaultPaymentMethodApi(id: string) {
  return apiFetch<any>(`/billing/payment-methods/${id}/default`, {
    method: 'PATCH',
  });
}

export async function deletePaymentMethodApi(id: string) {
  return apiFetch<{ success: boolean }>(`/billing/payment-methods/${id}`, {
    method: 'DELETE',
  });
}

export async function getMetaBillingStatusApi() {
  return apiFetch<any>('/billing/meta-status');
}

// Webhook API Calls
export async function getWebhookStatusApi() {
  return apiFetch<any>('/webhooks/whatsapp/status');
}

/**
 * Every chat with its messages. Pass the `version` from the previous answer as `since`: when nothing changed the server
 * answers `{ unchanged: true }` instead of sending every chat again.
 */
export async function getLiveMessagingLedgerApi(since?: string) {
  return apiFetch<{
    unchanged?: boolean;
    version?: string;
    conversations: any[];
    messagesByConvId: Record<string, any[]>;
    metrics: {
      totalOutbound: number;
      totalDelivered: number;
      totalInbound: number;
      marketingDelivered?: number;
      serviceDelivered?: number;
      utilityDelivered?: number;
      marketingCostINR?: number;
      totalCostINR?: number;
    };
  }>(`/whatsapp/ledger${since ? `?since=${encodeURIComponent(since)}` : ''}`);
}

export async function markConversationReadApi(conversationId: string) {
  return apiFetch<{ success: boolean }>(`/inbox/conversations/${conversationId}/read`, {
    method: 'POST',
  });
}

export async function updateConversationStatusApi(conversationId: string, status: 'OPEN' | 'RESOLVED') {
  return apiFetch<{ success: boolean; status: string }>(`/inbox/conversations/${conversationId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function assignConversationAgentApi(conversationId: string, agent: string) {
  return apiFetch<{ success: boolean; agent: string }>(`/inbox/conversations/${conversationId}/assign`, {
    method: 'PATCH',
    body: JSON.stringify({ agent }),
  });
}

export async function testWebhookPingApi() {
  return apiFetch<{ success: boolean; message: string; timestamp: string }>(
    '/webhooks/whatsapp/test-ping',
    {
      method: 'POST',
    },
  );
}

// Contacts API Calls
export async function getContactsApi() {
  return apiFetch<any[]>('/contacts');
}

/** Like getContactsApi, but answers `{ unchanged: true }` when the contacts are still at `since` (a previous `version`). */
export async function getContactsSinceApi(since: string) {
  return apiFetch<{ unchanged?: boolean; version: string; contacts?: any[] }>(`/contacts?since=${encodeURIComponent(since)}`);
}

/** What the Edit contact dialog changes. Tags are sent as what was added and removed, never as a full list. */
export interface ContactEdit {
  displayName?: string;
  optedIn?: boolean;
  rfmSegment?: string;
  addTags?: string[];
  removeTags?: string[];
}

export async function updateContactApi(id: string, changes: ContactEdit) {
  return apiFetch<import('../types').Contact>(`/contacts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  });
}

export async function saveContactApi(contact: { phone: string; displayName?: string; tags?: string[]; optedIn?: boolean }) {
  return apiFetch<any>('/contacts', {
    method: 'POST',
    body: JSON.stringify(contact),
  });
}

/** Saves contacts in chunks; returns how many were new. Reload the contact list afterwards (once). */
export async function bulkSaveContactsApi(contacts: Array<{ phone: string; displayName?: string; tags?: string[] }>) {
  const total = { saved: 0, created: 0 };
  if (!contacts || contacts.length === 0) return total;
  const BATCH_SIZE = 500;
  for (let i = 0; i < contacts.length; i += BATCH_SIZE) {
    const chunk = contacts.slice(i, i + BATCH_SIZE);
    const res = await apiFetch<{ saved?: number; created?: number; error?: string }>('/contacts/bulk', {
      method: 'POST',
      body: JSON.stringify({ contacts: chunk }),
    });
    if (res?.error) throw new Error(res.error);
    total.saved += res?.saved || 0;
    total.created += res?.created || 0;
  }
  return total;
}

export async function autoCategorizeContactsApi() {
  return apiFetch<any[]>('/contacts/auto-categorize', {
    method: 'POST',
  });
}

// Campaigns API Calls
export async function getCampaignsApi() {
  return apiFetch<any[]>('/campaigns');
}

export async function createCampaignApi(cmp: {
  name: string;
  templateName: string;
  targetTags?: string[];
  totalRecipients?: number;
  stats?: any;
  status?: any;
}) {
  return apiFetch<any>('/campaigns', {
    method: 'POST',
    body: JSON.stringify(cmp),
  });
}

export async function updateCampaignApi(id: string, update: { status?: any; stats?: any }) {
  return apiFetch<any>(`/campaigns/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(update),
  });
}

// Server-side broadcast sending: the server owns the send loop, so it survives closing the browser.
export async function getServerSendStatusApi() {
  return apiFetch<{ enabled: boolean; scheduling?: boolean; stub: boolean }>('/campaigns/server-send');
}

export async function launchCampaignApi(body: {
  name: string;
  templateName: string;
  language?: string;
  category?: string;
  targetTags?: string[];
  /** ISO date with time zone: the server saves the broadcast as Scheduled and sends it then. */
  scheduledAt?: string;
}) {
  return apiFetch<any>('/campaigns/launch', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export type CampaignAction = 'pause' | 'resume' | 'cancel' | 'retry-failed';

export async function campaignActionApi(id: string, action: CampaignAction) {
  return apiFetch<any>(`/campaigns/${id}/${action}`, { method: 'POST' });
}

export async function getCampaignRecipientsApi(
  id: string,
  opts: { status?: string; q?: string; limit?: number; offset?: number } = {},
) {
  const q = new URLSearchParams();
  if (opts.status) q.set('status', opts.status);
  if (opts.q) q.set('q', opts.q);
  if (opts.limit) q.set('limit', String(opts.limit));
  if (opts.offset) q.set('offset', String(opts.offset));
  const qs = q.toString();
  return apiFetch<{
    items: Array<{
      id: string;
      phone: string;
      displayName: string | null;
      status: string;
      errorCode: string | null;
      errorMessage: string | null;
      attempts: number;
    }>;
    total: number;
    limit: number;
    offset: number;
  }>(`/campaigns/${id}/recipients${qs ? `?${qs}` : ''}`);
}

// Automations API Calls
export async function getFlowsApi() {
  return apiFetch<any[]>('/automations');
}

export async function updateFlowStatusApi(id: string, status: 'ACTIVE' | 'PAUSED') {
  return apiFetch<any>(`/automations/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

// Meta message delivery insights (same figures as WhatsApp Manager > Insights)
export async function getMetaInsightsApi(days: number) {
  return apiFetch<import('../types').MetaInsightsResponse>(`/whatsapp/insights?days=${days}`);
}

// Reply rules (Automations page)
export async function getReplyRulesApi() {
  return apiFetch<import('../types').ReplyRule[]>('/reply-rules');
}

export async function createReplyRuleApi(input: import('../types').ReplyRuleInput) {
  return apiFetch<import('../types').ReplyRule>('/reply-rules', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateReplyRuleApi(id: string, patch: Partial<import('../types').ReplyRuleInput>) {
  return apiFetch<import('../types').ReplyRule>(`/reply-rules/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function deleteReplyRuleApi(id: string) {
  return apiFetch<{ ok: boolean }>(`/reply-rules/${id}`, { method: 'DELETE' });
}

export async function getReplyRuleLeadsApi(id: string, from?: string) {
  const qs = from ? `?from=${encodeURIComponent(from)}` : '';
  return apiFetch<import('../types').CallLeadRow[]>(`/reply-rules/${id}/leads${qs}`);
}

// Call sheets (who has been called, with remarks, and who did it)
export async function updateCallLeadApi(id: string, body: { status: import('../types').CallStatus; remarks: string }) {
  return apiFetch<{ id: string; status: import('../types').CallStatus; remarks: string | null; updatedAt: string | null; updatedBy: string | null }>(
    `/call-leads/${id}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
}

export async function getCallLeadHistoryApi(id: string) {
  return apiFetch<import('../types').CallLeadHistoryEntry[]>(`/call-leads/${id}/history`);
}

export async function getCallOverviewApi(days: number) {
  return apiFetch<import('../types').CallOverview>(`/call-leads/overview?days=${days}`);
}

// =========================================================================
// FGSN WhatsApp Lead Management, Handover & Bot Automation APIs
// =========================================================================

export async function updateTeamMemberDepartmentApi(userId: string, department: string | null) {
  return apiFetch<import('../types').User>(`/auth/team/${encodeURIComponent(userId)}/department`, {
    method: 'PATCH',
    body: JSON.stringify({ department }),
  });
}

export async function getWhatsappLeadsApi(params: Record<string, string | undefined> = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, v);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiFetch<import('../types').WhatsappLeadsResponse>(`/whatsapp/leads${suffix}`);
}

export async function getWhatsappLeadDetailApi(id: string) {
  return apiFetch<{
    lead: import('../types').WhatsappLead & { history: import('../types').WhatsappLeadHistoryEntry[] };
    messages: import('../types').Message[];
  }>(`/whatsapp/leads/${encodeURIComponent(id)}`);
}

export async function updateWhatsappLeadApi(id: string, patch: Record<string, any>) {
  return apiFetch<import('../types').WhatsappLead>(`/whatsapp/leads/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function replyToWhatsappLeadApi(id: string, text: string) {
  return apiFetch<{ success: boolean; error?: string; message: import('../types').Message }>(
    `/whatsapp/leads/${encodeURIComponent(id)}/reply`,
    {
      method: 'POST',
      body: JSON.stringify({ text }),
    },
  );
}

export async function assignWhatsappLeadApi(body: { leadId: string; userId?: string | null; department?: string }) {
  return apiFetch<import('../types').WhatsappLead>('/whatsapp/assign', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function getWhatsappLeadReportsApi(days: number | 'all' = 30) {
  return apiFetch<import('../types').WhatsappLeadReports>(`/whatsapp/leads/reports?days=${days}`);
}

export async function handoverConversationApi(
  conversationId: string,
  body: { department?: string; reason?: string } = {},
) {
  return apiFetch<{ success: boolean; botPaused: boolean; humanHandover: boolean; handoverDepartment: string }>(
    `/whatsapp/conversations/${encodeURIComponent(conversationId)}/handover`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export async function resumeBotConversationApi(conversationId: string) {
  return apiFetch<{ success: boolean; botPaused: boolean; humanHandover: boolean; botState: string }>(
    `/whatsapp/conversations/${encodeURIComponent(conversationId)}/resume-bot`,
    {
      method: 'POST',
    },
  );
}

export async function startBotFlowConversationApi(conversationId: string) {
  return apiFetch<{ success: boolean; conversationId: string; botState: string; messageId?: string }>(
    `/whatsapp/conversations/${encodeURIComponent(conversationId)}/start-bot`,
    {
      method: 'POST',
    },
  );
}

export async function getAutomationConfigApi() {
  return apiFetch<import('../types').WhatsappAutomationConfig>('/whatsapp/automation-config');
}

export async function updateAutomationConfigApi(
  patch: Partial<import('../types').WhatsappAutomationConfig> & { resetFlowConfig?: boolean },
) {
  return apiFetch<import('../types').WhatsappAutomationConfig>('/whatsapp/automation-config', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function getAutomationLogsApi(limit = 50) {
  return apiFetch<import('../types').WhatsappAutomationLog[]>(`/whatsapp/automation-logs?limit=${limit}`);
}

export async function simulateBotApi(body: {
  phone: string;
  text?: string;
  interactiveId?: string;
  interactiveTitle?: string;
  reset?: boolean;
}) {
  return apiFetch<import('../types').BotSimulateResponse>('/whatsapp/simulate-bot', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function getGoogleSheetsBackupApi() {
  return apiFetch<import('../types').GoogleSheetsBackupStatus>('/backup/google-sheets');
}

export async function updateGoogleSheetsBackupApi(body: {
  enabled?: boolean;
  serviceAccountJson?: string;
  spreadsheetIdOrUrl?: string;
  spreadsheetTitle?: string;
  sheetTabName?: string;
  includeLeadsTab?: boolean;
  shareWithEmail?: string;
  driveFolderId?: string;
  syncTime?: string;
  syncTimezone?: string;
}) {
  return apiFetch<import('../types').GoogleSheetsBackupStatus>('/backup/google-sheets', {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export async function createGoogleBackupSheetApi(body?: {
  title?: string;
  shareWithEmail?: string;
  driveFolderId?: string;
}) {
  return apiFetch<import('../types').GoogleSheetsBackupSyncResult>('/backup/google-sheets/create-sheet', {
    method: 'POST',
    body: JSON.stringify(body || {}),
  });
}

export async function syncGoogleSheetsNowApi() {
  return apiFetch<import('../types').GoogleSheetsBackupSyncResult>('/backup/google-sheets/sync', {
    method: 'POST',
  });
}

export async function getGoogleSheetsBackupLogsApi(limit = 20) {
  return apiFetch<import('../types').GoogleSheetsBackupLog[]>(`/backup/google-sheets/logs?limit=${limit}`);
}

export async function getEmailBackupApi() {
  return apiFetch<import('../types').EmailBackupStatus>('/backup/email');
}

export async function updateEmailBackupApi(body: {
  enabled?: boolean;
  recipients?: string;
  includeLeads?: boolean;
  syncTime?: string;
  syncTimezone?: string;
  useCustomSmtp?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
}) {
  return apiFetch<import('../types').EmailBackupStatus>('/backup/email', {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export async function sendEmailBackupNowApi() {
  return apiFetch<import('../types').EmailBackupSendResult>('/backup/email/send-now', {
    method: 'POST',
  });
}

export async function getEmailBackupLogsApi(limit = 20) {
  return apiFetch<import('../types').EmailBackupLog[]>(`/backup/email/logs?limit=${limit}`);
}

// ---- Razorpay payment links (support agents, admins and the super admin)
export interface NewPaymentLink {
  amount: number | string; // rupees
  description: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  expiresAt?: string | null; // ISO; empty for no expiry
  notifySms: boolean;
  notifyEmail: boolean;
  acceptPartial: boolean;
  notes?: string;
}

export async function getPaymentLinksApi(params: { status?: string; q?: string; page?: number; pageSize?: number }) {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.q) qs.set('q', params.q);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  return apiFetch<import('../types').PaymentLinkList>(`/payment-links?${qs.toString()}`);
}

export async function getPaymentLinkApi(id: string) {
  return apiFetch<import('../types').PaymentLink & { events: import('../types').PaymentLinkEvent[] }>(`/payment-links/${encodeURIComponent(id)}`);
}

export async function createPaymentLinkApi(body: NewPaymentLink) {
  return apiFetch<import('../types').PaymentLink>('/payment-links', { method: 'POST', body: JSON.stringify(body) });
}

export async function cancelPaymentLinkApi(id: string) {
  return apiFetch<import('../types').PaymentLink>(`/payment-links/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

export async function resendPaymentLinkApi(id: string, via: 'sms' | 'email') {
  return apiFetch<{ ok: boolean; via: string; testMode: boolean }>(`/payment-links/${encodeURIComponent(id)}/resend`, {
    method: 'POST',
    body: JSON.stringify({ via }),
  });
}

export async function refreshPaymentLinkApi(id: string) {
  return apiFetch<import('../types').PaymentLink>(`/payment-links/${encodeURIComponent(id)}/refresh`, { method: 'POST' });
}

/** Test mode only: behaves as if the customer paid (amount in rupees; empty pays what is left). */
export async function testPayPaymentLinkApi(id: string, amount?: string) {
  return apiFetch<import('../types').PaymentLink>(`/payment-links/${encodeURIComponent(id)}/test-payment`, {
    method: 'POST',
    body: JSON.stringify(amount ? { amount } : {}),
  });
}
