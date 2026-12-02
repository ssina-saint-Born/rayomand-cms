# Rayomand CMS — Capability Parity & Identity Cleanup Roadmap

**Audience:** the implementing AI agent.
**Repository:** `wordpress-clone` (the folder name is a historical artifact only — this is Rayomand CMS: Next.js 14 App Router, PostgreSQL, bilingual EN/FA).
**Objective:** (A) bring the CMS to feature parity with the platform frontend for accounts, orders, support tickets, referral, notifications, Telegram identity and online payment; (B) then remove every remaining WordPress / WooCommerce / Drupal / Polylang / Noma name, address, route, cookie and code identifier and replace it with Rayomand-native naming — without breaking a single internal wire.

## Delivery status — 2026-11-29

Phases 1–8 and the Drupal-inspired modeling layers (workflow/moderation, Views, configuration/cache, layouts/media/access) are implemented, with hardening migrations through v30. Final verification is green: TypeScript typecheck; production build with 74/74 static pages; 113 static modeling/security tests (112 passed, 1 PostgreSQL-dependent skip); 6/6 isolated PostgreSQL integration tests; 41/41 deployment/runtime-environment tests, including all three Compose configurations; 10/10 shared mobile tests; shell syntax checks; and a complete localization audit of 1,711 referenced literal keys against 2,400 Persian dictionary entries with zero missing keys. The dynamic admin-navigation audit covers 69 labels with zero missing translations.

Final isolated production acceptance also passed against a disposable PostgreSQL 17 container: setup/session, CMS and translations, products/downloads, mail failure behavior, cart/coupon/checkout/refund, roles, referrals, tickets, notifications and contact. Browser verification covered all 51 Studio screens, real PostgreSQL editor writes, webmail, support, cart/checkout/download, bilingual English/Persian, RTL mobile layouts and zero runtime exceptions. Live modeling checks proved public Views caching and invalidation, authenticated no-store authorization, private media delivery/invalidation, product View invalidation, and configuration sync protection for in-use workflow states. The main database was not modified, no `ry_test_%` databases remained, and only the temporary QA container was removed. Live Zarinpal/Telegram checks with operator-supplied credentials and git commit/push remain intentionally open; no commit or push is performed without the owner's request. The phase descriptions below are retained as the implementation contract; §1 is the historical pre-implementation baseline, not the current feature status.

---

## 0. How to use this document

1. Read this whole file before writing code.
2. Execute phases in order. Phases 1–7 add capability. Phase 8 is the rename. Phase 9 is proof.
3. Never skip Phase 0. It produces the baseline the later phases are verified against.
4. Each phase ends with a **Gate**. Do not start the next phase until the gate passes.
5. Every code change must respect the conventions in §0.3. Inventing a second pattern is a defect.

### 0.1 Mandatory pre-work (Phase 0)

Read before changing anything:

- `README.md`, `FRONTEND-INTEGRATION.md`, `DEPLOY.md`
- `lib/db.ts` (bootstrap + numbered migrations), `lib/api.ts`, `lib/auth.ts`, `lib/types.ts`, `lib/options.ts`
- `lib/shop/*` in full — `orders.ts`, `cart.ts`, `products.ts`, `cartKey.ts`, `schema.ts`, `people.ts`, `downloads.ts` are the commerce core
- `lib/notifications.ts`, `lib/devices.ts`, `lib/mail.ts`, `lib/access/*`
- `app/api/storefront/*`, `app/api/commerce/*`, `app/api/mobile/*`, `app/api/access/*`, `app/api/auth/*`
- `components/admin/AdminFrame.tsx` (navigation + role ranks), `components/shop/MyAccount.tsx`

Produce a written inventory (file → route → table → purpose) and keep it. It is the diff baseline for Phase 8.

### 0.2 Baseline commands (run before any change; save the output)

```bash
npm ci
npm run build                  # must be green before you start
npm run test:seo               # seo-smoke.mjs
npm run test:sms               # sms-smoke.mjs
npm run test:access            # scripts/access-smoke.mjs
npm run test:access:checkout   # scripts/access-checkout.mjs
npm run test:access:otp        # scripts/access-otp.mjs
npm run test:commerce             # commerce-smoke.mjs (test:woo remains a one-release alias)
node browser-smoke.mjs
npm run test:deploy            # scripts/deploy-config.test.mjs
```

The commerce and SMS harnesses create throwaway databases (`ry_test_*` / `rayomand_sms_*`) from a local `DATABASE_URL`. The access, checkout, Telegram and referral scripts connect directly to the configured database and must be pointed at an explicit disposable QA database. The browser suite requires its own disposable QA server. Never run direct-database scripts against the operator's main database.

### 0.3 Non-negotiable conventions

| Concern | Canonical mechanism |
| --- | --- |
| Response envelope | `ok(data, status?)` / `fail(message, status?)` from `lib/api.ts`. Success = bare data, no wrapper. Error = object with `error`, `message_key`, `code`. |
| Auth guard | `auth(minRole)` from `lib/api.ts`; `currentUser()` from `lib/auth.ts` for optional auth. Never re-implement session parsing. |
| Roles | `administrator > editor > author > contributor > subscriber > customer` (`lib/types.ts`, `ROLE_RANK`). |
| DB access | `getDb().one/many/execute`, `withTransaction()` from `lib/db.ts`. Parameterised SQL only. |
| Schema changes | Append a new numbered block to the bootstrap chain in `lib/db.ts` (currently v1…v30). Never edit a shipped migration. |
| Money | `NUMERIC(18,4)` in SQL, JS numbers in JSON, `round2()` from `lib/shop/core.ts`. |
| Flags | integer `0`/`1` in DB; normalise with `Boolean()` when projecting. |
| Notifications | `emitNotification()` from `lib/notifications.ts`. Never insert into `notifications` directly. |
| Email | `deliverEmail()` from `lib/mail.ts` (re-exported as `sendEmail` in `lib/shop/people.ts`). Never call SMTP directly. |
| SMS | the existing `lib/shop/sms*.ts` pipeline. Never bypass the archive. |
| Backend i18n | user-facing strings go through `tr()` on the client and have an entry in `lib/messages-fa.ts` (English source string is the key). |
| Studio UI | page under `app/studio/**` delegating to a component in `components/**`; nav entry in `AdminFrame.tsx` with the correct `min` rank. |
| Storefront API | under `app/api/storefront/**`, same-origin only, no CORS header. Public content API under `app/api/public/**` keeps `Access-Control-Allow-Origin: *`. |

---

## 1. Pre-implementation audit — historical baseline

The table below records what existed before this roadmap was implemented. It is retained as the diff baseline; the delivery status at the top of this file is authoritative.

| Capability | Status today | Evidence |
| --- | --- | --- |
| Customer accounts (register/login/session) | **Exists** | `users`, `sessions`, `rm_session` cookie (`lib/auth.ts`), scrypt (`lib/password.ts`), `/api/auth/*`, `/auth/sign-in` |
| Password reset / OTP login / blocked identifiers | **Exists** | `access_otp`, `access_blocks`, `access_password_resets`, `/api/access/auth/forgot/*`, `/api/access/login/*` |
| Customer profile (billing/shipping) | **Exists** | `customer_profiles`, `/api/storefront/account` GET/PUT |
| Order history (customer) | **Exists** | `orders`, `customerOrders()`, `/api/storefront/orders`, `/api/storefront/orders/[id]` (access token + ownership check) |
| Coupons (definition + cart validation) | **Exists** | `coupons` table, `validateCoupon`/`couponDiscount` in `lib/shop/cart.ts`, `usage_count` increment in `orders.ts` |
| Coupons (customer-facing "my coupons") | **Missing** | no route returns coupons to a customer |
| Support tickets | **Missing** | no table, no route, no UI |
| Notifications (feed) | **Partial** | table + `lib/notifications.ts` exist, but only `/api/mobile/notifications` is exposed; no customer web API, no studio screen, no broadcast |
| Referral / attribution | **Missing** | no code, no table; only an "External / affiliate" product-type label |
| Telegram identity | **Missing** | no initData validation, no link table |
| Online payment (Zarinpal / gateway callback) | **Missing** | `PAYMENT_METHODS` = cod/bacs/cheque only (`lib/shop/orders.ts`); no callback, no verification, `transaction_id` unused |
| Contact messages | **Missing** | no table/route/studio screen |
| Refund accounting | **Exists** | `order_refunds`, `refundOrder()` |
| Digital downloads | **Exists** | `downloads`, `download_tokens`, `download_token_files`, `/api/downloads/*` |
| Studio admin surface | **Exists** for content/commerce/downloads/access/mail/mobile | `components/admin/AdminFrame.tsx` NAV |

**Conclusion:** build from zero — support tickets, referral, Telegram identity, online payment. Complete — customer notifications, customer coupons. Add for parity — contact messages.

---

## 2. Target data model (migrations v18+)

Append to the bootstrap chain in `lib/db.ts`, following the existing `schema_migrations` guard pattern. Delivered split: v18 = support + contact, v19 = referral, v20 = payments, v21 = Telegram, v22 = Telegram replay hash, v23 = stored-value identity cleanup, v24 = Telegram replay table, v25 = scoped OTP metadata, v26 = payment/refund idempotency and coupon reservations, v27 = unsafe legacy notification cleanup, v28 = ticket read state, v29 = the contact rate-limit index and v30 = durable order-event delivery records.

### 2.1 Support tickets (v18)

```sql
CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',          -- open | pending | resolved | closed
    priority TEXT NOT NULL DEFAULT 'normal',      -- low | normal | high
    order_id INTEGER NOT NULL DEFAULT 0,          -- optional link, 0 = none
    assigned_to INTEGER NOT NULL DEFAULT 0,       -- optional staff user
    last_reply_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS ticket_messages (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    author_id INTEGER NOT NULL DEFAULT 0,          -- users.id, 0 = system
    author_role TEXT NOT NULL DEFAULT 'customer',  -- customer | support | system
    body TEXT NOT NULL,
    attachment_ids TEXT NOT NULL DEFAULT '[]',    -- media.id list, JSON
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id, id);
```

v28 stores the viewer-specific unread baseline. A detail read advances only the viewer's `last_read_message_id`; customer unread counts include later support messages and staff unread counts include later customer messages.

```sql
CREATE TABLE IF NOT EXISTS ticket_reads (
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    read_at TEXT NOT NULL,
    PRIMARY KEY (ticket_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ticket_reads_user ON ticket_reads(user_id, ticket_id);
```

Use a real message table, not a JSON blob: staff replies, unread counts and attachments need row-level queries.

### 2.2 Contact messages (v18)

```sql
CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    handled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON contact_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contact_messages_handled ON contact_messages(handled);
```

### 2.3 Referral (v19)

```sql
CREATE TABLE IF NOT EXISTS referral_codes (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS referral_attributions (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    code TEXT NOT NULL,
    referrer_user_id INTEGER NOT NULL DEFAULT 0,
    referred_user_id INTEGER NOT NULL UNIQUE,     -- one attribution per new account
    source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_referral_attr_code ON referral_attributions(code);
```

Attribution is written at registration only, inside the same transaction as `createUser`. Unknown or self codes are ignored, never fatal.

### 2.4 Payments (v20)

```sql
CREATE TABLE IF NOT EXISTS payment_attempts (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,                        -- 'mock' | 'zarinpal' | manual ids
    authority TEXT NOT NULL DEFAULT '',            -- gateway ref before payment
    ref_id TEXT NOT NULL DEFAULT '',               -- gateway ref after verification
    amount NUMERIC(18,4) NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',        -- requesting | pending | verifying | paid | failed
    request_payload TEXT NOT NULL DEFAULT '{}',    -- sanitised, never secrets
    callback_payload TEXT NOT NULL DEFAULT '{}',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    verified_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_attempts_authority
    ON payment_attempts(provider, authority) WHERE authority <> '';
CREATE INDEX IF NOT EXISTS idx_payment_attempts_order ON payment_attempts(order_id, id DESC);
```

`orders.transaction_id` and `orders.paid_at` stay authoritative; `payment_attempts` is the audit trail.

v30 adds durable post-commit payment-confirmation deliveries. Rows are queued in the payment finalization transaction, claimed with a per-order/event/channel advisory lock, and marked `sent` only after the channel succeeds. `failed` rows retry, `sending` rows older than five minutes recover, and `sent` rows never resend.

```sql
CREATE TABLE IF NOT EXISTS order_event_deliveries (
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',        -- pending | sending | sent | failed
    attempts INTEGER NOT NULL DEFAULT 0,
    claimed_at TEXT,
    completed_at TEXT,
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (order_id, event, channel)
);
```

### 2.5 Telegram (v21)

```sql
CREATE TABLE IF NOT EXISTS linked_identities (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,                        -- 'telegram'
    provider_id TEXT NOT NULL,                     -- decimal Telegram user id
    username TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (provider, provider_id)
);
CREATE INDEX IF NOT EXISTS idx_linked_identities_user ON linked_identities(user_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_auth_at TEXT;
```

Telegram-native accounts have no email/password. `users.email` and `users.password_hash` are `NOT NULL` today; the migration must relax them (`ALTER TABLE users ALTER COLUMN email DROP NOT NULL`, same for `password_hash`) and every read path must tolerate `null`. Audit `lib/users.ts`, `lib/auth.ts`, `lib/shop/people.ts`, `lib/access/users.ts`, `lib/mail.ts` before shipping.

**Gate 0.1:** migration runs on a fresh DB and on a copy of an existing DB; `npm run build` green; all smoke suites green.

---

## 3. Phase 1 — Support tickets (new)

### 3.1 Service layer: `lib/shop/tickets.ts`

Follow the shape of `lib/shop/orders.ts`. Exports:

```ts
export const TICKET_STATUSES = ["open", "pending", "resolved", "closed"] as const;
export const TICKET_PRIORITIES = ["low", "normal", "high"] as const;

export interface TicketSummary { /* id, subject, status, priority, order_id, last_reply_at, created_at, updated_at, message_count, unread } */
export interface TicketDetail extends TicketSummary { messages: TicketMessageRow[] }

export async function listTickets(q: { userId?: number; status?: string; search?: string; page?: number; perPage?: number })
export async function getTicket(id: number, viewer?: { userId: number; role: string })
export async function createTicket(input: { userId: number; subject: string; body: string; orderId?: number | string; priority?: string })
export async function addTicketMessage(input: { ticketId: number; authorId: number; authorRole: "customer" | "support" | "system"; body: string; attachmentIds?: number[] })
export async function setTicketStatus(id: number, status: string, actorId: number)
export async function assignTicket(id: number, staffId: number)
export async function unreadTicketCount(userId: number, role?: string)
```

Rules:

- `createTicket` inserts the ticket **and** the first message in one `withTransaction`, sets `last_reply_at`, and calls `emitNotification({ userId, kind: "ticket.created", title, url: "/account?ticket={id}" })` after commit.
- Validation: subject 3–200 chars, body 5–5000 chars. Throw plain `Error` like the rest of `lib/shop`; routes convert with `fail(e.message)`. An optional order number/ID must belong to the submitting customer.
- `addTicketMessage` with `authorRole = "support"` flips status `open → pending` and notifies the customer; a customer message flips `pending/resolved → open` and notifies the assignee or fans out to individual editor/administrator users. Staff events never use a customer-visible `user_id = null` broadcast.
- `getTicket` must reject a customer viewing another customer's ticket (`403`), allow staff (`editor` and above) to view any, and record the last returned message as read for the viewer. Customer unread counts track support messages; staff unread counts track customer messages.
- Adding an email notification is **optional** and must use `deliverEmail`; do not block on mail failure (see `email_warning` pattern in `app/api/storefront/checkout/route.ts`).

### 3.2 Customer API: `app/api/storefront/tickets/`

| Route | Method | Auth | Behaviour |
| --- | --- | --- | --- |
| `/api/storefront/tickets` | GET | `currentUser()` → 401 if none | list own tickets, paginated (`page`, `perPage`, `status`) |
| `/api/storefront/tickets` | POST | user | `{ subject, body, order_id? }` → 201 ticket detail |
| `/api/storefront/tickets/[id]` | GET | owner or staff | ticket detail with messages |
| `/api/storefront/tickets/[id]/reply` | POST | owner | `{ body }` → ticket detail |
| `/api/storefront/tickets/[id]/close` | POST | owner | sets `closed` → ticket detail |

Mirror the ownership + `timingSafeEqual` style already used in `app/api/storefront/orders/[id]/route.ts` where a secret is compared; here a plain `user.id === ticket.user_id` check is enough.

### 3.3 Admin API: `app/api/commerce/tickets/`

| Route | Method | Auth | Behaviour |
| --- | --- | --- | --- |
| `/api/commerce/tickets` | GET | `auth("editor")` | filter by `status`, `search`, `priority`, paginate |
| `/api/commerce/tickets/[id]` | GET | `auth("editor")` | full detail |
| `/api/commerce/tickets/[id]/reply` | POST | `auth("editor")` | `{ body, close? }`, author = staff user |
| `/api/commerce/tickets/[id]` | PATCH | `auth("editor")` | `{ status?, assigned_to?, priority? }` |

### 3.4 Studio UI

- `app/studio/support/page.tsx` → `components/shop/admin/SupportInbox.tsx`.
- Two-pane layout: list (status filter tabs, search, unread badge) + conversation thread with reply box and status controls.
- Add to `AdminFrame.tsx` NAV after `Commerce`: `{ label: "Support", href: "/studio/support", icon: "comment", min: 4 }`.
- Add `tr()` strings + `lib/messages-fa.ts` entries for every new label.
- Add a "Support" card to `components/shop/admin/ShopHome.tsx` with open-ticket count.

### 3.5 Customer-facing UI (CMS storefront)

`components/shop/MyAccount.tsx` gains a `Tickets` tab: list, open-ticket form, thread view, reply, close. It reads `/api/storefront/tickets`.

**Gate 1:** create → reply (both sides) → close works end-to-end on a throwaway DB; unread counts correct; a second customer cannot read the first's ticket; all smoke suites still green. `commerce-smoke.mjs` carries this flow.

---

## 4. Phase 2 — Customer notifications (complete)

### 4.1 New customer API: `app/api/storefront/notifications/route.ts`

- `GET` — `currentUser()` required; returns `{ notifications, unread }` using `listNotifications({ userId })` (broadcast rows with `user_id IS NULL` already included by that function).
- `POST` — `{ ids?: number[] }`; empty list marks all read (reuse `markNotificationsRead`).
- Do **not** duplicate logic: `/api/mobile/notifications` already exists and must keep working unchanged.

### 4.2 Studio surface

- `app/studio/notifications/page.tsx` → `components/shop/admin/NotificationCenter.tsx`: compose a broadcast (`user_id = null`), view recent feed, per-user send, delete.
- New admin API `app/api/commerce/notifications/route.ts` with `auth("editor")`: `GET` recent (paginated), `POST { title, body, url?, level?, user_id? }` → `emitNotification`, `PATCH { ids? }` marks staff notifications read, `DELETE ?id={id}` removes one.
- NAV entry after `Users`: `{ label: "Notifications", href: "/studio/notifications", icon: "bell", min: 4 }`.
- Reuse the existing dedupe/SMS-critical path in `emitNotification`; never write SQL directly.

### 4.3 Event coverage

Ensure these events emit notifications (add where missing):

| Event | kind | Recipient |
| --- | --- | --- |
| Ticket created / replied (support) | `ticket.created`, `ticket.reply` | customer |
| Ticket replied (customer) | `ticket.customer_reply` | assignee or individual staff fan-out |
| Order placed | `order` | owning customer when registered, plus individual staff |
| Order status change | `order` | owning registered customer |
| Payment verified | `order.paid` | owning registered customer |
| Coupon granted to a user | `coupon.new` | future grant workflow; not emitted by the current public coupon list |
| Referral signup attributed | `referral.signup` | referrer, after registration commits |

### 4.4 Fix the current broadcast leak

`setOrderStatus` in `lib/shop/orders.ts` emits with the order's `customer_id` when non-zero. Checkout emits a separate `order` notification to the owning customer and individual staff after commit. Keep `user_id = null` only for genuine operator-composed system broadcasts.

**Gate 2:** a customer sees only their own order/ticket/payment notifications; staff events use individual staff recipients; genuine manual broadcasts still reach everyone; mobile feed unchanged; smoke suites green.

---

## 5. Phase 3 — Customer coupons (complete)

- `GET /api/storefront/coupons` (`currentUser()` required) returns active, publicly advertisable coupons: `enabled = 1`, not expired, not exhausted (`usage_limit = 0 OR usage_count < usage_limit`), and unrestricted (`product_ids = '[]' AND category_ids = '[]'`). Project: `{ code, description, discount_type, amount, minimum_amount, expiry_date, valid }`.
- Reuse `getCouponByCode`/row shape from `lib/shop/cart.ts`. `couponIsActive()` is the shared validity gate for listing and redemption; `couponIsPubliclyVisible()` adds the public-advertising scope filter. A listed coupon's `valid: true` means active, not that every cart meets its minimum, maximum or product rules; those checks run when the code is applied.
- Product/category-scoped coupons remain directly redeemable when their scope matches, but are not advertised without a per-user grant store.
- `MyAccount.tsx` gains a `Coupons` tab (read-only list + copy code). Studio already manages coupons (`/studio/commerce/coupons`).
- If per-user coupons are required later, add `coupon_grants(user_id, code, granted_at, used_at)`; do not overload `product_ids`.

**Gate 3:** expired, disabled or exhausted coupons never appear; scoped coupons are not publicly leaked; valid scoped codes still redeem directly; smoke green.

---

## 6. Phase 4 — Contact messages (parity)

- Public `POST /api/public/contact` (CORS `*`, like other public routes) with `{ name, email, subject, message }`, honeypot field, per-IP rate limit (reuse the `access_blocks`/OTP rate-limit helpers or a simple `options`-backed counter), stores into `contact_messages`, then `deliverEmail` to the configured site address best-effort.
- Admin `GET/PATCH/DELETE /api/commerce/contact-messages` with `auth("editor")`; `PATCH { handled }`.
- `app/studio/contact/page.tsx` → `components/admin/ContactInbox.tsx`; NAV entry `min: 4`.
- No customer account required.

**Gate 4:** submission rate-limits after the configured budget; admin can mark handled and delete; email failure does not lose the row.

---

## 7. Phase 5 — Referral (new)

### 7.1 Service: `lib/shop/referral.ts`

```ts
export function newReferralCode(): string            // 8 chars, Crockford-ish alphabet, no 0/O/1/I
export async function getOrCreateReferralCode(userId: number): Promise<string>
export async function getReferralSummary(userId: number): Promise<{ code; url; attributed_signups; }>
export async function attributeReferral(code: string, newUserId: number, source?: string): Promise<number | null>
export async function listReferrals(q: { page?; perPage? }): Promise<{ items; total }>   // admin
```

Rules:

- `getOrCreateReferralCode` is idempotent (`ON CONFLICT (user_id) DO NOTHING` then select) and race-safe.
- `attributeReferral` is called from `app/api/auth/register/route.ts` **inside** the same transaction that creates the user. Ignore unknown codes, self-referral (`code` owner === `newUserId`) and duplicates silently. It returns the newly attributed referrer ID; the route emits `referral.signup` after commit so a notification failure cannot roll back registration.
- The public URL uses `NEXT_PUBLIC_SITE_URL` (already used elsewhere) → `{origin}/auth/sign-in?ref={code}`; the sign-in page forwards `?ref=` into the register flow. `/api/auth/register` accepts `{username,email,password,ref?}`; `ref` is validated and ignored on failure, and is whitelisted rather than spread into the insert.

### 7.2 API

| Route | Method | Auth | Behaviour |
| --- | --- | --- | --- |
| `/api/storefront/referral` | GET | user | `{ code, url, attributed_signups }` |
| `/api/commerce/referrals` | GET | `auth("editor")` | leaderboard: user, code, signup count, joined date |

### 7.3 UI

- `MyAccount.tsx` `Referral` tab: code, copy, share URL, signup count.
- Studio: `app/studio/commerce/referrals/page.tsx` → `components/shop/admin/Referrals.tsx`; add to Commerce children in NAV.
- Persist the referral code across the sign-up flow (read `?ref=` on mount, carry it in the register payload; do not store it in a cookie).

**Gate 5:** register with a valid `?ref=` creates exactly one `referral_attributions` row and increments the referrer's count; invalid/self codes create none and never fail registration; concurrency test (two parallel registers, one code) yields no duplicate row.

---

## 8. Phase 6 — Online payment (Zarinpal) (new)

The frontend already models this (`payments/zarinpal.provider.ts` in the platform repo). Re-implement natively, do not copy code across repos.

### 8.1 Provider abstraction: `lib/shop/payments/`

```ts
// lib/shop/payments/types.ts
export interface PaymentProvider {
  id: string;                                   // 'zarinpal' | 'mock'
  request(input: { orderId: number; amount: number; currency: string; description: string; callbackUrl: string; mobile?: string; email?: string; }): Promise<{ authority: string; redirectUrl: string }>;
  verify(input: { authority: string; amount: number }): Promise<{ ok: boolean; refId?: string; code?: number; message?: string }>;
}
```

- `lib/shop/payments/zarinpal.ts` reads settings from the options store (`payment_zarinpal_merchant_id`, `payment_zarinpal_sandbox`, `payment_zarinpal_callback_base`) via new keys in `lib/shop/schema.ts` `SHOP_DEFAULTS`. Never read `process.env` for merchant credentials — settings belong to the operator UI.
- `lib/shop/payments/mock.ts` for local/dev: returns a redirect to an internal confirm page and verifies trivially. Must be unselectable in production (guard on `NODE_ENV`).
- `getProvider(id)` factory in `lib/shop/payments/index.ts`.

### 8.2 Flow

1. `POST /api/storefront/payments/start` (user or guest with order access token) → `{ order_id, provider? }`.
   - Load order, assert unpaid and total > 0, resolve provider (`zarinpal` if enabled, else the order's manual method).
   - Insert `payment_attempts` row (`status = 'pending'`), call `provider.request`, store `authority`, return `{ redirectUrl }`.
2. Gateway redirects the browser to `GET /api/storefront/payments/callback?Authority=...&Status=OK|NOK`.
   - Find the attempt by `authority`; on `NOK` → mark `failed`, redirect to the receipt with `payment=cancelled`.
   - On `OK` → `provider.verify`, compare `amount` with the order total (reject mismatch), then lock the attempt/order and atomically set `payment_attempts.status='paid'`, `ref_id`, `verified_at`, transition the order to `processing`, set `orders.transaction_id`, `orders.paid_at`, consume the coupon reservation and adjust stock/sales once.
   - Queue payment-confirmation email, SMS and registered-customer notification records in the same transaction. `lib/shop/order-events.ts` delivers them after commit with per-channel claims, so callback replay does not resend them and delivery failure does not change a paid order.
   - Redirect to `/purchase/receipt/{order.id}?key={access_token}&payment=ok`.
3. Idempotency: verifying the same authority twice must be a no-op returning the existing paid state (the unique index on `(provider, authority)` plus a status check). Stale authorities for an already paid/closed order are rejected.

### 8.3 Security rules

- Never trust `Status=OK` alone; always call `verify`.
- Amount comparison is mandatory (`amount` in the attempt must equal the order total at verify time).
- `callback_payload` stores the sanitised gateway response only; no secrets, no card data.
- Reject callbacks for orders that are already `processing`/`completed` without double-charging stock.
- Rate-limit `payments/start` per order.

### 8.4 Settings UI

Extend `components/shop/admin/ShopSettings.tsx` payments section with a Zarinpal block (enable toggle, merchant id, sandbox toggle, callback base URL, test-connection button). Add `tr()` keys. Update `README.md`/`DEPLOY.md` "Payment reality" wording: online gateway now exists when enabled; manual methods remain.

**Gate 6:** sandbox request → redirect → callback with `OK` → order becomes `processing`, stock decrements once, customer notification plus confirmation email/SMS are delivered once, receipt reachable by access token; `NOK` leaves order unpaid; replaying the callback is idempotent; manual cod/bacs/cheque paths unchanged.

---

## 9. Phase 7 — Telegram identity (new)

### 9.1 Validation: `lib/access/telegram.ts`

- `validateInitData(initData: string, botToken: string)` — HMAC-SHA256 per Telegram spec: secret = `HMAC_SHA256("WebAppData", botToken)`, then `HMAC_SHA256(secret, dataCheckString)`; compare `hash`; enforce `auth_date` freshness (e.g. 24h). Return the parsed user or throw.
- Bot token comes from settings (`access_general_telegram_bot_token` or a new `messengers.telegram_bot_token`), never from the request.
- Reuse `lib/access/jwt.ts` conventions for any handoff token; do not invent a second signing scheme.

### 9.2 API

| Route | Method | Behaviour |
| --- | --- | --- |
| `/api/auth/telegram` | POST | `{ initData }` → validate; find `linked_identities` by `(telegram, provider_id)`; if found, create session for that user; else create a Telegram-native user (no email/password) + link row in one transaction, then session. Returns `{ user }` + `setSessionCookie`. |
| `/api/access/account/telegram/link` | POST (user) | `{ initData }` → link the identity to the current user; reject if already linked elsewhere (`409`). |
| `/api/access/account/telegram` | DELETE (user) | unlink (keep at least one login method; refuse if the account has no password/email) |

### 9.3 Rules

- Error codes must map to the platform's `TELEGRAM_*` semantics (invalid / expired / already linked / not found) even though the CMS uses `{error, message_key, code}`; add `message_key` constants and `lib/messages-fa.ts` entries.
- A Telegram-native user has `email = NULL`, `password_hash = NULL`. Decorate `currentUser()`/`AuthUser` projection so downstream code never assumes a non-null email (audit every `user.email` usage in `lib/shop/people.ts`, `lib/shop/orders.ts` receiving mail, `lib/access/export-users.ts`).
- `MyAccount.tsx` "Account details" tab shows the linked Telegram username and a link/unlink control.
- Studio `components/admin/UsersManager.tsx` shows linked identities per user.

**Gate 7:** valid initData logs in / creates an account; tampered hash, stale `auth_date` and replayed link are all rejected with the right code; a user with only Telegram login cannot unlink; smoke green plus a new `scripts/access-telegram-smoke.mjs`.

---

## 10. Phase 8 — Identity cleanup (remove non-Rayomand names)

This phase runs only after Gates 1–7 pass. It is the part the owner asked for explicitly: every remaining WordPress / WooCommerce / Drupal / Polylang-Pro / Noma name, address, route, cookie and code identifier becomes Rayomand-native, and nothing breaks.

### 10.1 The complete rename map (verified by scanning the current tree)

| # | Current name | Location(s) | New Rayomand name | Risk |
| --- | --- | --- | --- | --- |
| 1 | `wc_cart` cookie | `lib/shop/cartKey.ts`; `FRONTEND-INTEGRATION.md` (×4) | `ry_cart` | Live cookie — active guest carts would detach. Add a one-time read fallback: read `wc_cart` if `ry_cart` absent, copy to `ry_cart`, then proceed. Keep the fallback for one release, then delete. |
| 2 | `woo-smoke.mjs` | repo root; `package.json` `test:woo` | `commerce-smoke.mjs`; `test:commerce` | Every internal `woo(...)` helper call stays internal; only the file name + script key change. Keep a `test:woo` alias for one release. |
| 3 | `bot.woocommerce.ir` | `lib/shop/sms-events.ts` (historical comment + URL) | Operator setting `super_admin_bot_url`, default empty | **External third-party endpoint.** The unset branch is skipped. Do not silently invent a live host. |
| 4 | `wordpress.sqlite` / `data/` sqlite files | `data/` on disk; no code reads a `wordpress.sqlite` path (verified) | Delete the stale files; runtime uses PostgreSQL only | Data files, not code. Confirm no `.env` references before deleting; move to `data/_legacy/` if unsure. |
| 5 | `twentytwentyfive/four/three` theme slugs | `lib/theme/builtin.ts`, `lib/options.ts`, `lib/theme/resolve.ts`, `lib/theme/store.ts`, `FRONTEND-INTEGRATION.md` | `meadow` / `sandstone` / `evening` (the human names already in the same file) | Stored in `options.theme` and `theme_packs`. Migration rewrites stored values; old slugs remain permanent resolver aliases. |
| 6 | `Polylang` / `Polylang Pro` in comments & docs | ~30 code comments (`lib/i18n-server.ts`, `lib/languages.ts`, `lib/slug-translations.ts`, `lib/machine-translation.ts`, `lib/translations.ts`, `components/admin/*`, `middleware.ts`, `lib/db.ts`) + `FRONTEND-INTEGRATION.md` | "Rayomand multilingual core" / "language routes" / "translated slugs" (describe the behaviour, not the competitor) | Comments only — no runtime effect, but they are the identity the owner objects to. |
| 7 | `Polylang`-named option/feature terms: `force_lang`, `translate-slugs`, `locale-fallback`, `Strings translations` (as prose) | option key `force_lang` in `lib/options.ts`, `app/api/content/settings/route.ts`, `components/admin/LanguagesManager.tsx`, `MultilingualWizard.tsx` | Keep DB key `force_lang` (it is a stored setting; renaming it needs a data migration and buys little). Rename human-facing labels and comments to "URL language mode" etc. | Prose/labels only. Do **not** rename the stored option key unless you also migrate `options` rows — listed here as a deliberate non-change. |
| 8 | `noma-*` CSS classes + `noma` DB state vars | `app/globals.css` (~150 `.noma-*`), ~351 occurrences across `components/admin/*`, `lib/db.ts` (`nomaPool`, `nomaMigration`, `nomaTransaction`) | `ry-*` for CSS, `ryPool/ryMigration/ryTransaction` for the DB state object | **High-touch.** CSS: mechanical rename is safe because classes are internal (no external theme depends on `noma-`); still grep the whole tree, including `vendor/` and `mobile/`, for `noma-` before and after. DB vars are module-local (`lib/db.ts` only) — safe. |
| 9 | `Ported from … / Mirrors … Polylang / Modeled on Polylang` provenance comments | `lib/access/checkout-registration.ts`, `firewall.ts`, `identifier.ts`, `ip.ts`, `jwt.ts`, `messages.ts`, `mobile.ts`, `number.ts`, `otp.ts`, `settings.ts`, `users.ts` | Reword to describe the behaviour ("rate-limited OTP issuance", "Iranian mobile normalisation") without naming the source product | Comments only. Keep the *behaviour* descriptions; drop the brand names. |
| 10 | Competitor comparison in `README.md` | `README.md` introduction | Positive Rayomand identity statement | Docs only; the comparison sentence has been removed. |
| 11 | Workspace folder name `wordpress-clone` | repository root path | Out of scope for the agent (renaming the checkout dir breaks absolute paths in `.env`, Docker volumes, CI). Document the recommended new name (`rayomand-cms`) for the owner to apply manually. | Do **not** rename the directory as part of code changes. |
| 12 | `Removed URL conventions` list in `FRONTEND-INTEGRATION.md` mentioning `/api/wp/v2`, `/api/wc/v3`, `/api/wc/store` | `FRONTEND-INTEGRATION.md` §3.3, `commerce-smoke.mjs` negative-route assertions | Keep the negative assertions (they prove old paths 404); leave the doc list as a "must not exist" contract | The negative routes are intentional *guards*; keep them, they are not wiring. |

### 10.2 Rename procedure (order matters)

1. **Snapshot.** `git tag pre-identity-cleanup` and copy `DATABASE_URL` DB. This is the rollback point.
2. **Code identifiers first, data second.** For each row above, change code, run `npm run build`, then write a data migration for any stored value (`options.theme`, cookie fallback).
3. **Cookie (#1):** add the read-fallback shim, deploy, wait one cookie lifetime (30 days is long — shorten the shim to "read old if new absent" and write new immediately; that is enough, no 30-day wait needed because guests get a new key on first request).
4. **Theme slugs (#5):** add alias resolution (`builtinSpec`/`getPack` accept old slug → new slug), rewrite `options.theme` in a migration, then keep the alias forever or drop after verifying no stored pack references the old slug.
5. **CSS (#8):** rename `.noma-* → .ry-*` with a project-wide find/replace, then `grep -rn "noma-" .` (excluding `node_modules`, `.next`, `dist`, `build`) must return zero. Rebuild and run `browser-smoke.mjs` — visual classes are the main breakage risk.
6. **DB state vars (#8):** `lib/db.ts` only; `nomaPool → ryPool` etc.; the file is the single owner, so no cross-file risk.
7. **External bot URL (#3):** replace the literal with a setting read + empty default; leave a comment that the operator configures it. Never hard-code a replacement host.
8. **Comments/docs (#6, #9, #10):** batch reword; no build impact; verify with `grep -rni "polylang\|wordpress\|woocommerce\|drupal\|prestashop\|noma"` outside the allowed exceptions (see §10.3).

### 10.3 Allowed exceptions (must NOT be renamed)

- Negative-route guard lists that prove old public paths return 404 (`FRONTEND-INTEGRATION.md` §3.3, `commerce-smoke.mjs`).
- The stored option key `force_lang` (data migration cost > benefit; rename only labels).
- Stored-value migration sources and compatibility keys that must remain readable (`wc_cart`, `woo_settings`, the stored `pwsms` SMS gateway key); user-facing labels and newly written values use Rayomand naming.
- The repository folder name (owner action, not agent action).
- Historical git messages / this roadmap file itself.
- Comments that explicitly document *why* a guard exists (e.g. "must not reintroduce `/api/wc/v3`").

Everything else — every user-visible label, every cookie, every route, every CSS class, every internal identifier, every doc sentence that names a competitor product as the origin — is renamed.

### 10.4 Wire-integrity verification (this is the owner's final requirement)

After the mechanical rename, prove nothing is disconnected. Run, in order, and require all green:

1. `grep -rn "noma-" app components lib mobile vendor --include=*.ts --include=*.tsx --include=*.css` → **0 hits** (excluding `build/`).
2. `grep -rni "wc_cart" . --exclude-dir=node_modules --exclude-dir=.next` → **0 hits** except the intentional cookie-fallback shim, which must be removed after one release.
3. `grep -rni "bot.woocommerce" . --exclude-dir=node_modules` → **0 hits** (setting-driven now).
4. `grep -rn "twentytwenty" . --exclude-dir=node_modules --exclude-dir=.next --exclude-dir=build` → **0 hits** except the alias resolver.
5. `npm run build` → green.
6. Full smoke matrix (`test:seo`, `test:sms`, `test:access`, `test:access:checkout`, `test:access:otp`, `test:access:telegram`, `test:referral`, `test:commerce`, `browser-smoke.mjs`, `test:deploy`) → all green.
7. End-to-end manual walk on a throwaway DB: register → browse catalog → add to cart (guest cookie `ry_cart` created) → apply coupon → checkout → (payment sandbox) → receipt → account orders → open ticket → reply → close → referral code visible → notifications received → Telegram link (if configured).
8. Studio walk: every NAV item loads; support inbox, notification center, contact inbox, referrals, coupons, settings, payments all render and mutate.
9. Mobile app (`api/mobile/*`) still boots: `/api/mobile/bootstrap` returns 200 and the notification feed works (proves the rename did not touch mobile wiring).
10. `FRONTEND-INTEGRATION.md` updated to reflect the new cookie (`ry_cart`), new theme slugs, and the new capabilities (tickets/referral/payments/telegram/contact), with the negative-route guard list preserved.

**Gate 8 (final):** all ten checks pass on both a fresh DB and a migrated copy of pre-change data.

---

## 11. Phase 9 — Delivery checklist (what "done" means)

- [x] Migrations v18–v30 present, idempotent, run on fresh + existing DB.
- [x] `lib/shop/tickets.ts`, `referral.ts`, `payments/*`, `lib/access/telegram.ts` implemented to the contracts in this file.
- [x] Customer routes: tickets (5), notifications (2), coupons (1), referral (1), payments (2).
- [x] Admin routes: tickets (4), notifications (4 methods), contact-messages (3), referrals (1).
- [x] Studio pages: support, notifications, contact, referrals wired into NAV with correct ranks.
- [x] `MyAccount.tsx` tabs: Tickets, Coupons, Referral, Telegram link.
- [x] Zarinpal + mock providers behind settings; manual methods untouched.
- [x] Every new user-facing string has a `lib/messages-fa.ts` entry.
- [x] Rename map §10.1 fully applied; §10.3 exceptions intact.
- [x] §10.4 local wire-integrity matrix green on fresh and migrated disposable databases; external live-provider gates remain open below.
- [x] `FRONTEND-INTEGRATION.md`, `README.md`, `DEPLOY.md` updated (new capabilities + new names, negative-route guards preserved).
- [x] No secrets in code, logs, `payment_attempts`, or `email_log`.
- [ ] Git history: one commit per phase, each message stating the gate it passed.
- [ ] Live Zarinpal sandbox and Telegram WebApp verification with operator-supplied credentials.

---

## 12. Appendix A — Event → notification → email/SMS matrix

| Trigger | Notification kind | Recipient | Email | SMS |
| --- | --- | --- | --- | --- |
| Ticket created | `ticket.created` | customer | optional | no |
| Support reply | `ticket.reply` | customer | optional | no |
| Customer reply | `ticket.customer_reply` | staff/assignee | no | no |
| Order placed | `order` | owning customer when registered + individual staff | yes (billing email) | existing pipeline |
| Order status change | `order` | owning registered customer | optional | existing |
| Payment verified | `order.paid` | owning registered customer | yes, durable per-order delivery | existing pipeline, durable per-order delivery |
| Coupon granted | `coupon.new` | future per-user grant workflow | no | no |
| Referral signup | `referral.signup` | referrer | no | no |
| Contact form | none | staff | yes (to site address) | no |

## 13. Appendix B — API surface added by this roadmap

```
GET  /api/storefront/tickets
POST /api/storefront/tickets
GET  /api/storefront/tickets/[id]
POST /api/storefront/tickets/[id]/reply
POST /api/storefront/tickets/[id]/close

GET  /api/storefront/notifications
POST /api/storefront/notifications

GET  /api/storefront/coupons
GET  /api/storefront/referral

POST /api/storefront/payments/start
GET  /api/storefront/payments/callback

GET  /api/commerce/tickets
GET  /api/commerce/tickets/[id]
POST /api/commerce/tickets/[id]/reply
PATCH /api/commerce/tickets/[id]

GET  /api/commerce/notifications
POST /api/commerce/notifications
PATCH /api/commerce/notifications
DELETE /api/commerce/notifications

GET  /api/commerce/contact-messages
PATCH /api/commerce/contact-messages
DELETE /api/commerce/contact-messages

GET  /api/commerce/referrals

POST /api/public/contact

POST /api/auth/telegram
POST /api/access/account/telegram/link
DELETE /api/access/account/telegram
```

## 14. Appendix C — Glossary of Rayomand-native naming to use

| Instead of | Use |
| --- | --- |
| WordPress / WooCommerce | Rayomand Core / Rayomand Commerce |
| Polylang / Polylang Pro features | Rayomand multilingual core |
| `wc_cart` | `ry_cart` |
| `noma-*` | `ry-*` |
| `twentytwentyfive/four/three` | `meadow` / `sandstone` / `evening` |
| "Ported from" / "Mirrors Polylang" | a plain description of the behaviour |

---

*End of roadmap. Phases 1–8 and the native modeling layers are implemented. Typecheck, production build, static/regression, isolated PostgreSQL integration, deployment/runtime, shared mobile, localization and full production commerce/browser verification are green. The main database was not modified and the temporary QA environment was removed. Live provider checks require operator-supplied credentials, and git history remains owner-authorized.*
