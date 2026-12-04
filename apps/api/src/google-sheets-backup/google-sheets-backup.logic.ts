import { createSign } from 'crypto';
import { batchNumberOf } from '../contacts/contact-batches.logic';

export interface ServiceAccountCredentials {
  type?: string;
  project_id?: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  token_uri?: string;
}

export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
];

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

/** Parses and validates a Google Cloud Service Account JSON key. */
export function parseServiceAccountJson(raw: string): Validation<ServiceAccountCredentials> {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, error: 'Paste the Google Service Account JSON key.' };

  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The credentials text is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Invalid Service Account JSON structure.' };
  }
  if (parsed.type && parsed.type !== 'service_account') {
    return { ok: false, error: `Expected type "service_account", got "${parsed.type}".` };
  }

  const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
  if (!clientEmail || !clientEmail.includes('@')) {
    return { ok: false, error: 'Service Account JSON is missing a valid "client_email".' };
  }

  let privateKey = typeof parsed.private_key === 'string' ? parsed.private_key : '';
  if (privateKey.includes('\\n') && !privateKey.includes('\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
    return { ok: false, error: 'Service Account JSON is missing a valid PEM "private_key".' };
  }

  return {
    ok: true,
    value: {
      type: 'service_account',
      project_id: typeof parsed.project_id === 'string' ? parsed.project_id : undefined,
      private_key_id: typeof parsed.private_key_id === 'string' ? parsed.private_key_id : undefined,
      private_key: privateKey,
      client_email: clientEmail,
      token_uri: typeof parsed.token_uri === 'string' && parsed.token_uri.trim()
        ? parsed.token_uri.trim()
        : 'https://oauth2.googleapis.com/token',
    },
  };
}

/** Extracts a Google Spreadsheet ID from either a full docs.google.com URL or a bare ID. */
export function extractSpreadsheetId(input: string): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  const urlMatch = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{15,})/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{15,120}$/.test(s)) return s;
  return null;
}

/** Extracts a Google Drive folder ID from either a drive.google.com folder URL or a bare ID. */
export function extractDriveFolderId(input: string): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  const urlMatch = s.match(/\/folders\/([a-zA-Z0-9-_]{10,})/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{10,120}$/.test(s)) return s;
  return null;
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** Signs an RS256 OAuth2 JWT assertion for a Google Service Account. */
export function createGoogleJwtAssertion(
  creds: ServiceAccountCredentials,
  scopes: string[] = GOOGLE_SHEETS_SCOPES,
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: creds.client_email,
      scope: scopes.join(' '),
      aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${claim}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(creds.private_key));
  return `${signingInput}.${signature}`;
}

export function formatPhoneBackup(phone: string): string {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  return digits ? `+${digits}` : String(phone || '');
}

export interface BackupContactRow {
  id: string;
  phone: string;
  displayName: string | null;
  optedIn: boolean;
  optedInAt: Date | null;
  tags: string[];
  attributes: unknown;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Formats contacts as a 2D array for Google Sheets.
 * First 3 columns (Phone, Display Name, Tags) match FGSN's Bulk Contact Upload format for instant disaster recovery.
 */
export function buildContactsSheetRows(contacts: BackupContactRow[]): string[][] {
  const header = [
    'Phone',
    'Display Name',
    'Tags',
    'Opted In',
    'Opted In At',
    'Batch',
    'RFM Segment',
    'Lifetime Value',
    'Total Orders',
    'Status',
    'Assigned Agent',
    'Meta Block Reason',
    'Created At',
    'Updated At',
    'Contact ID',
  ];

  const rows = contacts.map(c => {
    const attrs = ((c.attributes as any) || {}) as Record<string, any>;
    const tags = Array.isArray(c.tags) ? c.tags : [];
    const batchNum = tags.map(batchNumberOf).find((n): n is number => n !== null);
    const block = attrs.metaBlock;
    const blockText = block?.code
      ? `Code ${block.code}${block.until ? ` until ${block.until}` : ''}`
      : '';

    return [
      formatPhoneBackup(c.phone),
      String(c.displayName || ''),
      tags.join(', '),
      c.optedIn ? 'YES' : 'NO',
      c.optedInAt ? c.optedInAt.toISOString() : '',
      batchNum !== undefined ? `Batch ${batchNum}` : '',
      String(attrs.rfmSegment || ''),
      String(attrs.lifetimeValue ?? 0),
      String(attrs.totalOrders ?? 0),
      String(attrs.status || ''),
      String(attrs.assignedAgent || ''),
      blockText,
      c.createdAt.toISOString(),
      c.updatedAt.toISOString(),
      c.id,
    ];
  });

  return [header, ...rows];
}

export interface BackupLeadRow {
  leadCode: string;
  createdAt: Date;
  customerName: string | null;
  phone: string;
  preferredPhone: string | null;
  email: string | null;
  organization: string | null;
  category: string;
  department: string;
  status: string;
  eventType: string | null;
  eventName: string | null;
  location: string | null;
  eventDate: string | null;
  eventDays: string | null;
  servicesRequired: string[];
  courseInterest: string | null;
  courseAssistance: string | null;
  queryText: string | null;
  assignedToName: string | null;
  followUpAt: Date | null;
  internalNotes: string | null;
}

export function buildLeadsSheetRows(leads: BackupLeadRow[]): string[][] {
  const header = [
    'Lead ID',
    'Date',
    'Customer Name',
    'WhatsApp Phone',
    'Preferred Phone',
    'Email',
    'Organisation',
    'Category',
    'Department',
    'Status',
    'Event Type',
    'Event Name',
    'Location',
    'Event Date',
    'Event Days',
    'Services Required',
    'Course Interest',
    'Course Assistance',
    'Query',
    'Assigned To',
    'Follow-up At',
    'Internal Notes',
  ];

  const rows = leads.map(l => [
    l.leadCode,
    l.createdAt.toISOString(),
    l.customerName || '',
    formatPhoneBackup(l.phone),
    l.preferredPhone ? formatPhoneBackup(l.preferredPhone) : '',
    l.email || '',
    l.organization || '',
    l.category,
    l.department,
    l.status,
    l.eventType || '',
    l.eventName || '',
    l.location || '',
    l.eventDate || '',
    l.eventDays || '',
    (l.servicesRequired || []).join(', '),
    l.courseInterest || '',
    l.courseAssistance || '',
    l.queryText || '',
    l.assignedToName || 'Unassigned',
    l.followUpAt ? l.followUpAt.toISOString() : '',
    l.internalNotes || '',
  ]);

  return [header, ...rows];
}

export function buildBackupInfoRows(args: {
  syncedAt: Date;
  contactsCount: number;
  leadsCount: number;
  trigger: string;
  timezone: string;
}): string[][] {
  const localTime = new Intl.DateTimeFormat('en-IN', {
    timeZone: args.timezone || 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(args.syncedAt);

  return [
    ['FGSN WhatsApp ERP — Automated Backup Summary', ''],
    ['Last Synced (Local)', localTime],
    ['Last Synced (UTC)', args.syncedAt.toISOString()],
    ['Timezone', args.timezone || 'Asia/Kolkata'],
    ['Total Contacts Backed Up', String(args.contactsCount)],
    ['Total WhatsApp Enquiries Backed Up', String(args.leadsCount)],
    ['Sync Trigger', args.trigger],
    ['Source Server', 'erp.fgsnlive.com'],
  ];
}

export function localYmdAndTime(date: Date, timeZone: string): { ymd: string; hhmm: string } {
  const tz = timeZone || 'Asia/Kolkata';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find(p => p.type === t)?.value || '00';
    let hour = get('hour');
    if (hour === '24') hour = '00';
    return {
      ymd: `${get('year')}-${get('month')}-${get('day')}`,
      hhmm: `${hour}:${get('minute')}`,
    };
  } catch {
    return {
      ymd: date.toISOString().slice(0, 10),
      hhmm: date.toISOString().slice(11, 16),
    };
  }
}

const RETRY_COOLDOWN_MS = 30 * 60 * 1000;

/**
 * Decides whether the daily backup scheduler should run right now.
 * Guarantees at most one successful run per calendar day in `syncTimezone`,
 * and throttles failed retries to 30-minute intervals.
 */
export function shouldRunDailyBackup(args: {
  enabled: boolean;
  spreadsheetId?: string | null;
  hasTarget?: boolean;
  syncTime: string;
  syncTimezone: string;
  lastSyncAt: Date | null;
  lastSyncStatus?: string | null;
  lastAttemptAt?: Date | null;
  now?: Date;
}): boolean {
  const targetReady = args.hasTarget ?? Boolean(args.spreadsheetId);
  if (!args.enabled || !targetReady) return false;
  const now = args.now ?? new Date();
  const tz = args.syncTimezone || 'Asia/Kolkata';
  const targetTime = /^\d{2}:\d{2}$/.test(args.syncTime) ? args.syncTime : '02:00';
  const { ymd: todayYmd, hhmm: nowHHmm } = localYmdAndTime(now, tz);

  if (nowHHmm < targetTime) return false;

  if (args.lastSyncAt && args.lastSyncStatus === 'SUCCESS') {
    const { ymd: lastYmd } = localYmdAndTime(args.lastSyncAt, tz);
    if (lastYmd === todayYmd) return false;
  }

  if (args.lastAttemptAt && now.getTime() - args.lastAttemptAt.getTime() < RETRY_COOLDOWN_MS) {
    return false;
  }

  return true;
}

/** Escapes a Google Sheets tab title for A1 notation. */
export function quoteSheetTab(tabName: string): string {
  const safe = String(tabName || 'Contacts').replace(/'/g, "''");
  return `'${safe}'`;
}

/**
 * Serializes 2D string rows into UTF-8 BOM CSV matching FGSN's browser CSV exporter.
 * Neutralizes formula-injection prefixes on non-phone text cells while preserving `+` on phone columns.
 */
export function rowsToCsvString(rows: string[][], phoneColIndices: number[] = []): string {
  const phoneCols = new Set(phoneColIndices);
  const lines = rows.map((row, rowIdx) =>
    row
      .map((cell, colIdx) => {
        let val = String(cell ?? '');
        if (rowIdx > 0 && !phoneCols.has(colIdx) && /^[=+\-@\t\r]/.test(val)) {
          val = `'${val}`;
        }
        return `"${val.replace(/"/g, '""')}"`;
      })
      .join(','),
  );
  return '\uFEFF' + lines.join('\n');
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Splits comma-, semicolon-, or newline-separated recipient emails and validates each one. */
export function parseRecipientEmails(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = String(raw || '')
    .split(/[\s,;]+/)
    .map(s => s.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (SIMPLE_EMAIL_RE.test(token)) {
      valid.push(token);
    } else {
      invalid.push(token);
    }
  }

  return { valid, invalid };
}
