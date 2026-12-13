import { randomBytes } from 'crypto';
import { LinkStatus, mapProviderStatus } from './payment-links.logic';

export type ProviderName = 'mock' | 'razorpay';

export interface ProviderCreateInput {
  amount: number; // paise
  description: string;
  referenceId: string; // our PaymentLink id: ties webhooks back to the row
  customer: { name: string | null; email: string | null; contact: string | null };
  expiresAt: Date | null;
  acceptPartial: boolean;
  notify: { sms: boolean; email: boolean };
  notes: Record<string, string>;
}

export interface ProviderLinkState {
  id: string;
  shortUrl: string | null;
  status: LinkStatus | null;
  amountPaid: number;
  payment: { id: string; method: string | null } | null;
}

export interface PaymentLinkProvider {
  readonly name: ProviderName;
  create(input: ProviderCreateInput): Promise<ProviderLinkState>;
  /** null: nothing to ask (mock links live only in our database). */
  fetch(id: string): Promise<ProviderLinkState | null>;
  cancel(id: string): Promise<ProviderLinkState | null>;
  notify(id: string, via: 'sms' | 'email'): Promise<void>;
}

interface RzpLink {
  id: string;
  short_url?: string;
  status?: string;
  amount_paid?: number;
  payments?: { payment_id: string; method?: string; status?: string }[] | null;
}

/** Reads a Razorpay payment_link entity, from the API or from a webhook payload. */
export function fromRazorpayEntity(l: RzpLink): ProviderLinkState {
  const captured = (l.payments ?? []).filter(p => !p.status || p.status === 'captured');
  const last = captured[captured.length - 1];
  return {
    id: l.id,
    shortUrl: l.short_url ?? null,
    status: mapProviderStatus(l.status),
    amountPaid: Number(l.amount_paid) || 0,
    payment: last ? { id: last.payment_id, method: last.method ?? null } : null,
  };
}

export class RazorpayError extends Error {}

/** Razorpay Payment Links API, Basic auth with the account's key id and secret. */
export class RazorpayLinks implements PaymentLinkProvider {
  readonly name = 'razorpay' as const;

  constructor(private readonly keys: () => { keyId?: string; keySecret?: string }) {}

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const { keyId, keySecret } = this.keys();
    if (!keyId || !keySecret) throw new RazorpayError('Razorpay keys are not set (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(`https://api.razorpay.com/v1${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const raw = await res.text();
      let json: any = {};
      try {
        json = raw ? JSON.parse(raw) : {};
      } catch {
        /* non-JSON error page */
      }
      if (!res.ok) throw new RazorpayError(json?.error?.description || `Razorpay answered ${res.status}`);
      return json as T;
    } catch (e: any) {
      if (e instanceof RazorpayError) throw e;
      throw new RazorpayError(e?.name === 'AbortError' ? 'Razorpay did not answer in time' : `Could not reach Razorpay: ${e?.message || e}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async create(i: ProviderCreateInput) {
    const customer = Object.fromEntries(
      Object.entries({ name: i.customer.name, email: i.customer.email, contact: i.customer.contact }).filter(([, v]) => !!v),
    );
    const link = await this.request<RzpLink>('POST', '/payment_links', {
      amount: i.amount,
      currency: 'INR',
      accept_partial: i.acceptPartial,
      // Razorpay needs a first minimum when part payments are on: 10% of the amount, at least ₹1.
      ...(i.acceptPartial ? { first_min_partial_amount: Math.min(i.amount, Math.max(100, Math.round(i.amount / 10))) } : {}),
      description: i.description,
      reference_id: i.referenceId,
      ...(Object.keys(customer).length ? { customer } : {}),
      notify: i.notify,
      reminder_enable: true,
      ...(i.expiresAt ? { expire_by: Math.floor(i.expiresAt.getTime() / 1000) } : {}),
      notes: i.notes,
    });
    return fromRazorpayEntity(link);
  }

  async fetch(id: string) {
    return fromRazorpayEntity(await this.request<RzpLink>('GET', `/payment_links/${encodeURIComponent(id)}`));
  }

  async cancel(id: string) {
    return fromRazorpayEntity(await this.request<RzpLink>('POST', `/payment_links/${encodeURIComponent(id)}/cancel`));
  }

  async notify(id: string, via: 'sms' | 'email') {
    await this.request('POST', `/payment_links/${encodeURIComponent(id)}/notify_by/${via}`);
  }
}

/**
 * Test mode. Nothing leaves this server: no link is created at Razorpay, no SMS or email is sent, and the link URL
 * is a placeholder. Staff can simulate the customer paying from the Manage dialog.
 */
export class MockLinks implements PaymentLinkProvider {
  readonly name = 'mock' as const;

  async create(i: ProviderCreateInput) {
    return {
      id: `plink_test_${randomBytes(7).toString('hex')}`,
      shortUrl: `https://test-link.invalid/${i.referenceId}`,
      status: 'CREATED' as const,
      amountPaid: 0,
      payment: null,
    };
  }
  async fetch() {
    return null;
  }
  async cancel() {
    return null;
  }
  async notify() {
    /* test mode: nothing is sent */
  }
}
