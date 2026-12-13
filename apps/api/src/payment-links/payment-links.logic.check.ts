// Run with: npx tsx src/payment-links/payment-links.logic.check.ts
import assert from 'node:assert/strict';
import { createHmac } from 'crypto';
import {
  formatPaise,
  mapProviderStatus,
  nextState,
  normalisePhone,
  rupeesToPaise,
  validateCreateInput,
  verifyRazorpaySignature,
} from './payment-links.logic';

// ---- amounts
assert.equal(rupeesToPaise(1500), 150000);
assert.equal(rupeesToPaise('1,499.50'), 149950);
assert.equal(rupeesToPaise('₹ 10'), 1000);
assert.equal(rupeesToPaise(0.1 + 0.2), 30); // float noise is fine
assert.ok(Number.isNaN(rupeesToPaise('12.345')));
assert.ok(Number.isNaN(rupeesToPaise('abc')));
assert.equal(formatPaise(149950), '₹1,499.50');
assert.equal(formatPaise(10000000), '₹1,00,000');

// ---- phones
assert.equal(normalisePhone('98765 43210'), '+919876543210');
assert.equal(normalisePhone('09876543210'), '+919876543210');
assert.equal(normalisePhone('919876543210'), '+919876543210');
assert.equal(normalisePhone('+91 98765-43210'), '+919876543210');
assert.equal(normalisePhone('+1 (415) 555-2671'), '+14155552671');
assert.equal(normalisePhone(''), null);
assert.equal(normalisePhone(undefined), null);
assert.equal(normalisePhone('12345'), 'invalid');
assert.equal(normalisePhone('call me'), 'invalid');

// ---- statuses
assert.equal(mapProviderStatus('partially_paid'), 'PARTIALLY_PAID');
assert.equal(mapProviderStatus('paid'), 'PAID');
assert.equal(mapProviderStatus('issued'), null);

// ---- validation
const now = Date.parse('2026-12-13T10:00:00Z');
const ok = validateCreateInput(
  { amount: '2500', description: '  Season pass ', customerPhone: '9876543210', customerEmail: 'A@B.COM', notifySms: true, notifyEmail: true, expiresAt: '2026-12-20T10:00:00Z' },
  now,
);
assert.ok('value' in ok);
if ('value' in ok) {
  assert.equal(ok.value.amount, 250000);
  assert.equal(ok.value.description, 'Season pass');
  assert.equal(ok.value.customerPhone, '+919876543210');
  assert.equal(ok.value.customerEmail, 'a@b.com');
  assert.equal(ok.value.acceptPartial, false);
}
const err = (i: Parameters<typeof validateCreateInput>[0]) => {
  const r = validateCreateInput(i, now);
  return 'error' in r ? r.error : '';
};
assert.match(err({ amount: 0, description: 'x' }), /amount/);
assert.match(err({ amount: 0.5, description: 'x' }), /₹1/);
assert.match(err({ amount: 20_00_000, description: 'x' }), /extra zeros/);
assert.match(err({ amount: 10, description: '  ' }), /description/);
assert.match(err({ amount: 10, description: 'x', notifySms: true }), /phone number/);
assert.match(err({ amount: 10, description: 'x', notifyEmail: true }), /email/);
assert.match(err({ amount: 10, description: 'x', customerEmail: 'nope' }), /email/);
assert.match(err({ amount: 10, description: 'x', expiresAt: '2026-12-13T10:10:00Z' }), /15 minutes/);
assert.match(err({ amount: 10, description: 'x', expiresAt: 'soon' }), /valid date/);
assert.ok('value' in validateCreateInput({ amount: 10, description: 'x', expiresAt: '' }, now)); // no expiry

// ---- webhook signature
const secret = 'whsec_test';
const raw = Buffer.from('{"event":"payment_link.paid","payload":{}}');
const sig = createHmac('sha256', secret).update(raw).digest('hex');
assert.equal(verifyRazorpaySignature(raw, sig, secret), true);
assert.equal(verifyRazorpaySignature(raw, sig.toUpperCase(), secret), true);
assert.equal(verifyRazorpaySignature(Buffer.from(raw.toString() + ' '), sig, secret), false); // body changed
assert.equal(verifyRazorpaySignature(raw, sig, 'other'), false);
assert.equal(verifyRazorpaySignature(raw, 'abc', secret), false);
assert.equal(verifyRazorpaySignature(raw, undefined, secret), false);
assert.equal(verifyRazorpaySignature(undefined, sig, secret), false);
assert.equal(verifyRazorpaySignature(raw, sig, undefined), false);

// ---- state transitions
const s = (status: any, amountPaid = 0) => ({ status, amountPaid });
assert.deepEqual(nextState(s('CREATED'), s('PAID', 500)), { status: 'PAID', amountPaid: 500, statusChanged: true, amountChanged: true });
assert.equal(nextState(s('CREATED'), s('PARTIALLY_PAID', 100)).status, 'PARTIALLY_PAID');
assert.equal(nextState(s('PARTIALLY_PAID', 100), s('CREATED', 0)).status, 'PARTIALLY_PAID'); // never backwards
assert.equal(nextState(s('PARTIALLY_PAID', 100), s('CREATED', 0)).amountPaid, 100);
assert.equal(nextState(s('PAID', 500), s('PARTIALLY_PAID', 100)).status, 'PAID'); // late webhook
assert.equal(nextState(s('PAID', 500), s('CANCELLED', 500)).status, 'PAID');
assert.equal(nextState(s('CANCELLED'), s('EXPIRED')).status, 'CANCELLED');
assert.equal(nextState(s('EXPIRED'), s('PAID', 500)).status, 'PAID'); // money received wins
assert.equal(nextState(s('PARTIALLY_PAID', 100), s('EXPIRED', 100)).status, 'EXPIRED');
const same = nextState(s('PAID', 500), s('PAID', 500)); // duplicate webhook
assert.equal(same.statusChanged || same.amountChanged, false);
assert.equal(nextState(s('CREATED'), s(null, 0)).status, 'CREATED');

console.log('payment-links.logic: all checks passed');
