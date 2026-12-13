export type Role = 'ADMIN' | 'AGENT' | 'MARKETER' | 'VIEWER';

export type QualityRating = 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';

export type MessagingTier = 'TIER_250' | 'TIER_2K' | 'TIER_10K' | 'TIER_100K' | 'UNLIMITED';

export type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';

export type TemplateStatus = 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAUSED';

export type CampaignStatus = 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'COMPLETED' | 'FAILED' | 'PAUSED' | 'CANCELLED';

export type CustomerSentiment = 'POSITIVE' | 'NEUTRAL' | 'FRUSTRATED';

export type RFMSegment = 'CHAMPIONS' | 'LOYAL_CUSTOMERS' | 'POTENTIAL_LOYALIST' | 'AT_RISK' | 'NEW_LEADS';

export type OptInSource = 'WEBSITE_CHECKOUT' | 'CLICK_TO_WHATSAPP_AD' | 'QR_CODE' | 'ORGANIC_INBOUND';

export interface WhatsappStatus {
  connected: boolean;
  wabaId?: string;
  phoneNumberId?: string;
  displayPhoneNumber?: string | null;
  tier?: MessagingTier;
  qualityRating?: QualityRating;
  connectedAt?: string;
  dailyMessageLimit?: number;
  dailyMessagesSent?: number;
  spamReportRate?: number; // e.g. 0.04%
  blockRate?: number; // e.g. 0.12%
  freeMonthlyServiceUsed?: number; // out of 1000
}

export interface Template {
  id: string;
  name: string;
  language: string;
  category: TemplateCategory;
  status: TemplateStatus;
  metaTemplateId?: string | null;
  bodyJson: {
    header?: { type: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'; text?: string; url?: string };
    body: string;
    footer?: string;
    buttons?: Array<{ type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'; text: string; url?: string; phone?: string; code?: string }>;
  };
  sampleVariables?: Record<string, string>;
  createdAt: string;
  warning?: string | null;
}

export interface Contact {
  id: string;
  phone: string;
  displayName: string;
  email?: string;
  optedIn: boolean;
  optedInAt?: string | null;
  optInSource?: OptInSource;
  tags: string[];
  rfmSegment?: RFMSegment;
  attributes?: Record<string, any>;
  lifetimeValue?: number;
  totalOrders?: number;
  lastActiveAt?: string;
  avatarUrl?: string;
}

export interface Message {
  id: string;
  conversationId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  metaMessageId?: string | null;
  templateId?: string | null;
  templateData?: any;
  headerText?: string;
  headerType?: string;
  footerText?: string;
  content: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  mimeType?: string;
  fileName?: string;
  fileSize?: number; // bytes, when known
  caption?: string; // the text sent with an attachment
  buttons?: Array<any>;
  isInternalNote?: boolean; // For private agent notes
  authorName?: string;
  authorId?: string;
  authorRole?: string; // "Super Admin", "Admin", "Agent", "Marketer", "Auto-reply"
  editedAt?: string;
  editedByName?: string;
  editHistory?: Array<{ text: string; replacedAt: string; byName: string }>;
  timestamp: string;
  errorCode?: string | null;
}

export interface Conversation {
  id: string;
  contact: Contact;
  windowExpiresAt?: string | null; // 24h Meta customer care window
  unreadCount: number;
  lastMessage?: Message;
  assignedAgent?: string;
  status: 'OPEN' | 'RESOLVED' | 'PENDING';
  sentiment?: CustomerSentiment;
  botState?: string;
  botCategory?: string | null;
  botPaused?: boolean;
  humanHandover?: boolean;
  handoverDepartment?: string | null;
  activeLeadId?: string | null;
}

/** Live, measured progress of a server-sent campaign (derived from its recipient rows). */
export interface CampaignProgress {
  total: number;
  queued: number;
  sending: number;
  /** Accepted by Meta, no delivery receipt yet. */
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  cancelled: number;
  /** Handed to Meta successfully: sent + delivered + read. */
  accepted: number;
  /** Finished one way or another: accepted + failed + cancelled. */
  processed: number;
  percentDone: number;
}

export interface Campaign {
  id: string;
  name: string;
  templateId: string;
  templateName: string;
  category: TemplateCategory;
  status: CampaignStatus;
  scheduledAt?: string | null;
  /** Why a scheduled broadcast did not start (template no longer approved, nobody to send to, time missed...). */
  scheduleError?: string | null;
  sentAt?: string | null;
  createdAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  /** True when the server owns the sending (survives closing the browser). */
  serverSend?: boolean;
  /** True when every number has its own record, updated by Meta's delivery receipts (real figures, not estimates). */
  measured?: boolean;
  /** e.g. 'DAILY_LIMIT' while a sending campaign is waiting for Meta's daily cap to free up. */
  pauseReason?: string | null;
  progress?: CampaignProgress;
  targetTags: string[];
  totalRecipients: number;
  stats: {
    sent: number;
    delivered: number;
    read: number;
    clickedOrReplied: number;
    converted: number;
    failed: number;
    revenue: number;
    cost: number;
  };
}

export interface AutomationStep {
  id: string;
  type: 'TRIGGER' | 'DELAY' | 'SEND_TEMPLATE' | 'CONDITION' | 'TAG_CONTACT';
  title: string;
  description: string;
  config?: Record<string, any>;
}

export interface AutomationFlow {
  id: string;
  name: string;
  triggerEvent: string;
  status: 'ACTIVE' | 'PAUSED' | 'DRAFT';
  stats: {
    triggered: number;
    delivered: number;
    converted: number;
    revenue: number;
  };
  steps: AutomationStep[];
}

export interface RegionalPricing {
  country: string;
  code: string;
  marketingRate: number;
  utilityRate: number;
  serviceRate: number;
  authRate: number;
}

export interface RevenueAnalytics {
  timeframe: '7d' | '30d' | '90d' | 'all';
  totalRevenue: number;
  revenueGrowth: number; // percentage
  totalSpend: number; // Meta conversation costs
  roiMultiplier: number; // e.g. 20.0x
  averageOrderValue: number;
  totalConversations: number;
  marketingCost: number;
  utilityCost: number;
  serviceCost: number;
  freeServiceUsed: number;
  cacValue: number; // Customer Acquisition Cost
  ltvValue: number; // Lifetime Value
  funnel: {
    sent: number;
    delivered: number;
    read: number;
    engaged: number; // clicked / replied
    converted: number; // purchased / lead converted
  };
  dailyTrend: Array<{
    date: string;
    revenue: number;
    cost: number;
    messages: number;
    conversions: number;
  }>;
  regionalPricing: RegionalPricing[];
  channelComparison: {
    whatsapp: { openRate: number; ctr: number; conversionRate: number; roi: number };
    sms: { openRate: number; ctr: number; conversionRate: number; roi: number };
    email: { openRate: number; ctr: number; conversionRate: number; roi: number };
  };
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  isSuperAdmin?: boolean;
  department?: string | null;
}

/** Totals per Meta pricing category and pricing type, from GET /whatsapp/insights. */
export type MetaPricingBreakdown = Record<string, Record<string, { volume: number; cost: number }>>;

export interface MetaInsights {
  available: true;
  days: number;
  /** First and last calendar day covered, "YYYY-MM-DD" in the business timezone. */
  startDay: string;
  endDay: string;
  sent: number;
  delivered: number;
  received: number;
  pricing: MetaPricingBreakdown;
}

export type MetaInsightsResponse = MetaInsights | { available: false; days: number; reason: string };

/** "When a customer taps this button on this template, do this." Managed on the Automations page. */
export interface ReplyRule {
  id: string;
  name: string;
  /** null means "any template" */
  templateName: string | null;
  buttonText: string;
  tags: string[];
  replyText: string | null;
  active: boolean;
  createdAt: string;
  /** People on this rule's call sheet (one per person). */
  leadCount: number;
  lastLeadAt: string | null;
  callStatusCounts: Record<CallStatus, number>;
}

export interface ReplyRuleInput {
  name: string;
  templateName: string | null;
  buttonText: string;
  tags: string[];
  replyText: string | null;
  active?: boolean;
}

export type CallStatus = 'CALL_PENDING' | 'CALLED_NOT_PICKED' | 'CALL_DONE' | 'FOLLOW_UP_PENDING';

/** One person on a rule's call sheet. A person who taps twice is still one row. */
export interface CallLeadRow {
  id: string;
  ruleId: string;
  contact: { id: string; displayName: string | null; phone: string; tags: string[] };
  templateName: string | null;
  buttonText: string;
  firstTapAt: string;
  lastTapAt: string;
  tapCount: number;
  status: CallStatus;
  remarks: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface CallLeadHistoryEntry {
  id: string;
  status: CallStatus;
  remarks: string | null;
  byName: string;
  byRole: string;
  createdAt: string;
}

export interface CallOverview {
  days: 1 | 7 | 30;
  since: string;
  people: Array<{
    userId: string;
    name: string;
    role: string;
    updates: number;
    leadsTouched: number;
    byStatus: Record<CallStatus, number>;
    lastActiveAt: string;
  }>;
  pipeline: Record<CallStatus, number>;
  recent: Array<{
    id: string;
    at: string;
    status: CallStatus;
    remarks: string | null;
    byName: string;
    byRole: string;
    leadId: string;
    ruleName: string;
    contactName: string;
    phone: string;
  }>;
}

// =========================================================================
// FGSN WhatsApp Automated Lead Management & Customer Support CRM
// =========================================================================

export type EnquiryCategory = 'BROADCASTING' | 'COURSES' | 'GENERAL';

export type WhatsappLeadStatus =
  | 'NEW'
  | 'ASSIGNED'
  | 'CONTACTED'
  | 'IN_DISCUSSION'
  | 'FOLLOW_UP_REQUIRED'
  | 'CONVERTED'
  | 'CLOSED_NOT_INTERESTED'
  | 'UNRESPONSIVE';

export interface WhatsappLead {
  id: string;
  leadCode: string;
  contactId: string;
  conversationId: string;
  phone: string;
  customerName: string | null;
  email: string | null;
  organization: string | null;
  designation: string | null;
  occupation: string | null;
  preferredPhone: string | null;
  category: EnquiryCategory;
  department: string;
  status: WhatsappLeadStatus;
  humanHandover: boolean;
  outsideSupportHours: boolean;
  eventType: string | null;
  eventName: string | null;
  location: string | null;
  eventDate: string | null;
  eventDays: string | null;
  audienceSize: string | null;
  servicesRequired: string[];
  courseInterest: string | null;
  courseAssistance: string | null;
  areaOfInterest: string | null;
  queryText: string | null;
  rawDetailsJson?: Record<string, any> | null;
  assignedToId: string | null;
  assignedToName: string | null;
  assignedAt: string | null;
  followUpAt: string | null;
  internalNotes: string | null;
  firstResponseAt: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
  contact?: {
    id: string;
    phone: string;
    displayName: string | null;
    tags: string[];
  };
  conversation?: {
    id: string;
    botState?: string;
    botPaused?: boolean;
    humanHandover?: boolean;
    handoverDepartment?: string | null;
    windowExpiresAt?: string | null;
  };
}

export interface WhatsappLeadHistoryEntry {
  id: string;
  leadId: string;
  action: string;
  fromStatus: WhatsappLeadStatus | null;
  toStatus: WhatsappLeadStatus | null;
  assignedToName: string | null;
  note: string | null;
  byUserId: string | null;
  byName: string;
  byRole: string | null;
  createdAt: string;
}

export interface WhatsappLeadsResponse {
  items: WhatsappLead[];
  total: number;
  summary: {
    total: number;
    newCount: number;
    followUpsPending: number;
    convertedCount: number;
    humanHandoverCount: number;
    byCategory: Record<EnquiryCategory, number>;
  };
}

export interface WhatsappLeadReports {
  days: number | 'all';
  total: number;
  byCategory: Record<EnquiryCategory, number>;
  byStatus: Record<WhatsappLeadStatus, number>;
  conversionRate: number;
  broadcastingConversionRate: number;
  coursesConversionRate: number;
  pendingFollowUps: number;
  overdueFollowUps: number;
  humanSupportRequests: number;
  unresponsiveCount: number;
  avgFirstResponseMinutes: number | null;
  dailyTrend: Array<{
    date: string;
    total: number;
    broadcasting: number;
    courses: number;
    general: number;
    converted: number;
  }>;
  employees: Array<{
    id: string;
    name: string;
    assigned: number;
    converted: number;
    pendingFollowUp: number;
    inProgress: number;
  }>;
  courseInterests: Array<{ name: string; count: number }>;
  eventTypes: Array<{ name: string; count: number }>;
}

export interface BotFlowConfig {
  welcomeHeader: string;
  welcomeMessage: string;
  returnMenuHeader: string;
  returnMenuMessage: string;
  menuButtonLabel: string;
  menuOptions: Array<{
    id: 'MENU_BROADCASTING' | 'MENU_COURSES' | 'MENU_GENERAL' | 'MENU_HUMAN';
    title: string;
    description: string;
  }>;
  broadcastEventHeader: string;
  broadcastEventPrompt: string;
  eventTypes: Array<{ id: string; title: string }>;
  broadcastDetailsPrompt: string;
  broadcastServicesHeader: string;
  broadcastServicesPrompt: string;
  broadcastServices: Array<{ id: string; title: string; fullTitle: string }>;
  broadcastContactPrompt: string;
  broadcastConfirmMessage: string;
  courseInterestHeader: string;
  courseInterestPrompt: string;
  courseInterestButtons: Array<{
    id: 'COURSE_OPT_COURSES' | 'COURSE_OPT_MASTERCLASS' | 'COURSE_OPT_BOTH';
    title: string;
  }>;
  courseLinksIntro: string;
  courseTitle: string;
  courseDescription: string;
  masterClassTitle: string;
  masterClassDescription: string;
  courseLinksFooter: string;
  courseAssistanceHeader: string;
  courseAssistancePrompt: string;
  courseAssistOptions: Array<{
    id: 'ASSIST_CHOOSE' | 'ASSIST_REG_COURSE' | 'ASSIST_REG_MC' | 'ASSIST_REGISTERED' | 'ASSIST_HUMAN';
    title: string;
    description: string;
  }>;
  courseCapturePrompt: string;
  courseConfirmMessage: string;
  courseAlreadyRegisteredMessage: string;
  generalEnquiryPrompt: string;
  generalConfirmMessage: string;
  humanSupportMessage: string;
  outsideHoursMessage: string;
  invalidResponseMessage: string;
}

export interface WhatsappAutomationConfig {
  botEnabled: boolean;
  courseUrl: string;
  masterClassUrl: string;
  broadcastingDept: string;
  coursesDept: string;
  generalDept: string;
  supportTimezone: string;
  supportStartTime: string;
  supportEndTime: string;
  supportWorkingDays: number[];
  flowConfig?: BotFlowConfig;
  defaultFlowConfig?: BotFlowConfig;
}

export interface WhatsappAutomationLog {
  id: string;
  conversationId: string | null;
  phone: string | null;
  eventType: string;
  stateBefore: string | null;
  stateAfter: string | null;
  metaMessageId: string | null;
  detailsJson?: Record<string, any> | null;
  errorMessage: string | null;
  createdAt: string;
}

export type SimulatedBotMessage =
  | { kind: 'text'; text: string; previewUrl?: boolean }
  | { kind: 'buttons'; bodyText: string; headerText?: string; footerText?: string; buttons: Array<{ id: string; title: string }> }
  | {
      kind: 'list';
      bodyText: string;
      headerText?: string;
      footerText?: string;
      buttonLabel: string;
      sectionTitle: string;
      rows: Array<{ id: string; title: string; description?: string }>;
    };

export interface BotSimulateResponse {
  reset?: boolean;
  handled?: boolean;
  conversationId: string;
  eventLabel?: string;
  stateAfter: string;
  outbound: SimulatedBotMessage[];
  leadCode?: string;
}

export interface GoogleSheetsBackupStatus {
  configured: boolean;
  hasCredentials: boolean;
  serviceAccountEmail: string | null;
  enabled: boolean;
  spreadsheetId: string | null;
  spreadsheetUrl: string | null;
  spreadsheetTitle: string;
  sheetTabName: string;
  includeLeadsTab: boolean;
  shareWithEmail: string;
  driveFolderId: string;
  syncTime: string;
  syncTimezone: string;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncMessage: string | null;
  lastSyncedContacts: number;
  lastSyncedLeads: number;
}

export interface GoogleSheetsBackupLog {
  id: string;
  trigger: string;
  status: string;
  contactsCount: number;
  leadsCount: number;
  spreadsheetId: string | null;
  message: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface GoogleSheetsBackupSyncResult {
  success: boolean;
  message: string;
  contactsCount: number;
  leadsCount: number;
  status: GoogleSheetsBackupStatus;
}

export interface EmailBackupStatus {
  enabled: boolean;
  recipients: string;
  includeLeads: boolean;
  syncTime: string;
  syncTimezone: string;
  useCustomSmtp: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  hasCustomSmtpPass: boolean;
  smtpFrom: string;
  envSmtpConfigured: boolean;
  envSmtpHost: string | null;
  envSmtpPort: number;
  envSmtpUser: string | null;
  envSmtpFrom: string | null;
  readyToSend: boolean;
  lastSentAt: string | null;
  lastSentStatus: string | null;
  lastSentMessage: string | null;
  lastSentContacts: number;
  lastSentLeads: number;
}

export interface EmailBackupLog {
  id: string;
  trigger: string;
  status: string;
  recipients: string;
  contactsCount: number;
  leadsCount: number;
  attachmentBytes: number;
  message: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface EmailBackupSendResult {
  success: boolean;
  message: string;
  contactsCount: number;
  leadsCount: number;
  attachmentBytes: number;
  status: EmailBackupStatus;
}

// ---- Razorpay payment links (GET /payment-links). Amounts are in paise.
export type PaymentLinkStatus = 'CREATED' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELLED' | 'EXPIRED';

export interface PaymentLink {
  id: string;
  provider: 'mock' | 'razorpay';
  testMode: boolean;
  providerLinkId: string | null;
  shortUrl: string | null;
  status: PaymentLinkStatus;
  amount: number;
  amountPaid: number;
  currency: string;
  description: string;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  acceptPartial: boolean;
  notifySms: boolean;
  notifyEmail: boolean;
  expiresAt: string | null;
  notes: string | null;
  paymentId: string | null;
  paymentMethod: string | null;
  paidAt: string | null;
  cancelledAt: string | null;
  lastSyncedAt: string | null;
  createdById: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentLinkEvent {
  id: string;
  type: string;
  source: 'staff' | 'webhook' | 'sync' | 'mock';
  byName: string | null;
  detail: Record<string, any> | null;
  createdAt: string;
}

export interface PaymentLinkSettings {
  provider: 'mock' | 'razorpay';
  testMode: boolean;
  keysConfigured: boolean;
  webhookConfigured: boolean;
  webhookPath: string;
}

export interface PaymentLinkList {
  items: PaymentLink[];
  total: number;
  page: number;
  pageSize: number;
  summary: { collected: number; outstanding: number; open: number; paid: number; cancelled: number; expired: number; all: number };
  settings: PaymentLinkSettings;
}
