import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PaymentLink, PaymentLinkEvent, PaymentLinkList, PaymentLinkStatus } from '../types';
import {
  cancelPaymentLinkApi,
  createPaymentLinkApi,
  getPaymentLinkApi,
  getPaymentLinksApi,
  refreshPaymentLinkApi,
  resendPaymentLinkApi,
  testPayPaymentLinkApi,
} from '../lib/api';

// Razorpay Payment Links: raise a link for an amount, send it to the customer by SMS / email (or copy it into a
// chat), and watch it get paid. Support agents, admins and the super admin only; the API enforces the same.

const PAGE_SIZE = 25;
const REFRESH_MS = 30000;
const DEFAULT_EXPIRY_DAYS = 7;

type Filter = 'all' | 'open' | 'paid' | 'cancelled' | 'expired';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'paid', label: 'Paid' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'expired', label: 'Expired' },
];

const STATUS_LABEL: Record<PaymentLinkStatus, string> = {
  CREATED: 'Awaiting payment',
  PARTIALLY_PAID: 'Part paid',
  PAID: 'Paid',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};
const STATUS_TONE: Record<PaymentLinkStatus, string> = {
  CREATED: 'live',
  PARTIALLY_PAID: 'admin',
  PAID: 'done',
  CANCELLED: 'idle',
  EXPIRED: 'fail',
};
const isOpen = (s: PaymentLinkStatus) => s === 'CREATED' || s === 'PARTIALLY_PAID';

const EVENT_LABEL: Record<string, string> = {
  created: 'Link created',
  resent_sms: 'Sent again by SMS',
  resent_email: 'Sent again by email',
  partially_paid: 'Part payment received',
  paid: 'Paid in full',
  cancelled: 'Cancelled',
  expired: 'Expired',
};
const SOURCE_LABEL: Record<string, string> = {
  staff: '',
  webhook: 'reported by Razorpay',
  sync: 'found on status check',
  mock: 'test payment',
};

const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

const dt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

/** yyyy-MM-ddTHH:mm in local time, for <input type="datetime-local">. */
const localInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

const StatusPill: React.FC<{ status: PaymentLinkStatus }> = ({ status }) => (
  <span className={`wa-bc-status tone-${STATUS_TONE[status]}`}>
    <span className="wa-bc-status-dot" />
    {STATUS_LABEL[status]}
  </span>
);

const Icon: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: '0 0 auto' }}>
    {children}
  </svg>
);

interface Form {
  amount: string;
  description: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  expiresAt: string; // datetime-local; empty = no expiry
  notifyEmail: boolean;
  notifySms: boolean;
  acceptPartial: boolean;
  notes: string;
}
const emptyForm = (): Form => ({
  amount: '',
  description: '',
  customerName: '',
  customerEmail: '',
  customerPhone: '',
  expiresAt: localInput(new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 86400000)),
  notifyEmail: true,
  notifySms: true,
  acceptPartial: false,
  notes: '',
});

export const PaymentLinksView: React.FC = () => {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState(''); // debounced query
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaymentLinkList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const latest = useRef(0);

  // ---- create dialog
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Form>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<PaymentLink | null>(null);

  // ---- manage dialog
  const [managing, setManaging] = useState<(PaymentLink & { events: PaymentLinkEvent[] }) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [manageError, setManageError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [testAmount, setTestAmount] = useState('');

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const res = await getPaymentLinksApi({ status: filter, q: search, page, pageSize: PAGE_SIZE });
      if (ticket !== latest.current) return;
      setData(res);
      setError(null);
    } catch (e: any) {
      if (ticket === latest.current) setError(e?.message || 'Could not load payment links.');
    }
  }, [filter, search, page]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(query.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const settings = data?.settings;
  const summary = data?.summary;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const countFor = (f: Filter) => (summary ? summary[f] : undefined);

  const copyLink = async (l: PaymentLink) => {
    if (!l.shortUrl) return;
    setToast((await copyText(l.shortUrl)) ? (l.testMode ? 'Test link copied (it does not open a real payment page)' : 'Link copied') : 'Could not copy');
  };

  // ---- create
  const openCreate = () => {
    setForm(emptyForm());
    setFormError(null);
    setCreated(null);
    setCreating(true);
  };
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm(f => ({ ...f, [k]: v }));

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.amount.trim() || !form.description.trim()) {
      setFormError('Enter an amount and a description.');
      return;
    }
    setSaving(true);
    try {
      const link = await createPaymentLinkApi({
        amount: form.amount.trim(),
        description: form.description.trim(),
        customerName: form.customerName.trim() || undefined,
        customerEmail: form.customerEmail.trim() || undefined,
        customerPhone: form.customerPhone.trim() || undefined,
        expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
        notifyEmail: form.notifyEmail,
        notifySms: form.notifySms,
        acceptPartial: form.acceptPartial,
        notes: form.notes.trim() || undefined,
      });
      setCreated(link);
      setFilter('all');
      setPage(1);
      load();
    } catch (err: any) {
      setFormError(err?.message || 'Could not create the link.');
    } finally {
      setSaving(false);
    }
  };

  // ---- manage
  const openManage = async (l: PaymentLink) => {
    setManageError(null);
    setConfirmCancel(false);
    setTestAmount('');
    setManaging({ ...l, events: [] });
    try {
      setManaging(await getPaymentLinkApi(l.id));
    } catch (e: any) {
      setManageError(e?.message || 'Could not load this link.');
    }
  };

  const act = async (name: string, fn: () => Promise<unknown>, done?: string) => {
    if (!managing) return;
    setBusy(name);
    setManageError(null);
    try {
      await fn();
      setManaging(await getPaymentLinkApi(managing.id));
      if (done) setToast(done);
      setConfirmCancel(false);
      setTestAmount('');
      load();
    } catch (e: any) {
      setManageError(e?.message || 'That did not work.');
    } finally {
      setBusy(null);
    }
  };

  // ------------------------------------------------------------------------------------------------ render
  return (
    <div className="wa-bc-page wa-pl-page">
      <div className="wa-bc-toolbar">
        <p className="wa-bc-lede">
          Ask a customer to pay with a Razorpay link. Razorpay can send it by SMS and email, or copy it into a chat. Paid
          links update here on their own.
        </p>
        <button type="button" className="wa-bc-primary" onClick={openCreate} disabled={!settings}>
          <Icon><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Icon>
          New payment link
        </button>
      </div>

      {settings?.testMode && (
        <div className="wa-rr-notice wa-pl-test" role="status">
          <strong>Test mode.</strong> Links made here are not created at Razorpay: no customer is charged, and no SMS or
          email is sent. Use “Mark as paid (test)” in Manage to try the flow. Set <code>PAYMENT_LINKS_PROVIDER=razorpay</code>{' '}
          on the server to make real links.
        </div>
      )}
      {settings && !settings.testMode && !settings.webhookConfigured && (
        <div className="wa-rr-notice is-error" role="alert">
          Live mode, but the Razorpay webhook secret is not set on the server. Payments will only show up when the status
          check runs (every 15 minutes) or when you press “Check status”.
        </div>
      )}
      {settings && !settings.testMode && !settings.keysConfigured && (
        <div className="wa-rr-notice is-error" role="alert">Live mode, but the Razorpay keys are not set on the server, so new links will fail.</div>
      )}
      {error && <div className="wa-rr-notice is-error" role="alert">{error}</div>}

      <div className="wa-cs-stats wa-pl-stats" role="group" aria-label="Summary">
        <div className="wa-cs-stat is-static tone-done">
          <strong>{summary ? rupees(summary.collected) : '…'}</strong>
          <span>Collected</span>
        </div>
        <div className="wa-cs-stat is-static tone-live">
          <strong>{summary ? rupees(summary.outstanding) : '…'}</strong>
          <span>Outstanding on open links</span>
        </div>
        <div className="wa-cs-stat is-static tone-admin">
          <strong>{summary ? summary.open.toLocaleString() : '…'}</strong>
          <span>Open links</span>
        </div>
        <div className="wa-cs-stat is-static tone-done">
          <strong>{summary ? summary.paid.toLocaleString() : '…'}</strong>
          <span>Paid links</span>
        </div>
      </div>

      <section className="wa-bc-card wa-cs-card">
        <div className="wa-cs-tools wa-pl-tools">
          <div className="wa-an-range" role="tablist" aria-label="Status">
            {FILTERS.map(f => (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={filter === f.key}
                className={filter === f.key ? 'is-active' : ''}
                onClick={() => {
                  setFilter(f.key);
                  setPage(1);
                }}
              >
                {f.label}
                {countFor(f.key) !== undefined && <span className="wa-pl-count">{countFor(f.key)}</span>}
              </button>
            ))}
          </div>
          <label className="wa-cs-search">
            <Icon><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></Icon>
            <span className="wa-hd-sr">Search payment links</span>
            <input type="search" placeholder="Search name, phone, email, description, payment id" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
        </div>

        {!data && !error && <p className="wa-rr-empty">Loading…</p>}
        {data && data.items.length === 0 && (
          <p className="wa-rr-empty">
            {search || filter !== 'all' ? 'No links match.' : 'No payment links yet. Create one with “New payment link”.'}
          </p>
        )}

        {data && data.items.length > 0 && (
          <div className="wa-an-table-wrap">
            <table className="wa-an-table wa-cs-table wa-pl-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Description</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th><span className="wa-hd-sr">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.items.map(l => (
                  <tr key={l.id}>
                    <td data-label="Customer">
                      <strong>{l.customerName || l.customerPhone || l.customerEmail || 'No customer details'}</strong>
                      {l.customerName && (l.customerPhone || l.customerEmail) && <span className="wa-an-sub">{l.customerPhone || l.customerEmail}</span>}
                    </td>
                    <td data-label="Description" className="wa-pl-desc">
                      {l.description}
                      {l.testMode && <span className="wa-pl-testtag">Test</span>}
                    </td>
                    <td data-label="Amount">
                      <strong>{rupees(l.amount)}</strong>
                      {l.amountPaid > 0 && l.amountPaid < l.amount && <span className="wa-an-sub">{rupees(l.amountPaid)} paid</span>}
                    </td>
                    <td data-label="Status">
                      <StatusPill status={l.status} />
                      {isOpen(l.status) && l.expiresAt && <span className="wa-an-sub">Expires {dt(l.expiresAt)}</span>}
                      {l.status === 'PAID' && l.paidAt && <span className="wa-an-sub">{dt(l.paidAt)}</span>}
                    </td>
                    <td data-label="Created">
                      {dt(l.createdAt)}
                      <span className="wa-an-sub">by {l.createdByName}</span>
                    </td>
                    <td data-label="Actions" className="wa-pl-actions">
                      {l.shortUrl && isOpen(l.status) && (
                        <button type="button" className="wa-bc-act" onClick={() => copyLink(l)}>Copy</button>
                      )}
                      <button type="button" className="wa-bc-act is-primary" onClick={() => openManage(l)}>Manage</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.total > data.pageSize && (
          <div className="wa-cs-more wa-pl-pager">
            <button type="button" className="wa-bc-act" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
            <span>Page {page} of {pages} · {data.total.toLocaleString()} links</span>
            <button type="button" className="wa-bc-act" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</button>
          </div>
        )}
      </section>

      {toast && <div className="wa-pl-toast" role="status">{toast}</div>}

      {/* ============================================================ CREATE */}
      {creating && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="pl-new-title">
          <div className="modal-card" style={{ maxWidth: 600, width: '94%' }}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title" id="pl-new-title">{created ? 'Payment link ready' : 'New payment link'}</h3>
                <p className="modal-subtitle">
                  {settings?.testMode ? 'Test mode: nothing is sent and no one is charged.' : 'Created at Razorpay with your live account.'}
                </p>
              </div>
              <button type="button" className="close-btn" onClick={() => !saving && setCreating(false)} aria-label="Close">✕</button>
            </div>

            {created ? (
              <div>
                <p className="wa-pl-ready">
                  {rupees(created.amount)} · {created.description}
                  {created.customerName ? ` · ${created.customerName}` : ''}
                </p>
                <div className="wa-pl-url">
                  <code>{created.shortUrl}</code>
                  <button type="button" className="wa-bc-act is-primary" onClick={() => copyLink(created)}>Copy link</button>
                </div>
                <p className="wa-rr-field-hint">
                  {created.testMode
                    ? 'This is a test link and does not open a real payment page.'
                    : [created.notifySms && 'SMS', created.notifyEmail && 'email'].filter(Boolean).length
                      ? `Razorpay is sending it by ${[created.notifySms && 'SMS', created.notifyEmail && 'email'].filter(Boolean).join(' and ')}.`
                      : 'Razorpay is not sending it: copy the link and share it with the customer.'}
                </p>
                <div className="modal-actions">
                  <button type="button" className="btn-secondary" onClick={() => { setCreated(null); setForm(emptyForm()); }}>Create another</button>
                  <button type="button" className="btn-primary" onClick={() => setCreating(false)}>Done</button>
                </div>
              </div>
            ) : (
              <form onSubmit={submitCreate} noValidate>
                <div className="form-row">
                  <div className="form-group half">
                    <label htmlFor="pl-amount">Amount (₹)</label>
                    <input id="pl-amount" className="form-input" inputMode="decimal" placeholder="1500" value={form.amount} onChange={e => set('amount', e.target.value)} autoFocus />
                  </div>
                  <div className="form-group half">
                    <label htmlFor="pl-expiry">Expires</label>
                    <input id="pl-expiry" type="datetime-local" className="form-input" value={form.expiresAt} min={localInput(new Date(Date.now() + 20 * 60000))} onChange={e => set('expiresAt', e.target.value)} />
                    <span className="wa-rr-field-hint">{form.expiresAt ? `Default is ${DEFAULT_EXPIRY_DAYS} days. Clear it for no expiry.` : 'No expiry.'}</span>
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="pl-desc">Description</label>
                  <input id="pl-desc" className="form-input" maxLength={500} placeholder="What the payment is for, e.g. Season pass 2027" value={form.description} onChange={e => set('description', e.target.value)} />
                  <span className="wa-rr-field-hint">The customer sees this on the payment page.</span>
                </div>

                <div className="form-group">
                  <label htmlFor="pl-name">Customer name</label>
                  <input id="pl-name" className="form-input" maxLength={120} value={form.customerName} onChange={e => set('customerName', e.target.value)} />
                </div>
                <div className="form-row">
                  <div className="form-group half">
                    <label htmlFor="pl-email">Email</label>
                    <input id="pl-email" type="email" className="form-input" value={form.customerEmail} onChange={e => set('customerEmail', e.target.value)} />
                  </div>
                  <div className="form-group half">
                    <label htmlFor="pl-phone">Phone</label>
                    <input id="pl-phone" type="tel" className="form-input" placeholder="98765 43210" value={form.customerPhone} onChange={e => set('customerPhone', e.target.value)} />
                  </div>
                </div>

                <fieldset className="wa-pl-checks">
                  <legend>Options</legend>
                  <label><input type="checkbox" checked={form.notifyEmail} onChange={e => set('notifyEmail', e.target.checked)} /> Send by email</label>
                  <label><input type="checkbox" checked={form.notifySms} onChange={e => set('notifySms', e.target.checked)} /> Send by SMS</label>
                  <label><input type="checkbox" checked={form.acceptPartial} onChange={e => set('acceptPartial', e.target.checked)} /> Allow part payments</label>
                </fieldset>

                <div className="form-group">
                  <label htmlFor="pl-notes">Internal note</label>
                  <textarea id="pl-notes" className="form-input" rows={2} maxLength={1000} placeholder="Only your team sees this" value={form.notes} onChange={e => set('notes', e.target.value)} />
                </div>

                {formError && <div className="wa-rr-notice is-error" role="alert">{formError}</div>}

                <div className="modal-actions">
                  <button type="button" className="btn-secondary" onClick={() => setCreating(false)} disabled={saving}>Cancel</button>
                  <button type="submit" className="btn-primary" disabled={saving}>
                    {saving ? 'Creating…' : settings?.testMode ? 'Create test link' : 'Create link'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ============================================================ MANAGE */}
      {managing && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="pl-manage-title">
          <div className="modal-card" style={{ maxWidth: 620, width: '94%' }}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title" id="pl-manage-title">
                  {rupees(managing.amount)} · {managing.customerName || managing.customerPhone || managing.customerEmail || 'Payment link'}
                </h3>
                <p className="modal-subtitle">{managing.description}</p>
              </div>
              <button type="button" className="close-btn" onClick={() => !busy && setManaging(null)} aria-label="Close">✕</button>
            </div>

            <div className="wa-pl-status-line">
              <StatusPill status={managing.status} />
              {managing.testMode && <span className="wa-pl-testtag">Test link</span>}
              {managing.amountPaid > 0 && <span>{rupees(managing.amountPaid)} of {rupees(managing.amount)} paid</span>}
            </div>

            {managing.shortUrl && (
              <div className="wa-pl-url">
                <code>{managing.shortUrl}</code>
                {isOpen(managing.status) && <button type="button" className="wa-bc-act" onClick={() => copyLink(managing)}>Copy</button>}
              </div>
            )}

            <dl className="wa-pl-details">
              <dt>Phone</dt><dd>{managing.customerPhone || '—'}</dd>
              <dt>Email</dt><dd>{managing.customerEmail || '—'}</dd>
              <dt>Expires</dt><dd>{managing.expiresAt ? dt(managing.expiresAt) : 'No expiry'}</dd>
              <dt>Part payments</dt><dd>{managing.acceptPartial ? 'Allowed' : 'Not allowed'}</dd>
              <dt>Created</dt><dd>{dt(managing.createdAt)} by {managing.createdByName}</dd>
              {managing.paymentId && (<><dt>Payment</dt><dd>{managing.paymentId}{managing.paymentMethod ? ` · ${managing.paymentMethod}` : ''}</dd></>)}
              {managing.providerLinkId && (<><dt>{managing.testMode ? 'Test link id' : 'Razorpay link'}</dt><dd>{managing.providerLinkId}</dd></>)}
              {managing.lastSyncedAt && (<><dt>Last checked</dt><dd>{dt(managing.lastSyncedAt)}</dd></>)}
              {managing.notes && (<><dt>Internal note</dt><dd className="wa-pl-note">{managing.notes}</dd></>)}
            </dl>

            {manageError && <div className="wa-rr-notice is-error" role="alert">{manageError}</div>}

            {isOpen(managing.status) && (
              <div className="wa-pl-manage-actions">
                <button type="button" className="wa-bc-act" disabled={!!busy || !managing.customerEmail} title={managing.customerEmail ? '' : 'No email address on this link'} onClick={() => act('email', () => resendPaymentLinkApi(managing.id, 'email'), managing.testMode ? 'Test mode: nothing was sent' : 'Email sent again')}>
                  {busy === 'email' ? 'Sending…' : 'Resend email'}
                </button>
                <button type="button" className="wa-bc-act" disabled={!!busy || !managing.customerPhone} title={managing.customerPhone ? '' : 'No phone number on this link'} onClick={() => act('sms', () => resendPaymentLinkApi(managing.id, 'sms'), managing.testMode ? 'Test mode: nothing was sent' : 'SMS sent again')}>
                  {busy === 'sms' ? 'Sending…' : 'Resend SMS'}
                </button>
                <button type="button" className="wa-bc-act" disabled={!!busy} onClick={() => act('refresh', () => refreshPaymentLinkApi(managing.id), 'Status checked')}>
                  {busy === 'refresh' ? 'Checking…' : 'Check status'}
                </button>
                {!confirmCancel ? (
                  <button type="button" className="wa-bc-act is-danger" disabled={!!busy} onClick={() => setConfirmCancel(true)}>Cancel link</button>
                ) : (
                  <span className="wa-pl-confirm">
                    Cancel this link? The customer can no longer pay with it.
                    <button type="button" className="wa-bc-act is-danger" disabled={!!busy} onClick={() => act('cancel', () => cancelPaymentLinkApi(managing.id), 'Link cancelled')}>
                      {busy === 'cancel' ? 'Cancelling…' : 'Yes, cancel it'}
                    </button>
                    <button type="button" className="wa-bc-act" disabled={!!busy} onClick={() => setConfirmCancel(false)}>Keep it</button>
                  </span>
                )}
              </div>
            )}
            {!isOpen(managing.status) && managing.provider === 'razorpay' && (
              <div className="wa-pl-manage-actions">
                <button type="button" className="wa-bc-act" disabled={!!busy} onClick={() => act('refresh', () => refreshPaymentLinkApi(managing.id), 'Status checked')}>
                  {busy === 'refresh' ? 'Checking…' : 'Check status'}
                </button>
              </div>
            )}

            {managing.testMode && isOpen(managing.status) && (
              <div className="wa-pl-testpay">
                <strong>Try it (test mode)</strong>
                <span>Behave as if the customer paid{managing.acceptPartial ? ' (enter an amount for a part payment)' : ''}.</span>
                <div>
                  {managing.acceptPartial && (
                    <input className="form-input sm" inputMode="decimal" placeholder={`Up to ${rupees(managing.amount - managing.amountPaid)}`} value={testAmount} onChange={e => setTestAmount(e.target.value)} aria-label="Test payment amount in rupees" />
                  )}
                  <button type="button" className="wa-bc-act is-primary" disabled={!!busy} onClick={() => act('testpay', () => testPayPaymentLinkApi(managing.id, testAmount.trim() || undefined), 'Test payment recorded')}>
                    {busy === 'testpay' ? 'Saving…' : 'Mark as paid (test)'}
                  </button>
                </div>
              </div>
            )}

            <div className="wa-cs-history">
              <h4>History</h4>
              {managing.events.length === 0 ? (
                <p className="wa-rr-empty">Loading…</p>
              ) : (
                <ol>
                  {managing.events.map(ev => (
                    <li key={ev.id}>
                      <div className="wa-cs-feed-line">
                        <strong>{EVENT_LABEL[ev.type] || ev.type}</strong>
                        <span className="wa-cs-feed-when">{dt(ev.createdAt)}</span>
                      </div>
                      <div className="wa-cs-history-by">
                        {[ev.byName, SOURCE_LABEL[ev.source]].filter(Boolean).join(' · ')}
                        {typeof ev.detail?.amountPaid === 'number' && ev.detail.amountPaid > 0 && ev.type !== 'created' ?` · ${rupees(ev.detail.amountPaid)} paid so far` : ''}
                        {ev.detail?.paymentId ? ` · ${ev.detail.paymentId}` : ''}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
