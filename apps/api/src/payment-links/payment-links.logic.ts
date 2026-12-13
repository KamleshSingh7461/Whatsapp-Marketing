import { createHmac, timingSafeEqual } from 'crypto';

// Pure rules for payment links: no database, no network. Checked by payment-links.logic.check.ts.

export type LinkStatus = 'CREATED' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELLED' | 'EXPIRED';

export const OPEN_STATUSES: LinkStatus[] = ['CREATED', 'PARTIALLY_PAID'];

/** The status tabs on the Payment links page. */
export const STATUS_FILTERS: Record<string, LinkStatus[] | undefined> = {
  all: undefined,
  open: OPEN_STATUSES,
  paid: ['PAID'],
  cancelled: ['CANCELLED'],
  expired: ['EXPIRED'],
};

export const isOpen = (s: LinkStatus) => OPEN_STATUSES.includes(s);

export const MIN_AMOUNT_PAISE = 100; // Razorpay's minimum is ₹1
export const MAX_AMOUNT_PAISE = 10_00_000_00; // ₹10,00,000: a guard against typing extra zeros
export const MIN_EXPIRY_MS = 16 * 60_000; // Razorpay wants expire_by at least 15 minutes ahead; one more for clock skew

/** Razorpay's status strings ("created", "partially_paid", ...) to ours. Anything else is unknown. */
export function mapProviderStatus(s: unknown): LinkStatus | null {
  const up = typeof s === 'string' ? s.toUpperCase() : '';
  return (['CREATED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED', 'EXPIRED'] as const).find(x => x === up) ?? null;
}

/** Whole rupees or rupees and paise (e.g. 499.5) to paise. NaN when it is not a usable amount. */
export function rupeesToPaise(amount: unknown): number {
  const n = typeof amount === 'string' ? Number(amount.replace(/[,\s₹]/g, '')) : Number(amount);
  if (!Number.isFinite(n)) return NaN;
  const paise = Math.round(n * 100);
  return Math.abs(paise - n * 100) > 1e-6 ? NaN : paise; // more than two decimals
}

/**
 * Razorpay wants the customer's number with its country code, like +919876543210. A 10-digit Indian mobile number
 * gets +91; 91XXXXXXXXXX gets a +. Returns null when empty and 'invalid' when it cannot be a phone number.
 */
export function normalisePhone(raw: unknown): string | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/[^\d+\s\-().]/.test(s)) return 'invalid';
  const plus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  let out: string;
  if (!plus && /^[6-9]\d{9}$/.test(digits)) out = `+91${digits}`;
  else if (!plus && /^0[6-9]\d{9}$/.test(digits)) out = `+91${digits.slice(1)}`;
  else if (!plus && /^91[6-9]\d{9}$/.test(digits)) out = `+${digits}`;
  else if (plus) out = `+${digits}`;
  else return 'invalid';
  return /^\+[1-9]\d{7,14}$/.test(out) ? out : 'invalid';
}

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

export interface CreateInput {
  amount: unknown; // rupees
  description?: unknown;
  customerName?: unknown;
  customerEmail?: unknown;
  customerPhone?: unknown;
  expiresAt?: unknown; // ISO date-time, or empty for no expiry
  notifySms?: unknown;
  notifyEmail?: unknown;
  acceptPartial?: unknown;
  notes?: unknown;
}

export interface CleanCreateInput {
  amount: number; // paise
  description: string;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  expiresAt: Date | null;
  notifySms: boolean;
  notifyEmail: boolean;
  acceptPartial: boolean;
  notes: string | null;
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Checks a new link before anything is saved or sent. Messages are written for the person filling in the form. */
export function validateCreateInput(input: CreateInput, now = Date.now()): { value: CleanCreateInput } | { error: string } {
  const amount = rupeesToPaise(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Enter the amount in rupees, for example 1500 or 1499.50.' };
  if (amount < MIN_AMOUNT_PAISE) return { error: 'The smallest amount Razorpay accepts is ₹1.' };
  if (amount > MAX_AMOUNT_PAISE) return { error: 'That amount is over ₹10,00,000. Check for extra zeros.' };

  const description = text(input.description, 500);
  if (!description) return { error: 'Add a description: the customer sees it on the payment page.' };

  const customerName = text(input.customerName, 120) || null;
  const customerEmail = text(input.customerEmail, 200).toLowerCase() || null;
  if (customerEmail && !isEmail(customerEmail)) return { error: 'That email address does not look right.' };
  const phone = normalisePhone(input.customerPhone);
  if (phone === 'invalid') return { error: 'Enter the phone number as 10 digits, or with its country code like +91 98765 43210.' };

  const notifySms = input.notifySms === true;
  const notifyEmail = input.notifyEmail === true;
  if (notifySms && !phone) return { error: 'Add a phone number to send the link by SMS.' };
  if (notifyEmail && !customerEmail) return { error: 'Add an email address to send the link by email.' };

  let expiresAt: Date | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    expiresAt = new Date(String(input.expiresAt));
    if (Number.isNaN(expiresAt.getTime())) return { error: 'The expiry date is not a valid date.' };
    if (expiresAt.getTime() < now + MIN_EXPIRY_MS) return { error: 'The expiry must be at least 15 minutes from now.' };
  }

  return {
    value: {
      amount,
      description,
      customerName,
      customerEmail,
      customerPhone: phone,
      expiresAt,
      notifySms,
      notifyEmail,
      acceptPartial: input.acceptPartial === true,
      notes: text(input.notes, 1000) || null,
    },
  };
}

/** Razorpay webhook check: hex HMAC-SHA256 of the exact raw body with the webhook secret, compared in constant time. */
export function verifyRazorpaySignature(rawBody: Buffer | undefined, signature: unknown, secret: string | undefined): boolean {
  if (!secret || !rawBody || typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface ReportedState {
  status: LinkStatus | null; // null: the provider said nothing usable about the status
  amountPaid: number;
}

/**
 * What a link becomes when the provider reports on it. Webhooks can arrive twice and out of order, and the scheduled
 * sync can overlap them, so this never moves backwards:
 * - money received wins: PAID is reachable from any other status and, once PAID, the link stays PAID;
 * - CANCELLED and EXPIRED are final otherwise;
 * - amountPaid only grows.
 */
export function nextState(current: { status: LinkStatus; amountPaid: number }, reported: ReportedState) {
  const amountPaid = Math.max(current.amountPaid, Number.isFinite(reported.amountPaid) ? reported.amountPaid : 0);
  let status = current.status;
  const r = reported.status;
  if (r && r !== current.status) {
    if (current.status === 'PAID') status = 'PAID';
    else if (r === 'PAID') status = 'PAID';
    else if (current.status === 'CANCELLED' || current.status === 'EXPIRED') status = current.status;
    else if (r === 'CREATED') status = current.status; // PARTIALLY_PAID never goes back to CREATED
    else status = r;
  }
  return {
    status,
    amountPaid,
    statusChanged: status !== current.status,
    amountChanged: amountPaid !== current.amountPaid,
  };
}

/** ₹1,499.50 style, for messages and audit entries. */
export const formatPaise = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
