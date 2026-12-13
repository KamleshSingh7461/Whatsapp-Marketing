# Payment links (Razorpay)

Staff raise a Razorpay Payment Link for an amount, Razorpay sends it to the customer by SMS and/or email (or staff copy
it into a chat), and the link's status updates by itself when the customer pays.

**Who can use it:** Support agents (`AGENT`), admins (`ADMIN`) and the super admin. Marketers and viewers do not see the
**Payment links** menu entry, and the API refuses them (403). Enforced in `apps/api/src/payment-links/payment-links.controller.ts`.

## What is where

| | |
|---|---|
| Page | Sidebar → **Payment links** (`apps/web/src/components/PaymentLinksView.tsx`) |
| Staff API | `GET/POST /api/payment-links`, `GET /api/payment-links/:id`, `POST /api/payment-links/:id/cancel`, `/resend` (`{ via: "sms" \| "email" }`), `/refresh`, `/test-payment` (test mode only) |
| Webhook | `POST /api/webhooks/razorpay` (public, signature-checked) |
| Tables | `PaymentLink`, `PaymentLinkEvent` (history of each link); staff actions also go to `AuditLogEntry` |
| Sync | Every 15 minutes, open links are re-read from Razorpay (`PAYMENT_LINKS_SYNC_MINUTES`, 0 = off) |

Amounts are stored in paise. Each link's database id is sent to Razorpay as `reference_id`, so a webhook always finds its
link, even if the Razorpay link id was never saved.

## Test mode (default)

`PAYMENT_LINKS_PROVIDER=mock` (or unset): links are only created in our database. Nothing reaches Razorpay, no SMS or
email is sent, and the link URL is a placeholder (`https://test-link.invalid/...`). The page shows a blue **Test mode**
banner, and **Manage → Mark as paid (test)** behaves as if the customer paid (all of it, or part of it when part payments
are allowed). Test links stay marked as test links after you switch to live mode.

## Going live

1. In the API's `.env` on the server:
   ```
   PAYMENT_LINKS_PROVIDER=razorpay
   RAZORPAY_KEY_ID=rzp_live_...
   RAZORPAY_KEY_SECRET=...
   RAZORPAY_WEBHOOK_SECRET=<long random string>
   ```
2. Razorpay Dashboard → **Account & Settings → Webhooks → + Add New Webhook**:
   - **Webhook URL:** `https://erp.fgsnlive.com/api/webhooks/razorpay` (the API's public address + `/api/webhooks/razorpay`)
   - **Secret:** the same value as `RAZORPAY_WEBHOOK_SECRET`
   - **Active events:** `payment_link.paid`, `payment_link.partially_paid`, `payment_link.cancelled`, `payment_link.expired`
3. Create the tables on the production database (see below), rebuild and `pm2 restart fgsn-api`.

Webhooks need a public HTTPS address: Razorpay cannot reach `localhost`. On a laptop, payments still show up through the
15-minute sync or the **Check status** button.

The webhook answers 200 to every correctly signed event, including ones it does not handle (`payment.captured`,
`order.paid`, ...), because Razorpay disables webhooks that keep failing. A missing or wrong signature gets 403. Repeated
or out-of-order deliveries are harmless: a link never moves backwards (a paid link stays paid, the amount paid only grows).

## Database

The migration `apps/api/prisma/migrations/20261213094729_payment_links/migration.sql` only creates the two new tables and
their enum. Note that the earlier migrations do not match `schema.prisma` (Invite, PaymentMethod, AutomationFlow and the
`User.isSuperAdmin` / `status` columns are in the schema but in no migration), so check how your production database is
kept in step before choosing:

- If it has a `_prisma_migrations` table that lists the earlier migrations: `cd apps/api && npx prisma migrate deploy`
- Otherwise (schema applied with `db push`): `cd apps/api && npx prisma db push` (adds only what is missing), or run the
  migration file directly with `npx prisma db execute --file prisma/migrations/20261213094729_payment_links/migration.sql --schema prisma/schema.prisma`

## Checks

`npx tsx src/payment-links/payment-links.logic.check.ts` (in `apps/api`) covers amounts, phone numbers, validation,
signature checking and status transitions.
