# Rayomand CMS — Frontend and Theme Integration Specification

**Document revision:** 2.1 · **Source snapshot reviewed:** 2026-11-27

**Audience:** an AI coding assistant or developer building a public website for the existing Rayomand CMS publishing and commerce application.

**Goal:** published articles, pages, navigation, media and store products are read from the real CMS; customer interactions use its existing authentication, cart, orders and secure-download workflows. The new website is a presentation layer, not a replacement database or a mock store.

> This document describes the native Rayomand CMS Next.js application. It is not a compatibility API for another CMS or a PHP theme specification. Where a necessary integration capability is absent, it is explicitly labeled **Requires backend change**. The document itself does not implement those changes.

## Contents

1. [Instructions to the implementing AI](#1-instructions-to-the-implementing-ai)
2. [Architecture and integration choices](#2-architecture-and-integration-choices)
3. [Public website and administration routes](#3-public-website-and-administration-routes)
4. [HTTP, authentication and localization contracts](#4-http-authentication-and-localization-contracts)
5. [Entity names, identifiers and TypeScript contracts](#5-entity-names-identifiers-and-typescript-contracts)
6. [Publishing, pages, archives, menus and media](#6-publishing-pages-archives-menus-and-media)
7. [Block content rendering](#7-block-content-rendering)
8. [Catalog, products and variations](#8-catalog-products-and-variations)
9. [Basket, coupons and checkout](#9-basket-coupons-and-checkout)
10. [Receipts, customer account and care](#10-receipts-customer-account-and-care)
11. [Digital downloads and newsletter](#11-digital-downloads-and-newsletter)
12. [Implemented integration API route reference](#12-implemented-integration-api-route-reference)
13. [PostgreSQL schema and relationships](#13-postgresql-schema-and-relationships)
14. [Adding and selecting a new theme](#14-adding-and-selecting-a-new-theme)
15. [Fresh publication, caching, SEO and UI requirements](#15-fresh-publication-caching-seo-and-ui-requirements)
16. [Explicit backend extensions and release blockers](#16-explicit-backend-extensions-and-release-blockers)
17. [Implementation examples](#17-implementation-examples)
18. [Local setup and deployment](#18-local-setup-and-deployment)
19. [Acceptance tests and AI delivery checklist](#19-acceptance-tests-and-ai-delivery-checklist)
20. [Source navigation](#20-source-navigation)

## 1. Instructions to the implementing AI

Use the following brief when handing this document to an AI:

> Build a production-oriented, responsive English/Persian public website for Rayomand CMS using the real contracts in this document. Prefer integration into the existing Next.js App Router project. Keep the CMS administration, database schema, authorization and commerce transactions intact. Implement the public routes, all supported block renderers, article/page archives, navigation, product catalog and variations, basket/coupons, manual and verified online-payment checkout, authorized receipts, customer account, support tickets, notifications, referrals, reviews and secure digital downloads. Reuse the CMS data layer on the server and its existing same-origin APIs in browser components. Do not seed production data, invent endpoints or fabricate payment success. The explicitly enabled non-production mock provider is a test flow, never a production payment or silent fallback. Do not connect a browser to PostgreSQL. Do not expose drafts, private content, customer information or download tokens. Clearly report backend changes needed to meet the security and integration requirements below. Verify the website in a browser with a dedicated test database, including English, Persian RTL, empty states and failure cases.

### 1.1 Non-negotiable rules

- Public content comes from `posts`, `terms`, `media`, `menus` and `menu_items` through the existing server functions or public API.
- Store content comes from `products` and the storefront API. Products are not records in the `posts` table.
- Never hard-code database IDs, product inventories, customer records, testimonials, orders or download URLs as live data.
- A database with no records is valid. Render intentional empty states rather than sample content.
- Visitors must never receive `DATABASE_URL`, `SETUP_TOKEN`, `MAIL_SESSION_SECRET`, `TWO_FACTOR_KEY`, `SESSION_SECRET`, SMTP credentials or session tokens through JavaScript, HTML, public configuration or analytics.
- Use the current native URL prefixes. Compatibility aliases are limited to the stored cookie/theme/settings cases called out explicitly below; legacy public/API routes in section 3.3 must remain 404.
- Preserve English API enum values and exact JSON property names, even in Persian mode.
- Do not translate author-created titles, descriptions, names, menu labels, addresses, filenames or other stored content automatically.
- Never obtain visitor-facing data by authenticating all requests as the administrator.
- Prices, stock, coupon eligibility, order ownership, download eligibility and grant consumption are server decisions.
- Do not silently replace a failed real service with mock data, a pretend mail sender or a fake payment gateway. The only mock payment is the explicitly enabled, non-production provider described in section 9.4.
- Do not execute untrusted template packages or dynamically import arbitrary files selected by a database value.

### 1.2 Implemented versus absent

| Implemented now | Not implemented as a general capability |
| --- | --- |
| Next.js publishing and commerce UI, PostgreSQL-only runtime, cookie sessions | Arbitrary PHP or plugin execution |
| Structured block arrays and block-style editor | Import of another editor's serialized comment format |
| Public content/storefront/download APIs | Compatibility REST contracts for another CMS |
| Built-in, uploaded and coded themes; hash-checked T1/T2/T3 package installation | Untrusted package execution; non-Rayomand T4 packages are rejected |
| Manual methods plus Zarinpal verified callbacks and an explicitly enabled non-production mock provider | Automatic gateway refunds or production mock charges |
| Custom SMTP transport with actual acceptance/error reporting | A mail log being proof of inbox delivery |
| English/Persian interface localization plus multilingual content, translation groups, UI strings and locale-prefixed routes | Automatic translation without a configured translation service or human review |
| Dynamic current public pages; due scheduled posts are promoted lazily on reads | A publishing webhook, automatic ISR invalidation or a standalone scheduled-publishing worker |
| Protected local download handler and file grants | Remote file fetching, object-storage signed URLs or large-file streaming/range support |
| Support tickets, customer notifications, coupons/referral summaries, contact inbox and Telegram identity | A separate public ticket-page route or an invented deployment/bot hostname |

## 2. Architecture and integration choices

### 2.1 Recommended: a theme inside the existing application

```text
Visitor browser
  ├─ GET public Next.js pages → server rendering
  │                              └─ lib/posts, lib/menus, lib/options,
  │                                 lib/shop/* → lib/db → PostgreSQL
  ├─ fetch same-origin /api/* → route handler
  │                            └─ authentication + validation + business rules
  │                               → PostgreSQL / local storage / SMTP
  └─ /uploads/* → public media assets

Content editor → /studio/* → management APIs → same PostgreSQL database
```

Use React Server Components for content and layout reads. Use client components for forms, basket updates, checkout, language switching and download dialogs. This avoids a second application needing to duplicate the CMS session or transaction behavior.

Relevant current boundaries:

- `app/(site)` owns the publishing presentation.
- `app/(shop)` owns the store presentation and supplies `StoreProvider`.
- Parentheses in these folders are Next.js route groups, not URL segments.
- `app/layout.tsx` supplies the language provider, document direction, fonts and brand metadata.
- `app/studio` and `app/api` are not theme replacement targets.
- `lib/db.ts` is server-only in architectural terms. Do not import it or a module that uses it into a `"use client"` component.
- Keep database-facing route handlers in the Node.js runtime. They are not Edge-compatible merely because the UI is Next.js.

### 2.2 Alternative: a separate frontend with a same-origin gateway

A separate React/Next.js application can be used, but it requires deliberate routing and cookie forwarding.

```text
Public origin
  /                         → frontend application
  /read/*, /collection/* ... → frontend application
  /studio/*                 → original CMS application
  /api/auth/*               → original CMS application
  /api/content/*            → original CMS application
  /api/storefront/*          → original CMS application
  /api/commerce/*            → original CMS application
  /api/downloads/*           → original CMS application
  /uploads/*                → CMS media storage
  /downloads/*              → CMS denial rule, never raw static delivery
```

**Requires infrastructure/backend work:** reverse proxy or Backend-for-Frontend (BFF), forwarding the request body, method, cookies and every upstream `Set-Cookie` header. Do not combine multiple `Set-Cookie` headers into a comma-separated string. Downloads require binary/body/header forwarding, not JSON parsing.

Key requirements:

1. The browser sees a single public origin. Relative `/api/...` URLs must reach the CMS, not the separate frontend's 404 page.
2. Forward `rm_session`, `ry_cart` and `rayomand_locale` as needed; never make the HttpOnly cookies readable to browser JavaScript. For one release only, also preserve `wc_cart` when present so the server can copy it to `ry_cart`; see section 4.2. Preserve content-language routing and, where used, `rm_content_lang`/`x-rm-content-language`.
3. Keep scheme/host information consistent. Download emails derive their origin from the CMS request URL; the proxy must make generated links point to the public origin, not an internal service address.
4. Do not expose the CMS upstream as an unrestricted proxy target. Use fixed allowlisted paths and upstream origin; never accept an arbitrary upstream URL from user input.
5. Preserve the distinction between public reads and authenticated reads. A frontend server request is not automatically authenticated just because it comes from the frontend.
6. Do not assume CORS is configured. Direct browser requests from one origin to a different CMS origin are not an existing supported authentication contract.
7. Private file paths must not be exposed by an independent static file server that bypasses the CMS middleware.

A BFF still uses CMS APIs for writes. Direct SQL writes would bypass publication rules, revisions, stock handling, cart locks, order access and download limits.

### 2.3 Data flow matrix

| UI feature | Read source | Mutation source | Persistence |
| --- | --- | --- | --- |
| Site title, selected theme, homepage configuration | Server `getSettings()` | Administrator settings API | `options` |
| Articles and pages | Server publishing functions or `/api/content/posts`, `/pages` | Contributor+ content API | `posts`, `revisions`, `term_relationships` |
| Navigation | `getMenuByLocation("primary")` or menu API | Editor+ menu API | `menus`, `menu_items` |
| Public media | Media API and `/uploads/*` | Author+ media API | `media` plus filesystem |
| Catalog | Storefront product API | Editor+ commerce product API | `products`, product taxonomies |
| Basket | Storefront cart API | Same cart API | `cart_items`, cart coupon option |
| Checkout | Basket/settings APIs | Storefront checkout API | `orders`, `order_items`, profile and coupon records |
| Receipt/account | Authorized order/account APIs | Account profile PUT | Orders, users, `customer_profiles` |
| Product reviews | Product detail response | Storefront reviews POST | `reviews`, product rating aggregates |
| Free/purchased eligible downloads | Product `state`, account download list | Download API; file GET consumes grants | `downloads`, `download_tokens`, `download_token_files` |
| Newsletter | Public storefront settings flag | Newsletter subscribe POST | `subscribers` |
| Support tickets | Storefront ticket APIs | Customer/staff ticket mutations | `tickets`, `ticket_messages`, notifications |
| Customer notifications | Storefront notification feed | Storefront read-state POST; editor broadcast/target APIs | `notifications` |
| Coupon/referral summaries | Storefront coupon/referral APIs | Registration `ref` attribution and coupon apply | `coupons`, `referral_codes`, `referral_attributions` |
| Contact inbox | Public contact POST | Studio handled/delete mutations | `contact_messages` |
| Telegram identity | Session-aware link GET | Telegram auth/link/unlink POST/DELETE | `linked_identities`, `users` |
| Online payment | Checkout-created order | Storefront payment start + provider callback | `orders`, `payment_attempts` |
| Multilingual content | Language-aware server reads and content APIs | Contributor+/administrator language/translation APIs | `languages`, translation/string/slug/service tables |

## 3. Public website and administration routes

### 3.1 Required public route map

Braces below are placeholders, not literal URL characters. Build URLs using values returned by the CMS and encode path/query components correctly.

| URL | Purpose | Identity/query | Data binding |
| --- | --- | --- | --- |
| `/` | Homepage | `page` for article archive pagination | Site settings; published posts or configured published homepage |
| `/read/{slug}` | Article or authored page | Post/page slug; current precedence is post first, page second | `posts` with `type=post` or `page` |
| `/topics/{slug}` | Article category archive | `terms.slug`, taxonomy `category`; `page` | Resolve term, then published posts by numeric category ID |
| `/labels/{slug}` | Article tag archive | Taxonomy `tag`; `page` | Resolve term, then published posts by numeric tag ID |
| `/creators/{slug}` | Author archive | `users.username`, not display name; `page` | Resolve author, then published posts by numeric author ID |
| `/search?s={text}` | Publishing search page | `s`, `page` | Current page searches published articles; content search API can search articles and pages |
| `/journal/feed` | RSS feed | No theme JSON contract | HTTP RSS; current feed contains up to 20 published articles |
| `/collection` | Catalog | Current browser initializes `search`, `category`, `tag`, `free`; use storefront queries for filtering/sorting/pagination | Published, non-hidden catalog products |
| `/collection/items/{slug}` | Product detail | Product slug; API accepts ID or slug | Product, offer state, reviews, related items |
| `/basket` | Basket | HttpOnly cart cookie | Storefront cart API |
| `/purchase` | Checkout | Cart cookie, optional session | Settings, cart, customer profile, checkout POST |
| `/purchase/receipt/{id}?key={access_token}` | Receipt | Numeric database order ID; bearer access key for guest | Authorized storefront order GET |
| `/account` | Customer account | Session cookie | Storefront account API |
| `/auth/sign-in` | Shared authentication page | `?ref={code}` is forwarded into registration | Auth API; current successful submit navigates to `/studio` |
| `/payments/mock?authority={authority}` | Development-only mock payment confirmation | Returned mock authority; non-production only | Mock provider callback; never a real charge |
| `/files/access?token={token}` | Emailed download landing page | Bearer download token | Download token metadata and supplied file URLs |
| `/files/ready?token={token}` | Redirect-download landing page | Bearer download token | Token metadata, redirect text/time, file controls |
| `/uploads/{stored_name}` | Public media | Media `stored_name` | Files in `public/uploads` |
| `/downloads/{anything}` | Protected storage path | Never a visitor file link | Current middleware returns 403 |

For a customer-facing sign-in experience, a new template may provide its own login UI using the existing login/register APIs and navigate to `/account` afterward. The existing `/auth/sign-in` page does not implement a verified generic `returnTo` query contract. If adding one, allow only same-origin destinations; do not introduce an open redirect.

No separate public `/pages/{slug}` or product taxonomy archive path exists. Product category links use `/collection?category={slug-or-id}` and product tag links use `/collection?tag={slug-or-id}`. Bare authored `/{slug}` is not a publishing route.

Multilingual publishing uses locale prefixes such as `/fa/read/{slug}`. With `hide_default` enabled, the default language remains unprefixed and other active languages use their slug prefixes. Middleware resolves the prefix, strips it before App Router matching, sets `rm_content_lang`, and supplies `x-rm-content-language` to server reads. Translated structural segments can be reversed through `/api/public/slug-map`. UI language remains independently controlled by `rayomand_locale`; do not infer translated content merely from the interface cookie.

### 3.2 Reserved administration paths

Keep these accessible to authorized staff and do not create public page slugs that replace them:

- `/studio`
- `/studio/posts`, `/studio/pages`
- `/studio/editor/new`, `/studio/editor/{id}`
- `/studio/categories`, `/studio/tags`, `/studio/comments`, `/studio/media`
- `/studio/users`, `/studio/profile`
- `/studio/menus`, `/studio/themes`, `/studio/settings`, `/studio/tools`
- `/studio/extensions`, `/studio/updates`
- `/studio/commerce`
- `/studio/commerce/products`, `/studio/commerce/products/new`, `/studio/commerce/products/{id}`
- `/studio/commerce/orders`, `/studio/commerce/orders/{id}`
- `/studio/commerce/coupons`, `/studio/commerce/customers`, `/studio/commerce/reviews`
- `/studio/commerce/reports`, `/studio/commerce/settings`
- `/studio/commerce/referrals`, `/studio/commerce/shipping`, `/studio/commerce/tax`
- `/studio/commerce/sms/settings`
- `/studio/support`, `/studio/contact`, `/studio/notifications`
- `/studio/languages`, `/studio/languages/strings`, `/studio/languages/services`
- `/studio/languages/transfer`, `/studio/languages/slugs`, `/studio/languages/wizard`
- `/studio/downloads`, `/studio/downloads/settings`, `/studio/downloads/subscribers`, `/studio/downloads/emails`

Management API authorization, not a hidden link or route name, is the security boundary. `/studio/extensions` and `/studio/updates` are not proof of arbitrary plugin installation or automatic update infrastructure.

### 3.3 Legacy route denial contract

The following legacy paths are **negative-route guards**: do not generate links
to them, do not add compatibility handlers, and keep the tested paths returning
**404**:

```text
/rm-login
/rm-admin
/rm-admin/woo/products
/api/wp/v2/posts
/api/wc/v3/products
/api/wc/store/products
/shop
/product/test
/cart
/checkout
/my-account
/order-received/1
/download-link
/download-ready
/category/test
/tag/test
/author/test
/feed
/{published-post-slug}        (bare authored slug, not /read/{slug})
```

The bare `/api/downloads` route is also a legacy guard. This does **not** remove
the real protected download API under `/api/downloads/download`, `/token`,
`/file`, `/subscribe`, `/settings`, `/stats`, `/subscribers` and `/emails`.

Internal source names, the stored `force_lang` setting, `wc_cart` migration
cookie and old theme slugs have narrowly scoped compatibility behavior described
below. They are not public routing contracts and must not be expanded into
legacy aliases.

## 4. HTTP, authentication and localization contracts

### 4.1 API transport

- Normal API requests and successful responses are JSON.
- A successful response is the data itself; there is no common `{data: ...}` envelope.
- `ok(data, status)` returns `data` directly, usually status 200; creates commonly use 201.
- Common error response:

```json
{
  "error": "Human-readable message in the selected interface language",
  "message_key": "English source message",
  "code": 403
}
```

- Download workflow errors can add flags and omit `code`. Do not require every failure payload to have all three common fields.
- Test `response.ok` before interpreting success data. Status 401 means authentication is needed; 403 means access/eligibility is denied; 404 means not found; file grant failures use 410; SMTP download-link failure uses 503.
- There are no declared native pagination headers, `title.rendered`, `content.rendered`, `price_html`, generic OAuth browser flow, cookie-session JWT bearer tokens or public commerce consumer keys.
- Pagination response names differ across subsystems. Do not use one unchecked generic pagination type.
- IDs and prices are JSON numbers. Many flag fields are integer `0`/`1`; normalize with `Boolean(value)` rather than `value === true`.
- Dates are generally ISO-formatted strings; nullable timestamps must remain nullable.
- Do not parse `/api/downloads/file`, RSS or CSV exports as JSON on success.

### 4.2 Exact cookie contract

| Cookie | Meaning | Current lifetime/attributes |
| --- | --- | --- |
| `rm_session` | CMS session token referencing `sessions.token` | 14 days, HttpOnly, SameSite=Lax, Path=/, Secure when `NODE_ENV=production` |
| `ry_cart` | Opaque browser cart key | 30 days, HttpOnly, SameSite=Lax, Path=/; current implementation does not set Secure |
| `wc_cart` | Previous cart cookie, read only during the one-release migration | Not newly issued by current cart code; if `ry_cart` is absent, its value is copied to `ry_cart` |
| `rayomand_locale` | Interface language `en` or `fa` | One year, readable by language UI, SameSite=Lax, Path=/, Secure on HTTPS |
| `rm_content_lang` | Resolved content-language prefix | One year, SameSite=Lax, Path=/; middleware sets it when a locale prefix is present |
| `access_client` | HMAC-signed opaque access/firewall device identifier; legacy unsigned values rotate once | 400 days, HttpOnly, SameSite=Lax, Path=/, Secure in production |

Never manufacture or store a user ID in place of a session or cart cookie. The browser should use `credentials: "same-origin"` for same-origin requests. Cookie handling is automatic in browser fetch; a server-side fetch needs explicit, scoped forwarding when authentication is desired.

For one release only, when `ry_cart` is absent the server reads `wc_cart`, writes
that same opaque value to `ry_cart`, and proceeds. If neither exists it generates
a random key. A frontend must not read, forge or replace cart keys itself.

Login does not currently promise merging an anonymous cart with a user-specific saved cart. Cart identity remains the opaque cookie key.

Forwarding headers are ignored unless the operator configures `RAYOMAND_TRUSTED_PROXIES` with explicit proxy IPs or CIDRs. A frontend must never read, forge, or replace `access_client`; OTP issuance and verification are bound to its signed device identity and scope.

### 4.3 Authentication endpoints

| Operation | Request | Success | Important behavior |
| --- | --- | --- | --- |
| `POST /api/auth/login` | `{username, password, second_factor?}` | `{user: User}` | Username/email input supported by authentication; sets session cookie; incorrect credentials 401. When the account carries a second factor, the 401 body carries `requires_second_factor: true` and `method: "totp" | "sms"`: TOTP expects `second_factor` on retry (no challenge token), SMS also returns `challenge_token`, `masked_phone` and `expires_in_seconds` for the staged flow |
| `POST /api/auth/2fa/verify` | `{challenge_token, code}` | `{user: User}` | Finishes a staged SMS second-factor login; accepts the 6–8 digit SMS code or a recovery code; 400 invalid, 410 expired, 429 too many attempts; no session is ever created on an error path |
| `GET /api/security/2fa` | No body | `{enabled, method, hasPasskeys, recoveryCodesLeft, enrolledAt, maskedPhone?}` | Current second-factor state of the signed-in account |
| `POST /api/security/2fa` | `{action: "enroll", method: "totp" \| "sms", phone?}` or `{action: "disable", password?}` | `{secret, uri, step, digits}` / `{challenge_token, masked_phone, expires_in_seconds}` / `{enabled: false}` | TOTP enrollment stays role-gated; SMS enrollment is an opt-in any signed-in user may take; disabling re-proves the password when the account has one; 429 carries `retry_after_seconds` |
| `PUT /api/security/2fa` | `{code, method: "totp"}` or `{code, method: "sms", challenge_token}` | `{enabled: true, method, recovery_codes[8]}` | Confirms possession and turns the factor on; the eight recovery codes are shown exactly once |
| `GET /api/auth/me` | No body | `{user: User \| null}` | Anonymous response is 200 with `user: null` |
| `POST /api/auth/logout` | No required body | `{loggedOut: true}` | Removes current session and clears its cookie |
| `POST /api/auth/register` | `{username, email, password, ref?}` | `{id, username}`, 201 | Requires `users_can_register`; password at least 12 characters; only subscriber/customer role, never trust a submitted role; optional referral code |
| `POST /api/auth/telegram` | `{initData}` | `{user, telegram}`, 200 | Validates Telegram init data, signs in a linked identity or creates a Telegram-native account when registration is enabled, and sets `rm_session` |
| `GET /api/auth/setup` | No body | `{required: boolean, build: string, guard: number}` | Whether zero users exist, plus deployment diagnostics |
| `POST /api/auth/setup` | `{setup_token, username, email, password, site_title?}` | `{id, username}`, 201 | Bootstrap only; requires the private server `SETUP_TOKEN`; first administrator creation protected by transaction/advisory lock |

First-owner setup is not a feature to embed in a public theme's configuration. Do not distribute the setup token. Once users exist, setup cannot create another owner.

The unauthenticated `PATCH /api/security/2fa` verification endpoint was removed: it was an unthrottled oracle for burning TOTP/recovery codes of any account. Second factors are proven only inside the login flows and via `POST /api/auth/2fa/verify` for staged SMS logins. Do not build a verification form against the old PATCH route.

Registration accepts an optional `ref` code. The existing sign-in page reads
`?ref={code}` and submits it as JSON `ref` during registration. Attribution runs
inside the account-creation transaction; unknown, self and duplicate codes are
ignored without failing registration. A referral URL is
`/auth/sign-in?ref={code}`, prefixed by `NEXT_PUBLIC_SITE_URL` only when that
operator setting is nonempty. Do not invent an origin when it is empty.

Core auth has no separate password-reset route, but Rayomand Login implements
`POST /api/access/auth/forgot/verify` and
`POST /api/access/auth/forgot/change`. Do not build a reset form against guessed
core endpoints. Telegram sign-in and linking are real native flows; no generic
OAuth/social-login contract is implied.

### 4.4 Role and access model

Rank order: administrator 5, editor 4, author 3, contributor 2, subscriber/customer 1.

- `canEdit`: contributor and above.
- `canPublish`: author and above.
- `canManage`: editor and above.
- Author/contributor content mutations are constrained to their own posts unless editor+.
- Content list/get APIs can expose non-published records to contributor+ accounts. Public pages must explicitly request/filter `status=publish`, even when a staff member is browsing the public website.
- Site settings, bootstrap/health, users list, download administration and refunds require administrator where specified below.
- Store management generally requires editor+; settings/refunds require administrator.
- The current private-content API policy is rank-based; do not promise a fully featured per-post ACL or signed preview mechanism.

### 4.5 English/Persian requirements

- Locale values are exactly `en` and `fa`; default is `en`.
- Use `LanguageProvider`, `useI18n()` and `getTranslator()` when integrated.
- Root `<html lang>` equals the locale; direction is `ltr` for English and `rtl` for Persian.
- Language switching writes `rayomand_locale`, updates the document and refreshes server-rendered content.
- Local Vazirmatn assets are available through `@fontsource/vazirmatn`.
- API error messages use the locale cookie, not an existing `?lang=fa` API contract.
- Translate UI labels, buttons, statuses as displayed labels, dialogs and validation messages. Keep submitted enums such as `publish`, `on-hold`, `cod`, `product_cat` unchanged.
- Do not change SKU, URLs, email addresses or numeric database IDs to Persian digits in transport. Display formatting may be localized while the underlying value stays unchanged.
- Use CSS logical spacing/inset properties, keyboard-friendly dialogs and LTR treatment for emails/URLs/codes within RTL layouts.

### 4.6 Multilingual content and URL contracts

Content language is separate from interface language. `getContentLanguage()`
reads `x-rm-content-language` (or the default language outside a prefixed
request), and public archive/detail reads pass that slug to the data layer.
`/fa/read/{slug}` is therefore a real route after middleware rewriting; it is
not a different database or a UI-cookie alias. Article and static front-page
content declare their own `lang` and `dir` so content direction remains correct
without changing the interface locale of the root document.

Preserve the exact stored setting name **`force_lang`**. Related settings are
`default_language`, `hide_default`, `browser_detect`, `media_support` and
`sync_post_meta`. In the current single-application model, `0` represents
content-language selection and `1` directory URLs; stored values `2` and `3`
remain accepted for compatibility but do not provide subdomain or separate-domain
routing. Generated links use `hide_default`: the default language is unprefixed
when enabled, while other active languages use prefixes. Do not rename
`force_lang` in stored data or frontend configuration.

- Middleware recognizes configured-language-shaped leading segments, rewrites
  the canonical path, sets `rm_content_lang`, and passes
  `x-rm-content-language` plus `x-rm-path` to the application.
- `/api/public/slug-map` returns translated structural route segments so the
  middleware can reverse them to canonical route words. It is public, cached for
  60 seconds, and contains no secrets.
- Posts, terms and media carry `lang` and `translation_id`. Translation siblings
  share `translation_id`; a standalone row is its own group.
- `getPostBySlug(slug, type, lang?)` and `listPosts({lang})` support language
  filtering. Public content list APIs accept `lang`; Studio can list across
  languages when it is deliberately unfiltered.
- Current integrated detail reads fall back to an existing untranslated slug
  rather than returning 404. Switcher/hreflang URLs are built only from actual
  translation siblings. Do not fabricate a translated canonical.
- UI strings have per-language overrides and ordered fallback chains. Fall back
  to source text only after those configured strings are exhausted.
- Translation actions are `create`, `duplicate`, `sync` and `bulk`. Export
  formats are `xliff12`, `xliff21` and `po`; import accepts the corresponding
  export workflow. Machine translation requires a configured service and is not
  an automatic replacement for author review.

The public headless `/api/public/posts` and `/api/public/post/{slug}` routes
currently return published records without applying the content-language header
or accepting a language query. A separate frontend that needs locale-filtered
headless content must use a reviewed adapter/backend change or the integrated
server functions; do not claim those public routes already implement it.

*Internal CMS DB/editor types (Section 5.2) differ from `/api/public/*` JSON responses — frontends MUST consume the exact `/api/public/*` shapes below. All shapes below are verified against the route handlers in `app/api/public/**/`.*

### 4.7 Public API Contract Cheat Sheet

Read this before any of the TypeScript contracts in Section 5. The internal editor/DB entities (Post.featured_media, author objects, WYSIWYG HTML, …) are **not** what a separate frontend receives; the public routes project a deliberately smaller, snake_case JSON wire shape (with two deliberate camelCase exceptions called out below).

#### 4.7.1 Endpoint index (read-only JSON unless noted)

| Endpoint | What it returns |
| --- | --- |
| `GET /api/public/posts?page&perPage(&q,&category,&tag)` | Published post list + site/theme metadata |
| `GET /api/public/post/{slug}` | One published post/page (`blocks`, `featured_image`) |
| `GET /api/public/content?slug&type=post\|page` | Exact type/slug resolver (409 on ambiguous slugs) |
| `GET /api/public/categories` | Category + tag lists with counts |
| `GET /api/public/site` | Safe site bootstrap (barely-scoped settings, tokens, menu, storefront) |
| `GET /api/public/contact` (**POST**) | Honeypot contact form → `{sent,id}`, 202 |
| `GET /api/public/creators/{username}` | Safe creator profile + first 20 published posts |
| `GET /api/public/profile-fields?audience=register\|dashboard` | Login-form fields configured in the CMS |
| `GET /api/public/slug-map` | Language-keyed slug translations (middleware-facing) |
| `GET /api/public/frontend` | `{slug,entry}` of the active uploaded front-end (middleware-facing) |

#### 4.7.2 Exact JSON examples

**`GET /api/public/posts`** — `page` (default 1), `perPage` (default 10, max 50), `q`, `category` / `tag` (numeric term ids):

```json
{
  "site": { "title": "My Site", "tagline": "…", "locale": "en" },
  "theme": { "slug": "my-theme", "tokens": { "bg": "#fff" }, "layout": { } },
  "page": 1, "perPage": 10, "total": 42, "totalPages": 5,
  "posts": [{
    "id": 128,
    "slug": "spring-collection",
    "title": "Spring Collection",
    "excerpt": "…",
    "url": "/read/spring-collection",
    "published_at": "2026-11-30T08:12:00.000Z",
    "updated_at": "2026-12-02T09:00:00.000Z",
    "author": { "name": "Mina", "username": "mina" },
    "categories": [{ "slug": "news", "name": "News" }],
    "tags": [{ "slug": "sale", "name": "Sale" }],
    "featured_image": "/uploads/spring.jpg"
  }]
}
```

`excerpt` semantics differ by route: `GET /api/public/posts` falls back to `blocksToPlainText(blocks).slice(0, 240)` when the authored `excerpt` is empty, whereas both detail routes (`GET /api/public/post/{slug}` and `GET /api/public/content`) return the authored `excerpt` unchanged (so a theme rendering both `excerpt` and `blocks` does not duplicate the opening paragraph).

**`GET /api/public/post/{slug}`** — 404 `{ "error": "Not found" }` when unpublished/private:

```json
{
  "theme": { "slug": "my-theme", "tokens": { } },
  "site": { "title": "My Site", "locale": "en" },
  "post": {
    "id": 128, "type": "post", "slug": "spring-collection",
    "title": "Spring Collection", "excerpt": "…",
    "blocks": [ { } ],
    "resolved_links": { },
    "html": null,
    "published_at": "2026-11-30T08:12:00.000Z",
    "updated_at": "2026-12-02T09:00:00.000Z",
    "author": { "name": "Mina", "username": "mina", "bio": "…" },
    "categories": [{ "slug": "news", "name": "News" }],
    "tags": [{ "slug": "sale", "name": "Sale" }],
    "featured_image": "/uploads/spring.jpg"
  }
}
```

`resolved_links` is a block-id-keyed object map (`Record<string, Array<{ title, url } | null>>`), not an array: keys are block `id`s and each value holds the resolved link slots for that block (`null` where a referenced entity is not publicly readable).

**`GET /api/public/content?slug=spring-collection&type=post`** — unlike `/api/public/post/{slug}` the type is explicit; 409 `{ "error": "Ambiguous slug", "message": "…" }` when the slug exists as both post and page:

```json
{
  "theme": { "slug": "my-theme", "tokens": { } },
  "site": { "title": "My Site", "locale": "en" },
  "post": {
    "id": 128, "type": "post", "slug": "spring-collection",
    "title": "Spring Collection", "excerpt": "…",
    "blocks": [ { } ],
    "resolved_links": { },
    "html": null,
    "published_at": "2026-11-30T08:12:00.000Z",
    "updated_at": "2026-12-02T09:00:00.000Z",
    "author": { "name": "Mina", "username": "mina", "bio": "…" },
    "categories": [{ "slug": "news", "name": "News" }],
    "tags": [{ "slug": "sale", "name": "Sale" }],
    "featured_image": "/uploads/spring.jpg"
  }
}
```

**`GET /api/public/categories`:**

```json
{
  "site": { "title": "My Site", "tagline": "…" },
  "theme": { "slug": "my-theme", "tokens": { }, "layout": { } },
  "categories": [{ "id": 3, "slug": "news", "name": "News", "description": "…", "count": 12 }],
  "tags": [{ "id": 7, "slug": "sale", "name": "Sale", "count": 4 }]
}
```

**`GET /api/public/site`** — note these `site` keys are the **only camelCase** keys in the whole public API (plus `creator.displayName` below):

```json
{
  "site": {
    "title": "My Site", "tagline": "…",
    "postsPerPage": 10, "homeMode": "posts", "homePageId": null,
    "registrationEnabled": false, "publicIndexing": true,
    "privacyPageId": null, "iconUrl": "https://cms.example/icon.png"
  },
  "theme": { "slug": "my-theme", "tokens": { }, "layout": { } },
  "primaryMenu": { },
  "storefront": { "currency": "…", "currency_pos": "…", "enable_coupons": false, "…": "…" }
}
```

Also verified one-liners — `POST /api/public/contact` body `{name,email,subject,message}` plus hidden honeypot `website` (leave empty) → 202 `{sent,id}`, field errors `{error,message_key,code}`; `GET /api/public/creators/{username}` → `{creator:{username,displayName,bio},posts:[{slug,title,excerpt,published_at}],total,page,perPage}` (email/role/session never exposed); `GET /api/public/profile-fields?audience=register|dashboard` (default `register`) → `{fields}`.

#### 4.7.3 Common AI mistakes to avoid

| ❌ Wrong | ✅ Right | Why |
| --- | --- | --- |
| `post.featured_media.url` (internal media object) | `post.featured_image` — a **relative string URL** like `"/uploads/spring.jpg"` (or `null`) | Public post responses never include `featured_media`; prefix the string with your origin (`new URL(img, window.location.origin)`) |
| `featured_image` rendered only on the article detail page | Render `featured_image` on **BOTH** listing-card images **AND** the article detail page, with a placeholder when `null` | `/api/public/posts` already ships it per item; card-only or detail-only rendering wastes a designed field |
| `featuredImage`, `publishedAt`, `updatedAt` (camelCase) | `featured_image`, `published_at`, `updated_at` (snake_case) | The public wire is snake_case; the only exceptions are `/api/public/site` `site.*` and `creator.displayName` |
| Fetching other paths (`/api/posts`, `/api/public/pages`, `/api/public/post/{id}`, `/api/public/authors/…`, …) | Only the 10 endpoints in 4.7.1 exist | Unknown paths 404; `/api/public/creators/{username}` is the author-facing route |
| Rendering `post.html` for the body | Render the `blocks` array | `html` is currently `null` on every public detail route |
| Treating `featured_image` as an object (`featured_image.url`) | Use the string directly | It is `string \| null`, not a media record |
| Reusing Section 5.2 editor/DTO TypeScript types verbatim | Code against the JSON in 4.7.2 | Internal hydrated types (e.g. `featured_media`, editor fields) are not the public projection |

## 5. Entity names, identifiers and TypeScript contracts

### 5.1 Identifier namespace table

| Value | Exact meaning | Never confuse with |
| --- | --- | --- |
| `Post.id` | Numeric ID in `posts`; posts/pages share the table | Product ID, slug or block ID |
| `Post.slug` | Authored URL segment | Numeric ID; not guaranteed globally unique across types |
| `Post.author_id` | `users.id` | Username/display name |
| `Post.featured_media_id` | Nullable `media.id` | Image URL or product file index |
| `Term.id` | Numeric ID in `terms` | Taxonomy name or term slug |
| `Product.id` | Numeric ID in `products` | Post ID; numbers can overlap |
| `Product.parent_id` | Parent product ID for a variation | Parent post ID |
| `variation_id` | ID of a product with type `variation`; `0` means none | Attribute index or selected file index |
| `Product.children[]` | Product IDs for a grouped product | Array of full products or variation IDs by default |
| `Product.images[].id` | Optional media reference | Required identity for every product image |
| `files[]` index / `f` / `file_index` | Zero-based position in the target product's files array | Media ID, product ID or a stable file UUID |
| `Block.id` | Client/editor string identity | A SQL record ID |
| `MenuItem.object_id` | Linked object ID interpreted using `type` | Menu item ID |
| `MenuItem.parent_id` | Parent menu item ID; `0` is root | Parent page or menu ID |
| `Order.id` | Numeric database order ID | Human-facing `Order.number` |
| `Order.number` | Display string from sequence starting at 1001 | URL ID; use returned `id` in receipt links |
| `Order.access_token` | Secret bearer order-access key | Session token, email or order number |
| `CartView.key` | Opaque cart key associated with `ry_cart` | User ID or authorization for an order |
| Download `token` | Secret bearer token, currently 48 hex characters | Order key, user session or file ID |
| `customer_id` / store `user_id` = `0` | Guest placeholder where used | A real user row |
| Comment `user_id = null` | Guest comment | Store guest placeholder necessarily being null |

Use typed keys such as `post:${id}` and `product:${id}` in client caches. For a cart line, use the pair `${product_id}:${variation_id}`. Do not key every entity globally by a number alone.

### 5.2 Publishing types

These describe current JSON, including hydrated fields that may be present. A public DTO should project only public author fields.

```ts
type Role = "administrator" | "editor" | "author" | "contributor" | "subscriber" | "customer";
type PostStatus = "publish" | "draft" | "pending" | "private" | "future" | "trash";
type PostType = "post" | "page";

interface User {
  id: number;
  username: string;
  email: string | null;
  display_name: string;
  role: Role;
  bio: string;
  created_at: string;
}
interface Block {
  id: string;
  type: string;
  attrs: Record<string, unknown>;
}
interface TaxonomyTerm {
  id: number;
  taxonomy: "category" | "tag" | "product_cat" | "product_tag";
  name: string;
  slug: string;
  description: string;
  parent_id: number;
  count?: number;
  lang: string;
  translation_id: number;
}
interface Media {
  id: number;
  filename: string;
  stored_name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string;
  caption: string;
  title: string;
  uploaded_by: number | null;
  created_at: string;
  lang: string;
  translation_id: number;
  url?: string;
}
interface Post {
  id: number;
  type: PostType;
  title: string;
  slug: string;
  content: Block[];
  excerpt: string;
  status: PostStatus;
  author_id: number;
  parent_id: number;
  featured_media_id: number | null;
  comment_status: "open" | "closed";
  sticky: number;
  format: string;
  menu_order: number;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  lang: string;
  translation_id: number;
  author?: User;
  categories?: TaxonomyTerm[];
  tags?: TaxonomyTerm[];
  featured_media?: Media | null;
  comment_count?: number;
}
interface ContentList {
  items: Post[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}
interface MenuItem {
  id: number;
  menu_id: number;
  label: string;
  url: string;
  type: "custom" | "page" | "post" | "category";
  object_id: number | null;
  parent_id: number;
  position: number;
}
interface Menu {
  id: number;
  name: string;
  location: string;
  items?: MenuItem[];
}
```

The source `Term` TypeScript type currently lists only `category` and `tag`; commerce also returns `product_cat` and `product_tag`. A frontend adapter may widen the type as above without changing the database taxonomy strings.

Comments contain `id`, `post_id`, nullable `user_id`, `author_name`, `author_email`, `author_url`, `content`, `status`, `parent_id`, `created_at`, and optionally `post_title`. Render only approved comments, and never display guest email addresses publicly.

### 5.3 Product contract

```ts
interface ProductImage {
  id?: number;
  src: string;
  alt?: string;
}
interface ProductFile {
  name: string;
  file: string;
}
interface Product {
  id: number;
  type: "simple" | "variable" | "variation" | "grouped" | "external";
  parent_id: number;
  name: string;
  slug: string;
  description: string;
  short_description: string;
  status: string;
  sku: string;
  regular_price: number | null;
  sale_price: number | null;
  price: number | null;
  stock_status: string;
  stock_quantity: number | null;
  manage_stock: number;
  virtual: number;
  downloadable: number;
  featured: number;
  catalog_visibility: string;
  weight: string;
  length: string;
  width: string;
  height: string;
  shipping_class: string;
  tax_class: string;
  images: ProductImage[];
  attributes: Array<Record<string, unknown>>;
  default_attributes: Array<Record<string, unknown>>;
  children: number[];
  files: ProductFile[];
  download_limit: number;
  download_expiry: number;
  tax_status: string;
  rating_count: number;
  average_rating: number;
  total_sales: number;
  created_at: string;
  updated_at: string;
  categories?: Array<{id: number; name: string; slug: string}>;
  tags?: Array<{id: number; name: string; slug: string}>;
  variations?: Product[];
  grouped?: Product[];
  free_download?: boolean;
  on_sale?: boolean;
  download_count?: number;
}
interface ProductList {
  items: Product[];
  total: number;
  pages: number;
}
interface LimitResult {
  active: boolean;
  allowed: boolean;
  remaining: number | null;
  amount: number;
  freq: string;
  scope: string;
  error: string;
}
interface OfferState {
  offered: boolean;
  requireLogin: boolean;
  loginMessage: string;
  capture: boolean;
  limit: LimitResult;
  limitText: string;
  owned: boolean;
  count: number;
  countText: string;
}
interface ProductDetail {
  product: Product;
  state: OfferState;
  reviews: Review[];
  related: Product[];
  settings: Record<string, unknown>;
}
interface Review {
  id: number;
  product_id: number;
  user_id: number;
  author_name: string;
  author_email: string;
  rating: number;
  content: string;
  status: string;
  verified: number;
  created_at: string;
  product_name?: string;
}
```

`files[].file` is storage metadata, not an authorized public download URL. Product descriptions are strings, not publishing block arrays or `{rendered: ...}` objects. Default to escaped text with preserved line breaks; interpreting a description as HTML requires an explicit secure content policy.

### 5.4 Cart, addresses and order contract

```ts
interface Address {
  first_name?: string;
  last_name?: string;
  company?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
  email?: string;
  phone?: string;
}
interface CartLine {
  cart_key: string;
  product_id: number;
  variation_id: number;
  quantity: number;
  product: Product;
  unit_price: number;
  line_subtotal: number;
  line_total: number;
}
interface ShippingRate {
  method_id: number;
  zone_id: number;
  zone_name: string;
  method_type: "flat_rate" | "free_shipping" | "local_pickup";
  label: string;
  cost: number;
}
interface CartTotals {
  subtotal: number;
  discount_total: number;
  shipping_total: number;
  tax_total: number;
  total: number;
  coupon_code: string | null;
  free_shipping: boolean;
  needs_shipping: boolean;
  shipping_method_id: number;
  shipping_label: string;
  shipping_zone: string;
  shipping_tax: number;
  tax_lines: Array<{name: string; rate: number; amount: number}>;
  available_shipping: ShippingRate[];
}
interface CartView {
  key: string;
  items: CartLine[];
  totals: CartTotals;
  count: number;
}
type OrderStatus = "pending" | "processing" | "on-hold" | "completed" | "cancelled" | "refunded" | "failed";
interface OrderItem {
  id: number;
  order_id: number;
  product_id: number;
  variation_id: number;
  name: string;
  quantity: number;
  subtotal: number;
  total: number;
  tax: number;
  sku: string;
}
interface OrderNote {
  id: number;
  order_id: number;
  author: string;
  content: string;
  is_customer_note: number;
  created_at: string;
}
interface OrderRefund {
  id: number;
  order_id: number;
  amount: number;
  reason: string;
  created_at: string;
}
interface Order {
  id: number;
  number: string;
  status: OrderStatus;
  customer_id: number;
  billing: Address;
  shipping: Address;
  payment_method: string;
  payment_method_title: string;
  transaction_id: string;
  currency: string;
  discount_total: number;
  shipping_total: number;
  shipping_method: string;
  shipping_method_title: string;
  shipping_tax: number;
  tax_lines: Array<Record<string, unknown>>;
  sms_opt_in: number;
  cart_tax: number;
  total: number;
  total_tax: number;
  customer_note: string;
  refunded_total: number;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  access_token: string;
  items: OrderItem[];
  notes: OrderNote[];
  refunds: OrderRefund[];
  customer: {id: number; username: string; email: string | null; display_name: string} | null;
}
```

These are wire-model types, not permission to publish all fields. Public receipt/account views must avoid rendering internal notes, tokens and unrelated customer information. Server-side DTO filtering is required to remove those fields from public network responses where appropriate.

## 6. Publishing, pages, archives, menus and media

### 6.1 Article and page listing

```text
GET /api/content/posts?status=publish&page=1&per_page=10
GET /api/content/pages?status=publish&page=1&per_page=10
GET /api/content/posts?status=publish&category={term_id}&page=1
GET /api/content/posts?status=publish&tag={term_id}
GET /api/content/posts?status=publish&author={user_id}
GET /api/content/posts?status=publish&search={text}&lang={language-slug}
```

Accepted query names are `status`, `page`, `per_page`, `search`, `category`, `tag`, `author`, `lang`. Categories, tags and authors are numeric IDs here, not slugs. `lang` is a configured language slug; omitting it is deliberately cross-language and is appropriate for some Studio lists, not public locale archives. The collection path chooses the type; `?type=page` is not the publishing type-selection contract.

Anonymous/subscriber/customer list requests are forced to `publish`. Contributor+ list requests default to `any` unless `status` is explicitly supplied. Therefore the public frontend always supplies `status=publish` and verifies that rendered records are published.

Ordering is sticky first, then `published_at` descending, then numeric ID descending. Content API does not implement generic `orderby`/`order`, or a supported slug filter. Its `per_page` is not capped like storefront pagination; use positive, reasonable page sizes.

### 6.2 Detail and slug resolution

- `GET /api/content/posts/{id}` and `/pages/{id}` accept numeric post-table IDs.
- These routes share the underlying detail handler; do not assume the route alone validates `Post.type`.
- **There is no implemented `GET /api/content/posts?slug=...` lookup contract.** An ignored query must not be interpreted as a successful slug lookup.
- Integrated Next.js themes should resolve the current content language, use `getPostBySlug(slug, "post", lang)`, then `getPostBySlug(slug, "page", lang)`, and enforce publication before rendering or returning metadata. Current integrated detail behavior can fall back to the same slug in another language.
- Separate headless frontends need a public slug resolver adapter, described in section 16. A paginated list scan is only a bounded workaround, not an efficient complete resolver.
- Numeric IDs are write/reference identities; slugs are navigation identities.
- Existing slug generation is not a universal uniqueness guarantee across types, products or older data. Current language-aware creation checks slugs within a language, while `/read` precedence is post first.
- Explicit slug changes are recorded in `post_slug_history`; the integrated `/read/{slug}` page issues a same-origin 301 to the current URL. Editing a title alone does not move the permalink.

### 6.3 Homepage and publishing settings

Current server `getSettings()` supplies:

```text
site_title, tagline, admin_email, theme, permalink_structure,
posts_per_page, default_comment_status, comment_moderation,
date_format, time_format, timezone,
show_on_front, page_on_front, page_for_posts,
blog_public, users_can_register, default_role, site_icon,
default_category, default_post_format, privacy_page_id,
default_language, force_lang, hide_default, browser_detect, media_support,
sync_post_meta, site_url, default_og_image, twitter_site, organization_name,
organization_logo, social_profiles, search_verification_google,
search_verification_bing, seo_title_separator
```

Defaults include `site_title="Rayomand CMS"`, `posts_per_page=10`, `show_on_front="posts"`, `theme="meadow"`, timezone `UTC`, and permalink structure `/read/{slug}`. Stored option values are strings; `getSettings` converts relevant flags/numbers. Page IDs in options can be empty strings: convert and validate before use.

- `show_on_front="posts"`: show the published article archive.
- `show_on_front="page"` with `page_on_front`: fetch that numeric post-table ID, verify that it is the intended published page, then render blocks.
- `page_for_posts` is stored but does not currently establish a special blog-index URL. A theme can add that behavior only as an explicitly implemented routing feature.
- `permalink_structure` is not a current arbitrary routing engine. The administration displays `/read/{slug}`; the API does not expose it as a writable path convention.
- **`GET /api/content/settings` requires administrator.** Do not call it from a public browser to bootstrap the site or expose an administrator session to make it work.
- Integrated layouts read settings on the server and pass a safe allowlist to client components. A separate frontend needs a safe public-settings adapter.
- Do not publish `admin_email` or every arbitrary option as theme bootstrap data.

### 6.4 Taxonomies and author archives

- `GET /api/content/categories` returns an array of article category terms.
- `GET /api/content/tags` returns an array of article tag terms.
- Resolve a slug by finding its exact term in the appropriate taxonomy, then query posts by term ID.
- Individual category/tag routes currently have PATCH/DELETE only, not GET.
- Product categories/tags are returned by `/api/storefront/settings`, not by the article category/tag API.
- Integrated author pages resolve `users.username` using the server data layer. There is no anonymous users-list endpoint or dedicated public author resolver.
- A separate frontend can use hydrated article author fields for known authors, but a complete author-by-username route needs an adapter.
- Keep content taxonomy links under `/topics` or `/labels`; store taxonomy links filter `/collection`.

### 6.5 Search behavior

`GET /api/content/search?search={text}` also accepts `s`. It returns:

```ts
{ items: Array<{id: number; title: string; url: string; type: "post" | "page"}>; total: number }
```

It searches up to 20 published articles and 20 published pages. `total` is the returned result count, not an unlimited global search count. Blank text returns `{items: [], total: 0}`. It does not search products; use storefront product search for products.

The existing public `/search?s=...&page=...` page searches published articles only and supports archive pagination. A new template may deliberately combine publishing and product results, but must call the separate real data sources and label the types accurately.

Current SQL search uses `LIKE`; do not promise case-insensitive full-text search, relevance scores or language-aware stemming.

### 6.6 Menus

- `GET /api/content/menus` returns hydrated `Menu[]`.
- Select the menu with `location === "primary"` for the current header convention.
- Alternatively use server `getMenuByLocation("primary")`.
- Sort items using `position`, not a guessed `sort_order` field.
- Follow the stored `url` after validating its protocol and destination policy. `object_id` is a reference, not necessarily the visitor URL.
- Render root items with `parent_id=0`; nested menus use menu item IDs and must handle orphan references without crashing.
- Current saving deletes/reinserts menu items, changing item IDs. Do not persist those IDs as permanent frontend navigation identities or assume nested parent references survive every save correctly.
- Footer menus or other locations can be conventions selected by a new theme, but are not automatically registered slots in the built-in theme system.
- Missing menus should produce a simple valid header or an empty navigation state, not fake database entries.

### 6.7 Media

- `GET /api/content/media` returns `Media[]`; `GET /api/content/media/{id}` returns one media record.
- Use `media.url` when available; otherwise the current storage convention is `/uploads/{stored_name}`.
- `filename` is the original upload name; `stored_name` is the storage identity. Do not use the original name as the storage path.
- Featured media is joined from `featured_media_id`. It can be null; image dimensions may also be null.
- Public media upload uses author+ `POST /api/content/media` with `multipart/form-data` field **`file`**, maximum 20 MiB. Do not manually set a multipart boundary.
- Accepted MIME types: PNG, JPEG, GIF, WebP, PDF, plain text, MP3, MP4 and ZIP using their corresponding MIME strings.
- Editing alt/caption/title uses PATCH; removing media uses DELETE and ownership rules.
- A public theme ordinarily does not need media upload privileges.
- Files under `/uploads` are public. Never put paid/protected downloadable goods there and then rely on a hidden URL for protection.

### 6.8 Comments

Public list:

```text
GET /api/content/comments?post={post_id}&page=1&per_page=20
```

Response is `{items: Comment[], total: number}`. Anonymous and non-editor users get approved comments only for published posts their bundle view policy allows; editor+ can obtain other statuses for management. Public comment responses return an empty `author_email` so guest addresses are not exposed. COUNT and pagination use the same SQL visibility predicate.

Public create request:

```ts
{
  post: number;
  content: string;
  author_name?: string;
  author_email?: string;
  author_url?: string;
  parent?: number;
}
```

`post_id` and `parent_id` are also accepted. Session user identity overrides guest author fields. Guest name/email and nonempty content are required. The post must be published, visible under its bundle view policy, and have comments open. A reply parent must belong to the same post and be approved for non-editors. Success is `{id, status}`, 201. If moderation is enabled, ordinary submissions become pending; show a moderation acknowledgement, not an immediately approved comment.

Individual `GET /api/content/comments/{id}` is also limited to approved comments on visible published posts for non-editors and redacts `author_email`; editor+ retains the management response.

## 7. Block content rendering

### 7.1 Storage and format

`posts.content` and revision content are JSON serialized into SQL TEXT. Publishing APIs return parsed `Block[]`:

```json
[
  {"id":"block-introduction","type":"heading","attrs":{"text":"Introduction","level":2}},
  {"id":"block-copy","type":"paragraph","attrs":{"text":"The text written by the editor."}},
  {"id":"block-image","type":"image","attrs":{"url":"/uploads/image-file.png","alt":"Descriptive alternative text","caption":"Editor caption"}}
]
```

This is an illustrative schema example, not existing seeded content or an actual file guaranteed to exist.

Preserve block order and string IDs. The stored format is a native JSON block array, not serialized HTML comments. Treat block IDs as editor identities rather than SQL IDs; current block types are the simple strings below.

### 7.2 Supported block matrix

| `type` | Current `attrs` | Rendering requirement |
| --- | --- | --- |
| `paragraph` | `text`, optional `align` | Escaped paragraph text; align center/right when requested |
| `heading` | `text`, `level`, optional `align` | Semantic h1–h6; clamp level; escaped text |
| `image` | `url`, `alt`, `caption` | Responsive image/figure; alt/caption support |
| `gallery` | `images: [{url, alt}]` | Responsive gallery, safe image URLs, accessible images |
| `list` | `ordered`, `items: string[]` | ol/ul with escaped li text |
| `quote` | `text`, `citation` | Blockquote and citation |
| `pullquote` | `text` | Styled blockquote, not unsafe HTML |
| `code` | `text` | pre/code with escaped content |
| `verse` | `text` | Preserve newlines and whitespace |
| `separator` | No required attrs | Semantic hr |
| `spacer` | `height`, default 40 | Bounded responsive spacing |
| `html` | `html` | Parser-based sanitization or escaped fallback; never raw trusted-by-default insertion |
| `buttons` | `buttons: [{text, url}]` | Accessible links styled as buttons; safe destination policy |
| `cover` | `url`, `text` | Image cover with readable overlay text and responsive sizing |
| `embed` | `url` | Current renderer is a safe external link, not an arbitrary iframe/video execution engine |

These 15 type names are defined by `lib/block-defs.ts`. Preserve their exact names and attribute structures.

### 7.3 Security and graceful handling

- Plain text rendering must use React escaping; do not inject paragraph/heading/quote text through `dangerouslySetInnerHTML`.
- Validate link/image URLs at the rendering boundary. Reject unsafe schemes such as `javascript:`; configure accepted media origins if remote images are permitted.
- The existing `sanitizeHtml` function is regex-based. It is **not a sufficient production security guarantee** for adversarial HTML. Use a vetted parser-based sanitizer with a strict tag/attribute/URL allowlist before enabling HTML blocks publicly.
- Until that sanitizer is implemented, display HTML block source as escaped text or another explicit safe fallback. Do not quietly drop all article blocks because one block is unsupported.
- Unknown types should not crash the page. Current renderer returns nothing for them; a new theme may provide an accessible unsupported-block fallback and an internal diagnostic, without exposing private payloads.
- Rich inline marks, nested block trees, reusable blocks and arbitrary embeds are not part of the current schema.
- Use `blocksToPlainText` for excerpts/search descriptions where appropriate, not `JSON.stringify(content)` as visible copy.
- Product descriptions and comments are separate string formats and should not be run through a publishing block parser.

## 8. Catalog, products and variations

### 8.1 Public settings

`GET /api/storefront/settings` returns an object containing:

```text
currency, currency_pos, thousand_sep, decimal_sep, num_decimals,
enable_coupons, calc_taxes, tax_rate,
shipping_flat_cost, shipping_free_min, shipping_pickup,
enable_guest_checkout, enable_reviews, review_rating_required, shop_columns,
disable_ecommerce, enable_downloads,
payments: [{id, title, description}],
categories: product_cat terms[], tags: product_tag terms[],
downloads: {public download display/capture settings}
```

Exact nested `downloads` keys:

```text
button_text, link_text, badge_text, hide_badge, download_counts,
include_archive_items, hide_readmore, owned_include,
show_filename, file_list_text, display_single, display_multi, checkbox_error_text,
button_class, button_css, link_class, link_css,
capture_email_title, capture_email_title_bg, capture_email_title_colour,
capture_email_placeholder, capture_email_button, capture_email_body,
capture_email_subscribe, newsletter_enable,
docviewer_enable, docviewer_link_text
```

This is the visitor-safe store settings endpoint, not the general publishing site settings endpoint. It does not expose all eligibility/limit rules or the registration setting.

Treat stored display copy as content. Restrict CSS/class customization to a safe presentation policy; never evaluate it as JavaScript or use it as unsanitized HTML.

### 8.2 Catalog queries and response

```text
GET /api/storefront/products?search={text}&category={slug-or-id}&page=1&per_page=12
GET /api/storefront/products?tag={slug-or-id}&featured=1
GET /api/storefront/products?on_sale=1
GET /api/storefront/products?free=1
GET /api/storefront/products?orderby=price&order=asc
```

Accepted: `search`, `category`, `tag`, `featured`, `on_sale`, `free`, `orderby`, `order`, `page`, `per_page`.

- Default page size 12; maximum page size 100; page at least 1.
- Sorting keys: `date`, `title`, `price`, `popularity`, `rating`, `menu_order`, `modified`. Current `menu_order` sorting maps to ID, not a dedicated product ordering column.
- Default `orderby=date`, `order=desc`.
- Response: `{items, total, pages}`; there is no publishing-style `totalPages` property.
- Catalog excludes variation rows, unpublished products and `catalog_visibility="hidden"`.
- Current visibility handling is not a complete Commerce catalog/search-visibility matrix.
- The `free` filter/raw `free_download` flag is only a candidate signal; complete download eligibility is in `OfferState` and the server download operation.

### 8.3 Product detail

```text
GET /api/storefront/products/{id-or-slug}
```

The folder name is `[id]`, but the handler accepts a numeric ID or a nonnumeric slug. Numeric path strings are treated as IDs; avoid numeric-only product slugs or implement an explicit resolver if required.

Success:

```ts
{
  product: Product;
  state: OfferState;
  reviews: Review[];
  related: Product[];
  settings: {
    button_text: string;
    badge_text: string;
    hide_badge: number;
    download_counts: number;
    show_filename: number;
    file_list_text: string;
    display_single: string;
    display_multi: string;
    docviewer_enable: number;
    docviewer_link_text: string;
    download_history_enable: number;
  };
}
```

Current detail handler rejects unpublished products but does not reject hidden products. Decide the release visibility policy on the server; a client-side hidden filter cannot protect a directly requested detail endpoint. Nested variations/grouped hydration also needs publication filtering for a strict public response.

`state` is personalized by session, ownership and limits. Do not globally cache a product detail response and serve one customer's ownership or remaining allowance to another visitor.

### 8.4 Product-type presentation

| Type | Required UI behavior |
| --- | --- |
| `simple` | Display price/stock, quantity, buy or eligible download action |
| `variable` | Select an actual published variation product; use parent `product_id` plus selected `variation_id` |
| `variation` | Normally selected through parent detail, not listed as a catalog card |
| `grouped` | Display hydrated `grouped` child products and add individual supported children; do not add the parent as a cart line |
| `external` | Do not send directly to basket. The current schema does not establish a complete external affiliate URL/button contract; require explicit backend fields/integration before showing a working external purchase link |

Current attribute structures written by the product editor:

```ts
// Parent product
attributes: [{name: string, slug: string, options: string[], variation: boolean}]
// Variation product
attributes: [{name: string, option: string}]
```

Variation attributes are values, not taxonomy IDs. `default_attributes` is stored JSON but is not a guaranteed comprehensive selection/matching engine. A template must deliberately resolve a valid selectable variation and keep price, SKU, stock and files aligned with it.

For downloads of a selected variation, submit the parent `product_id` and the selected child `variation_id`; selected file indexes refer to the variation's files. The server validates the parent/child relationship and eligibility. Parent detail state alone must not be treated as final authorization for every variation.

### 8.5 Prices and stock

- Numeric amounts are in the configured currency's major units, not cents.
- Use `currency`, `currency_pos`, separators and `num_decimals` for display.
- Position values: `left`, `right`, `left_space`, `right_space`.
- `sale_price=null` is no sale; zero is a real numeric amount and must not disappear because of a truthiness check.
- `on_sale` is computed when sale and regular prices exist and sale is lower.
- Stock can be unmanaged or have null quantity. A null quantity is not automatically zero.
- Never allow an optimistic displayed quantity to override server rejection for stock or publication.
- Catalog cards may show availability, but checkout must always revalidate live state.
- Database amounts use NUMERIC(18,4); existing business calculations round in their own functions. Avoid recalculating payable totals in the UI and sending them as authoritative amounts.

## 9. Basket, coupons and checkout

### 9.1 Basket operations

| Method and URL | Body/query | Result |
| --- | --- | --- |
| `GET /api/storefront/cart` | Optional `shipping_method=pickup` | `CartView` |
| `POST /api/storefront/cart` | `{product_id, quantity?, variation_id?}` | Updated `CartView` |
| `PATCH /api/storefront/cart` | `{product_id, variation_id, quantity}` | Updated `CartView`; nonpositive quantity removes line |
| `DELETE /api/storefront/cart` | `?product_id={id}&variation_id={id-or-0}` | Updated `CartView` |
| `DELETE /api/storefront/cart?clear=1` | No body | Empty `CartView` |
| `POST /api/storefront/cart/coupon` | `{code}` | Updated `CartView` |
| `DELETE /api/storefront/cart/coupon` | No body | Updated `CartView` without coupon |

Do not send `cart_key` or user ID to choose someone else's cart. Use the cookie supplied by the server.

Server behavior includes publication, variation-parent, type, quantity and stock validation. Variables require selection; grouped/external parents cannot be added directly. Cart transactions use advisory locks. Apply the returned full CartView after each mutation rather than fabricating totals locally.

`count` is the sum of quantities, not just `items.length`. Cart UI keys use both product and variation IDs.

### 9.2 Shipping, tax and coupons

- `needs_shipping` is true when at least one line is neither virtual nor downloadable.
- With a destination, the server resolves shipping zones by country, state/province, city or postcode. Enabled `flat_rate`, `free_shipping` and `local_pickup` methods are returned in `totals.available_shipping`; submit the selected numeric `shipping_method_id`.
- When no zone method is available, existing flat-cost, pickup, free-shipping-coupon and minimum-order settings remain as fallback behavior. Do not invent IDs such as `flat_rate:1`.
- Tax calculation supports product tax classes and destination rates, priorities, compound rates, tax-inclusive pricing and shipping tax. The returned `tax_lines` and `shipping_tax` explain the server calculation.
- `GET /api/storefront/shipping-rates?country=...&state=...&city=...&postcode=...&shipping_method_id=...` reprices the current cookie cart and returns `{totals, cart}`. Basket GET also accepts legacy `shipping_method=pickup`; do not present that string as a universal zone-method contract.
- Server cart/checkout totals are authoritative: subtotal, discount, shipping, tax and payable total.
- Coupon types include `percent`, `fixed_cart` and `fixed_product` with server eligibility/limits/expiry. A single cart coupon is currently stored under an option key tied to the cart; no general multi-coupon stack is promised.
- Hide unavailable coupon/purchase controls using public settings, but let the server enforce the actual operation.

### 9.3 Checkout request

```ts
{
  billing: {
    first_name: string;
    last_name: string;
    email: string;
    address_1: string;
    city: string;
    country: string;
    company?: string;
    address_2?: string;
    state?: string;
    postcode?: string;
    phone: string;
  };
  shipping?: Address;
  ship_to_different?: boolean;
  payment_method?: "cod" | "bacs" | "cheque" | "zarinpal" | "mock";
  customer_note?: string;
  shipping_method?: string;
  shipping_method_id?: number;
  sms_opt_in?: boolean;
}
```

Send to `POST /api/storefront/checkout`. Current validation requires billing first name, last name, email, address line 1, city, country and a valid Iranian mobile number, including for a digital basket. The server stores the normalized `+98…` form. Do not assume the backend accepts an email-only digital checkout.

The server obtains customer ID from the session and items/totals from the current cart. Do **not** send or trust `customer_id`, `items`, `price`, `total`, `status`, `paid_at` or `transaction_id` as frontend-controlled order authorization.

Behavior:

1. Reject purchases when `disable_ecommerce` is enabled.
2. Apply the configured guest-checkout/registration mode. `yes_redirect` requires sign-in; `yes_automatic` can create a customer from billing details and rejects duplicate mobile/email identities. The legacy `enable_guest_checkout` rule still applies.
3. Validate billing, mobile and nonempty cart.
4. Lock/recheck cart, products, stock, prices, shipping/tax and coupon eligibility; create a real order transactionally.
5. Dispatch configured order SMS and attempt a real confirmation email.
6. Return `{order: Order, email_warning?: string, registered: boolean}`, status 201.

If `email_warning` is present, the order **has been created**. Explain that mail failed; do not retry checkout to compensate for a mail failure.

### 9.4 Payment reality

Configured methods are returned by `settings.payments`:

- `cod`: cash on delivery.
- `bacs`: direct bank transfer, requires instructions.
- `cheque`: check payments, requires instructions.
- `zarinpal`: enabled only with `payment_zarinpal_enabled` and a merchant ID.
- `mock`: explicitly enabled, non-production testing only; never a real charge or fallback.

All methods default to disabled. Positive-value orders are created `on-hold`, including online-payment orders, until the payment callback is verified. Zero-total orders complete through the internal free-payment path. Creating an order or reaching a receipt is not proof of payment.

For `zarinpal` or `mock`, start payment after checkout:

```text
POST /api/storefront/payments/start
{order_id: number, access_token?: string}
→ {redirectUrl, attemptId, provider}
GET  /api/storefront/payments/callback?Authority=...&Status=OK
```

The start route authorizes the signed-in owner or an exact order access token. An anonymous guest order requires its returned `access_token`; omitting it, sending a wrong token, or using another customer's session returns 403 without creating a payment attempt. The provider is derived from `order.payment_method`; a submitted provider value cannot override it. It records a rate-limited `payment_attempts` row and returns the provider redirect. The mock redirect is `/payments/mock?authority=...`; its later callback is accepted only while mock is enabled and `NODE_ENV` is not production.

When `payment_zarinpal_callback_base` is empty, payment start uses the configured site origin when available, then the proxy-aware request origin (`X-Forwarded-Host` / `X-Forwarded-Proto`, otherwise `Host`). It never uses an internal container URL in preference to an available public host. Configure an explicit callback base when the deployment cannot expose a trustworthy public origin.

Zarinpal normally uses **IRR**. The order currency and gateway amount must match exactly: use the store/order currency, send no client-selected conversion or total, and let the server send `Math.round(order.total)` because the provider accepts no currency field. Reject mixed-currency or fractional-rial configurations rather than silently converting. The callback verifies the authority server-side and rejects an attempt/order amount mismatch greater than `0.001`; only verified success sets `transaction_id`, `paid_at`, attempt `paid` and order `processing`. Payment-confirmation email, SMS and registered-customer notification deliveries are queued in that transaction and claimed after commit, so replay is idempotent and a delivery failure does not undo payment. Callback outcomes redirect to `/purchase/receipt/{id}?key=...&payment=ok|failed|cancelled`.

Studio payment settings are `payment_zarinpal_enabled`, `payment_zarinpal_merchant_id`, `payment_zarinpal_sandbox` and `payment_zarinpal_callback_base`. Sandbox defaults enabled; callback base defaults empty, in which case payment start uses the configured site origin when available, then the proxy-aware public request origin. Configure an explicit public callback base when the deployment cannot expose a trustworthy origin. `POST /api/commerce/payments/test` is an editor+ Zarinpal connection test, not customer checkout.

Paid status transitions (`processing`/`completed`) update stock/sales using backend rules. A template never directly sets these states or adjusts stock. Refunds are manual administrator accounting; they do not automatically transfer funds through a gateway.

### 9.5 Checkout UX safety

- Disable submit while a checkout request is in progress.
- Preserve form input on validation/service failure.
- Refresh basket when price/stock/coupon state has changed.
- Do not automatically retry POST checkout after an uncertain network outcome; no general idempotency-key API is implemented.
- Authorized customers can check account orders; a guest network failure may require explicit support/recovery rather than guessing an order key.
- Navigate using `order.id` and the returned `order.access_token` for guest access. Existing receipt UI also supports `email_not_sent=1` when mail failed and `payment=ok|failed|cancelled` after a gateway callback; these presentation queries are not authorization or proof by themselves.
- For online methods, navigate to the returned same-origin `redirectUrl`; do not mark the order paid in client state before the verified callback.
- Exclude access keys from analytics, referrers and shared screenshots; set a restrictive Referrer-Policy on sensitive pages.

## 10. Receipts, customer account and care

### 10.1 Authorized order retrieval

```text
GET /api/storefront/orders
GET /api/storefront/orders/{id}?key={access_token}
```

List requires a signed-in user and returns `{items: Order[]}` for that customer, currently up to 100 orders. No public all-orders list exists.

Detail allows:

- the signed-in order owner (`order.customer_id === currentUser.id`), or
- an exact valid bearer `key`, or
- an administrator.

An email address is not authorization. Unknown ID returns 404; unauthorized access returns 403. Use database `order.id` in routes; numeric strings are interpreted as database IDs, not display order numbers.

Hydrated customer order responses exclude internal staff notes; administrators can still read them through the management API. Filtering happens in the backend response, not only in the receipt UI.

### 10.2 Customer account

`GET /api/storefront/account` requires a session and returns:

```ts
{
  user: {id: number; username: string; email: string | null; display_name: string};
  profile: {billing: Address; shipping: Address};
  orders: Order[];
  freeDownloads: Array<{product: Product; state: OfferState}>;
  history: Array<Record<string, unknown>>;
  historyEnabled: boolean;
  historyTitle: string;
  historyMessage: string;
}
```

`User.email` can be `null` for Telegram-native identities. Account and author rendering must handle that state; do not invent an email address.

Download history returns up to 200 `downloads` rows with `product_name` and `product_slug` added. In this endpoint, `files` remains the database's serialized JSON string, unlike the parsed arrays returned in the administrator download log. Parse it explicitly if displaying filenames. Create a fresh token through the download workflow rather than treating history as a reusable file URL.

`PUT /api/storefront/account` accepts `{billing?, shipping?}` and returns the saved `{billing, shipping}`. Missing address groups preserve the current group. Updating billing email does not change the user's login email.

For the user's email/display name/bio/password, use owner-authorized `PATCH /api/content/users/{user.id}` with documented fields. Do not submit a role from a public account form.

When downloads or history are disabled, honor server flags/empty arrays. A purchased item becomes download-eligible only under current ownership/offer rules; not every historical order gives entitlement regardless of status.

### 10.3 Product reviews

Read reviews from `GET /api/storefront/products/{id-or-slug}`. There is no storefront reviews GET list endpoint.

Create via `POST /api/storefront/reviews`:

```ts
{
  product_id: number;
  author_name?: string;
  author_email?: string;
  rating?: number;
  content: string;
}
```

- Review feature must be enabled; rating can be required by settings.
- Session name/email override guest fields.
- Guest name/email and nonempty review text are required.
- Current rating is rounded and clamped to 1–5; invalid/omitted values can fall back to 5 if not otherwise required.
- Current new reviews are approved immediately.
- `verified=1` is based on a signed-in customer's paid-status order containing that product; guest claims do not establish verification.
- Do not let the frontend set `verified`, review status or user ID.
- Display author name, rating, content, date and verified badge where applicable; never display reviewer email.
- Current POST checks product existence, not full publication eligibility. Backend publication validation is a release-hardening requirement.

### 10.4 Customer support tickets

| Operation | Request | Result |
| --- | --- | --- |
| `GET /api/storefront/tickets` | `status`, `page`, `per_page` | `{items: TicketSummary[], total, pages}` for the signed-in customer |
| `POST /api/storefront/tickets` | `{subject, body, order_id?, priority?}` | `TicketDetail`, 201; priority `low`, `normal` or `high` |
| `GET /api/storefront/tickets/{id}` | Numeric ticket ID | Owner's `TicketDetail`; staff may read through the management API |
| `POST /api/storefront/tickets/{id}/reply` | `{body}` | Updated `TicketDetail`; closed tickets reject replies |
| `POST /api/storefront/tickets/{id}/close` | No body | Closed `TicketDetail` |

Statuses are `open`, `pending`, `resolved` and `closed`. A staff reply can move `open` to `pending`; a customer reply reopens `pending` or `resolved`. Staff administration uses editor+ `GET /api/commerce/tickets`, `GET/PATCH /api/commerce/tickets/{id}` for `{status,priority,assigned_to}`, and `POST /api/commerce/tickets/{id}/reply` with `{body,attachment_ids?,close?}`.

The implemented customer UI is the Tickets tab in `/account`. Ticket notifications link to `/account?ticket={id}`; the account page selects the Tickets tab and opens that ticket directly after authentication.

### 10.5 Notifications, available coupons and referrals

- `GET /api/storefront/notifications?since={id}&limit={n}` returns `{notifications, unread}` for the signed-in user, including broadcasts. `POST` with `{ids: number[]}` marks selected items read; an empty/missing list marks the currently listed feed read.
- Notification records contain `id`, nullable `user_id`, `kind`, `level`, `title`, `body`, `url`, `read_at` and `created_at`. Treat `url` as an application link to validate, not as an arbitrary external redirect.
- `GET /api/storefront/coupons` returns `{coupons}` for signed-in users. Advertised coupon objects contain `code`, `description`, `discount_type`, `amount`, `minimum_amount`, `expiry_date` and `valid`; actual eligibility is still enforced when applying the coupon to a cart.
- `GET /api/storefront/referral` returns `{code,url,attributed_signups}` and allocates the user's stable code on first read. The URL is `/auth/sign-in?ref={code}` relative when `NEXT_PUBLIC_SITE_URL` is empty. Registration forwards the code as JSON `ref`; attribution is one-time and best-effort.
- Editor+ management routes are `GET/POST/PATCH/DELETE /api/commerce/notifications`, `GET /api/commerce/referrals` and the existing coupon management routes. Broadcast notifications have `user_id=null`; targeted notifications require a real user ID.

### 10.6 Telegram sign-in and account linking

- `POST /api/auth/telegram` accepts `{initData}`. The server validates the signed Telegram payload, signs in an existing linked identity or creates a Telegram-native account when registration is enabled, and sets `rm_session`.
- `GET /api/access/account/telegram/link` requires a session and returns `{linked}` or `{linked:null}`.
- `POST /api/access/account/telegram/link` accepts `{initData}` and links/refreshes the current account. Provider identity conflicts and exact init-data replay hashes are rejected.
- `DELETE /api/access/account/telegram` unlinks. It returns 409 when the account would have neither a password nor an email, preventing removal of its only sign-in method.
- Telegram-native users can have `email=null` and `password_hash=null`. Do not require an invented email/password in account UI or send password-reset flows to a nonexistent address.
- Telegram configuration is operator-managed. `super_admin_bot_url` defaults empty; no bot or deployment hostname is assumed, and sending is skipped until an endpoint and recipients are configured.

### 10.7 Public contact form and Studio inbox

`POST /api/public/contact` accepts `{name,email,subject,message,website?}`. `website` is a honeypot; a filled value returns success without storing. Validated submissions return `{sent:true,id}` with 202, are limited by IP, and are durable before best-effort administrator email. Do not interpret 202 as inbox delivery.

Editor+ `GET /api/commerce/contact-messages` supports `status=any|handled|unhandled`, `page` and `per_page`, returning `{items,total,page,per_page,pages,unhandled}`. `PATCH {id,handled}` updates state; `DELETE ?id=...` removes a message. Contact records contain personal data and IP addresses and are Studio-only.

## 11. Digital downloads and newsletter

### 11.1 Eligibility is a workflow, not a static link

Use `ProductDetail.state` and account offer states to explain the available action. A positive `free_download` flag or a zero price alone is not authorization.

`OfferState` includes:

- `offered`: server considers this product eligible under master settings, inclusion/exclusion and ownership rules.
- `requireLogin`, `loginMessage`: authentication requirement.
- `capture`: email capture requirement.
- `limit`: active allowance, remaining count, scope/frequency/error.
- `limitText`: configured human-readable remaining allowance.
- `owned`: ownership inferred from paid-status orders.
- `count`, `countText`: recorded download-request count.

Rules include product/category/tag inclusions and exclusions, on-sale inclusion policy, purchased-item inclusion, per-product overrides and login/capture/limit settings. Limits use product, role or global precedence and UTC period boundaries for day/week/month/year/lifetime.

Guest limits identified by email are not strong verified identity; changing an email does not constitute a secure identity-proof system. Do not market that mechanism as fraud-proof enforcement.

### 11.2 Download initiation

`POST /api/downloads/download`:

```ts
{
  product_id: number;
  variation_id?: number;
  email?: string;
  name?: string;
  files?: number[];
  view?: boolean;
}
```

`files` contains **zero-based array indexes** in the target product/variation `files` array. Missing or empty `files` currently selects all files. If your UI requires at least one checkbox selection, enforce that before submitting an empty array; otherwise the backend will treat it as all files. Nonempty selections are validated and deduplicated.

The parent/variation relation is validated. Eligibility, login, capture, limits and master download settings are rechecked on the server. Do not send a new token created in browser code.

Important nonstandard error states:

| Status | Payload flags | Required UX |
| --- | --- | --- |
| 403 | `require_login: true`, `error`, `message_key` | Offer sign-in without losing selected product/variation/files |
| 400 | `capture_required: true`, `error`, `message_key` | Show email/capture form and resubmit explicitly |
| 403 | `limit_reached: true`, `error`, `message_key`, optional `redirect_url` | Show limit explanation; redirect only to verified same-origin destination |
| 503 | Common failure message | Real SMTP email-link failure; do not say email was sent |
| 400/404 | Common failure message | Unavailable product, files, settings or invalid selection |

### 11.3 Three success modes

**Direct mode (`download_type_option=0`):**

```ts
{
  type: "direct";
  files: Array<{name: string; url: string}>;
  zip: {name: string; url: string} | null;
}
```

URLs point to `/api/downloads/file?token=...&f=...`. Use the returned URL rather than building it from `ProductFile.file`. Multiple selected files may have a force-ZIP response. Do not both download the ZIP and automatically consume all individual links.

**Email-link mode (`download_type_option=1`):**

```ts
{type: "email"; message: string}
```

The real SMTP server must accept the message. Its link is `/files/access?token=...`. SMTP acceptance is not proof of eventual inbox delivery. On send failure the newly created token is removed and the request fails.

**Redirect mode (`download_type_option=2`):**

```ts
{type: "redirect"; url: string}
```

Default target is `/files/ready?token=...`; the configured page must be same-origin. A separately hosted frontend must serve any configured landing page and preserve its query parameters.

Download tracking is recorded when the workflow issues a direct/link/redirect download request, not necessarily when every byte finishes downloading. Counts are not a verified transfer-completion metric.

### 11.4 Token landing page contract

`GET /api/downloads/token?token={token}`:

Valid response:

```ts
{
  ok: true;
  product: {id: number; name: string; slug: string; images: ProductImage[]; files: ProductFile[]};
  expires_at: string;
  redirect_text: string;
  redirect_time: number;
  file_urls: string[];
  zip_url: string | null;
}
```

Invalid/missing/used/expired token normally returns status **200**:

```ts
{ok: false; reason: "missing" | "used" | "expired"; message: string}
```

Master downloads disabled returns 403; a missing referenced product can return 404. Inspect both HTTP status and the `ok` discriminant.

The returned `product.files` is the remaining selected subset. Its array position is **not** necessarily the original `f` index. Pair it with the returned `file_urls` in order; never regenerate `f` from the subset index.

Current token metadata handler does not fully enforce the same publication check as binary file delivery. File GET still checks product publication. Harden the metadata response before a release if unpublished details must remain confidential.

### 11.5 Binary file delivery and consumption

Supported URLs:

```text
GET /api/downloads/file?token={token}&f={original-file-index}
GET /api/downloads/file?token={token}&zip=1
GET /api/downloads/file?token={token}&zip=1&files={comma-separated-original-indexes}
GET /api/downloads/file?token={token}&f={index}&view=1
```

- The file handler restricts local resolved paths to descendants of `public` using realpath checks.
- Normal download consumes the selected file grant atomically. Once all grants are consumed, the token is used. Replaying a consumed/expired grant fails with 410.
- ZIP consumes its selected grants; do not assume each individual URL remains valid afterward.
- Token missing: 403. Invalid/expired/consumed: 410. Product/file missing: 404. Master downloads disabled: 403.
- `view=1` does not consume a grant; PDFs can be inline, other types are attachments. This is a specific current policy, not a universally enforced one-view limit.
- Responses include Content-Type, Content-Disposition, Content-Length, `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`.
- Success is binary bytes. Preserve filename/content type in a download or same-origin navigation.
- Never prefetch binary token URLs with Next.js link prefetching, a crawler, a preview fetch, a service worker or analytics. A GET can spend the grant.
- Do not fetch the file once to test it and then navigate to it again; the second request may be a replay.
- Token links are bearer access. Use noindex, restrictive referrers and no third-party analytics on landing/receipt pages.

### 11.6 Storage and file identity limitations

- Current handler reads local files under `public`; it does not fetch external HTTPS `files[].file` values.
- The intended protected storage is `public/downloads`, with `/downloads/*` denied by middleware.
- Other public folders do not become protected merely because a product references a file there. Keep protected goods in the denied namespace, and ensure proxy/static configuration preserves that denial.
- A product file has no stable UUID. Reordering/replacing its files after issuing a token can change what a saved index refers to. A stable immutable file-identity migration would require backend work.
- Current ZIP generation is buffered in memory, not a streaming archive service. Large-file/range/resume support needs explicit implementation.
- `Product.download_limit` and `download_expiry` columns exist, but do not assume full Commerce entitlement enforcement for them. Verified current authorization comes from offer rules, the configured limits and token file grants.
- Existing ZIP assembly can skip unreadable members while consuming the requested selection if at least one file is available. Do not claim guaranteed all-or-nothing complete ZIP delivery without a backend change.

### 11.7 Newsletter and email capture

`POST /api/downloads/subscribe` accepts `{email, name?}` and returns `{ok: true, already: boolean}`. It requires newsletter signup enabled. A repeated subscribed email yields `already=true`.

Download capture may subscribe an email according to administrator capture settings. The current download request does not establish a separate per-request newsletter-consent boolean contract. Do not invent a checkbox payload that the server ignores. Explicit consent and unsubscribe/self-service verification flows, if required, need backend work and an appropriate privacy policy.

Subscriber lists, mail logs, download logs and full download settings are administrator-only. Never use them as public frontend data.

## 12. Implemented integration API route reference

This section inventories the public website, storefront, content, commerce, download, access and mobile integration surfaces in the reviewed source. Mail/webmail and the separate modeling administration APIs are outside this frontend guide. `{id}` means a dynamic numeric ID unless stated otherwise. Access labels describe existing guards, not permission to republish every response field; public does not mean safe to expose all data.

### 12.1 Authentication

| Path | Methods | Access | Contract |
| --- | --- | --- | --- |
| `/api/auth/login` | POST | Public | `{username,password}` → `{user}`; sets session |
| `/api/auth/logout` | POST | Current browser/session | No required body → `{loggedOut:true}` |
| `/api/auth/me` | GET | Public/session-aware | `{user: User|null}` |
| `/api/auth/register` | POST | Public when registration enabled | `{username,email,password,ref?}` → `{id,username}`, 201; referral attribution is transactional |
| `/api/auth/telegram` | POST | Public when Telegram sign-in is configured | `{initData}` → `{user,telegram}`; linked sign-in or enabled Telegram-native registration |
| `/api/auth/setup` | GET, POST | GET public; POST private setup token + zero users | GET `{required,build,guard}`; POST bootstrap body → `{id,username}`, 201 |

### 12.2 Publishing/content, languages and themes

| Path | Methods | Access | Query/body and success |
| --- | --- | --- | --- |
| `/api/content/posts` | GET, POST | GET public/session-aware; POST contributor+ | GET query in section 6 → `ContentList`; POST content-write body → `Post`, 201 |
| `/api/content/posts/{id}` | GET, PATCH, DELETE | Published GET public; nonpublished GET contributor+; write own/editor+ | GET/PATCH `Post`; DELETE trash/restore `Post`, or force `{deleted:true,id}` |
| `/api/content/pages` | GET, POST | Same as posts | Same contract with created/listed type `page` |
| `/api/content/pages/{id}` | GET, PATCH, DELETE | Same underlying detail/write rules as posts | Numeric ID from shared posts table; check returned type |
| `/api/content/categories` | GET, POST | GET public; POST editor+ | GET `Term[]`; POST `{name,slug?,description?,parent_id?}` → `Term`, 201 |
| `/api/content/categories/{id}` | PATCH, DELETE | Editor+ | PATCH term fields → `Term`; DELETE `{deleted:true,id}`; no GET |
| `/api/content/tags` | GET, POST | GET public; POST editor+ | Same term contract, taxonomy `tag` |
| `/api/content/tags/{id}` | PATCH, DELETE | Editor+ | Same term mutation contract; no GET |
| `/api/content/comments` | GET, POST | GET public/session-aware; POST public/session-aware | GET `post,status,page,per_page` → `{items,total}`; POST section 6 → `{id,status}`, 201 |
| `/api/content/comments/{id}` | GET, PATCH, DELETE | GET approved/session-aware on visible published posts; writes editor+ | GET `Comment` with public email redaction; PATCH `{status}` → `Comment`; DELETE `{deleted:true,id}` |
| `/api/content/media` | GET, POST | Author+ | GET `Media[]` (requires `auth("author")`); multipart `file` (+ optional `visibility`, `access_role`) POST → `Media`, 201 |
| `/api/content/media/{id}` | GET, PATCH, DELETE | Author+ (`canManageMedia`/`canViewMedia` for writes) | GET `Media`; PATCH `{alt?,caption?,title?}` → `Media`; DELETE `{deleted:true,id}` |
| `/api/content/menus` | GET, POST | GET public; POST editor+ | GET `Menu[]`; POST `{name,location?}` → `Menu`, 201 |
| `/api/content/menus/{id}` | GET, PUT, DELETE | GET public; writes editor+ | PUT `{name?,location?,items?}` → `Menu`; DELETE `{deleted:true,id}` |
| `/api/content/users` | GET, POST | Administrator | GET `User[]`; POST `{username,email,password,display_name?,role?,bio?}` → `{id}`, 201 |
| `/api/content/users/{id}` | GET, PATCH, DELETE | GET/PATCH owner or administrator; DELETE administrator except self | GET `User`; PATCH `{email?,display_name?,bio?,password?,role?}` → `User`, role admin-only; DELETE `{deleted:true,id}` |
| `/api/content/settings` | GET, POST | Administrator | GET site settings; POST supported setting fields → updated settings; permalink pattern not writable |
| `/api/content/themes` | GET, POST | GET public; POST administrator | GET `{themes,active,engine}`; POST `{activate:slug}` selects a canonical/resolved theme |
| `/api/content/themes/frontend` | GET, POST, DELETE | Administrator | GET `{active,installed:[{slug,entry}]}`; POST `{slug}` activates an installed front-end (empty slug or DELETE restores the built-in site) |
| `/api/content/search` | GET | Public | `search` or `s` → `{items:[{id,title,url,type}],total}`; bounded results |
| `/api/content/health` | GET | Administrator | `{database:{engine,connected,name,version},storage,smtp,redis}`; not public bootstrap |
| `/api/content/tools/export` | GET | Administrator | JSON download of content/options/menu data; not a complete database/storage backup |
| `/api/content/tools/import` | POST | Administrator | Export-style JSON with `posts` array → `{importedPosts,importedTerms,importedComments}` |
| `/api/content/themes/packs` | GET, POST, DELETE | GET public; writes administrator | GET pack summaries; POST declarative JSON `pack`; DELETE `?slug=...` |
| `/api/content/themes/upload` | POST | Administrator | Multipart `file` ZIP plus optional `confirm_server_code=true`; 202 when T3 confirmation is pending |
| `/api/content/themes/install` | POST | Administrator | JSON `{serial,confirm_server_code?}` through the configured vendor; hash-checked T1–T3 installation |
| `/api/content/themes/vendor` | GET, POST | Administrator | GET vendor base/fingerprint/install history; POST `{vendor_base}` sets or clears it |
| `/api/content/themes/licenses` | GET, POST, PUT, PATCH, DELETE | Administrator | Serial validation/activation, local license removal, and `{engine:"declarative"|"coded"|"headless"}` |
| `/api/content/languages` | GET, POST | GET public; POST administrator | Active language list; create language |
| `/api/content/languages/{id}` | PATCH, DELETE | Administrator | Update/remove a configured language; default-language safeguards apply |
| `/api/content/languages/{id}/fallbacks` | GET, PATCH | Administrator | Ordered UI-string fallback slugs |
| `/api/content/languages/wizard` | GET, POST | Administrator | Inspect/apply the language setup workflow |
| `/api/content/translations` | GET, POST | GET public/session context; POST contributor+ | GET `post_id` siblings; POST `create|duplicate|sync|bulk` translation actions |
| `/api/content/translations/export` | GET | Editor+ | `lang,source,format=xliff12|xliff21|po,strings,terms,ids` → translated file download |
| `/api/content/translations/import` | POST | Editor+ | Multipart `file,lang?,apply=0|1`; preview by default, apply explicitly |
| `/api/content/machine-translate` | POST | Contributor+ | Configured provider translation for authorized content |
| `/api/content/language-strings` | GET, POST, PUT | GET public; writes administrator | Source/override strings and used-source inventory |
| `/api/content/slug-translations` | GET, POST | Administrator | Translated structural URL segments |
| `/api/content/translation-services` | GET, POST | Administrator | Configured machine-translation services; credentials stay server-side |
| `/api/content/translation-services/{id}` | GET, PATCH, DELETE | Administrator | Service detail/usage, update or remove |
| `/api/content/users/{id}/languages` | GET, PATCH | Administrator | Per-user authoring language capabilities |
| `/api/content/media/{id}/translations` | GET, POST | Author+ | Media translation linkage workflow (siblings/languages; create translation or `{set_lang}`) |

**Content-write body:** `title`, `slug`, `content: Block[]`, `excerpt`, `status`, `author_id`, `parent_id`, `featured_media_id`, `comment_status`, `sticky`, `format`, `menu_order`, `category_ids: number[]`, `tag_ids: number[]`. The server chooses `type` from the collection path. Contributor publication requests are coerced to pending if their role cannot publish. Editor+ can choose author ID; lower roles cannot assign arbitrary ownership.

DELETE post/page defaults to trash. `?action=restore` restores to draft. `?force=1` requires editor+ and permanently deletes. This is not a storefront action.

**Menu items PUT body:** entries use `label`, `url`, optional `type`, `object_id`, `parent_id`; array order supplies `position`. Full item saves replace the list and IDs.

**Export/import caveats:** export contains raw serialized `posts.content`, terms, relationships, comments, menus, menu items and options, with legacy generator/file-name metadata. Import consumes posts/terms/relationships/comments, remaps IDs and does not restore every exported field, options, menus, store orders or storage assets. Do not feed ordinary parsed API `Post[]` into import assuming it is the export format. This is not WXR/XML import or complete disaster recovery.

### 12.3 Public headless APIs

| Path | Methods | Access | Contract |
| --- | --- | --- | --- |
| `/api/public/posts` | GET, OPTIONS | Public | `page,perPage,q,category,tag` → site/theme metadata plus `posts,total,totalPages`; published posts only; no language filter |
| `/api/public/post/{slug}` | GET, OPTIONS | Public | Published post/page by slug → safe `post` with native `blocks`; `html` is currently null; no language filter |
| `/api/public/categories` | GET, OPTIONS | Public | Site/theme metadata plus article `categories` and `tags` |
| `/api/public/slug-map` | GET | Public | Language-keyed translated-to-canonical structural segments; 60-second public cache |
| `/api/public/contact` | POST, OPTIONS | Public | Contact body with honeypot → `{sent,id}`, 202; durable Studio inbox record |
| `/api/public/site` | GET | Public | Safe site bootstrap: `{site:{title,tagline,postsPerPage,homeMode,homePageId,registrationEnabled,publicIndexing,privacyPageId,iconUrl},theme,primaryMenu,storefront}`; never the full options table; 60-second public cache |
| `/api/public/content` | GET | Public | `slug` and `type` (`post|page`, default `post`) → `{theme:{slug,tokens},site:{title,locale},post:{id,type,slug,title,excerpt,blocks,resolved_links,html:null,published_at,updated_at,author,categories,tags,featured_image}}`; published only; 404 when not published, 409 when the slug exists as both post and page (`Ambiguous slug`) |
| `/api/public/creators/{username}` | GET | Public | Safe creator profile `{creator:{username,displayName,bio},posts:[{slug,title,excerpt,published_at}],total,page,perPage}` (first 20 published posts; no email/role/session fields) |
| `/api/public/frontend` | GET | Public | `{slug,entry}` of the active uploaded front-end (`slug:""` and `entry:null` when none or missing); 60-second cache; read by the edge middleware to rewrite public paths |
| `/api/public/profile-fields` | GET, OPTIONS | Public | `audience=register|dashboard` (default `register`) → `{fields}` configured in Rayomand Login profile fields; 30-second cache |

These anonymous routes (plus `/api/content/themes` GET and `/api/content/themes/packs` GET) are public reads but do not establish an authenticated cross-origin session contract. `/api/public/posts` and `/api/public/post/{slug}` emit route-level CORS headers (`Access-Control-Allow-Origin: *`) and implement `OPTIONS`; `/api/public/content` does not define its own CORS/`OPTIONS` handler. The posts/detail routes do not apply `x-rm-content-language` or accept a language query; use integrated language-aware reads or a reviewed adapter for localized headless output. `/api/public/site`, `/api/public/content` and `/api/public/creators/{username}` are implemented adapters (previously listed as proposals); `/api/public/content` applies entity access rules and strips private related-entity rows.

### 12.4 Storefront

| Path | Methods | Access | Query/body and success |
| --- | --- | --- | --- |
| `/api/storefront/settings` | GET | Public | Public store/download display settings + payments/categories/tags |
| `/api/storefront/products` | GET | Public | Catalog queries in section 8 → `{items,total,pages}` |
| `/api/storefront/products/{id}` | GET | Public/session-aware | Numeric ID or nonnumeric slug → `{product,state,reviews,related,settings}` |
| `/api/storefront/cart` | GET, POST, PATCH, DELETE | Browser cart-cookie scope | Section 9 → `CartView` |
| `/api/storefront/cart/coupon` | POST, DELETE | Browser cart-cookie scope | POST `{code}` / DELETE none → `CartView` |
| `/api/storefront/checkout` | POST | Browser cart scope; guest setting/session rules | Billing/checkout body → `{order,email_warning?}`, 201 |
| `/api/storefront/orders` | GET | Signed-in customer | `{items: own Order[]}` |
| `/api/storefront/orders/{id}` | GET | Owner, valid `key`, or administrator | Numeric database order ID; `?key=...` → `Order` |
| `/api/storefront/account` | GET, PUT | Signed-in user | GET account payload; PUT `{billing?,shipping?}` → profile |
| `/api/storefront/reviews` | POST | Public/session-aware when reviews enabled | Review body → `Review`, 201; no GET |
| `/api/storefront/shipping-rates` | GET | Browser cart-cookie scope | Destination and optional `shipping_method_id` → `{totals,cart}` with available rates |
| `/api/storefront/geo` | GET | Public | All provinces, or `?state=...` → cities for that province |
| `/api/storefront/newsletter/groups` | GET | Public/session-aware | `product_id` → SMS newsletter eligibility, groups and copy |
| `/api/storefront/newsletter/subscribe` | POST | Public/session-aware | `{product_id,sms_mobile,sms_group?}` → SMS newsletter subscription state |
| `/api/storefront/tickets` | GET, POST | Signed-in customer | List/create support tickets; section 10.4 |
| `/api/storefront/tickets/{id}` | GET | Owner or staff | Ticket detail with ordered messages |
| `/api/storefront/tickets/{id}/reply` | POST | Ticket owner | `{body}` → updated detail |
| `/api/storefront/tickets/{id}/close` | POST | Ticket owner | Close ticket → updated detail |
| `/api/storefront/coupons` | GET | Signed-in user | `{coupons}` of publicly visible offers |
| `/api/storefront/referral` | GET | Signed-in user | `{code,url,attributed_signups}` |
| `/api/storefront/notifications` | GET, POST | Signed-in user | Incremental feed/unread count; mark selected or all read |
| `/api/storefront/payments/start` | POST | Order owner or exact access token | `{order_id,access_token?}` → `{redirectUrl,attemptId,provider}` |
| `/api/storefront/payments/callback` | GET | Provider redirect | Verify authority/status server-side; redirect to keyed receipt |

### 12.5 Commerce management

These are for the CMS administration or a deliberately authorized management client. A public theme must not need them for visitor reads.

| Path | Methods | Minimum access | Query/body and success |
| --- | --- | --- | --- |
| `/api/commerce/products` | GET, POST | Editor | GET `search,status,type,category,orderby,order,page,per_page` → `{items,total,pages}`; POST product fields → `Product`, 201 |
| `/api/commerce/products/{id}` | GET, PATCH, DELETE | Editor | GET `Product`; PATCH product fields → `Product`; DELETE `{deleted:true}` |
| `/api/commerce/orders` | GET | Editor | `status` (can be comma-separated), `customer`, `search`, `page`, `per_page` → `{items,total,pages}` |
| `/api/commerce/orders/{id}` | GET, PATCH | Editor | GET `Order`; PATCH `{status}` → `Order` with server state/stock effects |
| `/api/commerce/orders/{id}/notes` | POST | Editor | `{content,is_customer_note?}` → hydrated `Order`, 201, not a bare note object |
| `/api/commerce/orders/{id}/refunds` | POST | Administrator | `{amount,reason?}` → hydrated `Order`, 201; accounting/manual refund only |
| `/api/commerce/coupons` | GET, POST | Editor | GET `{items:Coupon[]}`; POST coupon-write fields → `Coupon`, 201 |
| `/api/commerce/coupons/{id}` | PATCH, DELETE | Editor | PATCH coupon fields → `Coupon`; DELETE `{deleted:true}`; no GET |
| `/api/commerce/customers` | GET, POST | Editor | GET `search` → `{items: customer summaries[]}` with profile/order spending data; POST `{phone,email?,first_name?,last_name?,company?,address_1?,address_2?,city?,state?,postcode?,country?}` → `{id}`, 201; duplicate mobile/email is rejected |
| `/api/commerce/reviews` | GET | Editor | `product_id`, `status` (default `any`) → `{items:Review[]}` |
| `/api/commerce/reviews/{id}` | PATCH, DELETE | Editor | PATCH `{status}` → `{updated:true}`; DELETE `{deleted:true}`; no GET |
| `/api/commerce/reports` | GET | Editor | `days` default 30 → report object; `format=csv` → orders CSV download |
| `/api/commerce/settings` | GET, POST | Administrator | Full commerce settings / JSON patch → merged full settings |
| `/api/commerce/shipping` | GET, POST, DELETE | Administrator | Shipping classes/zones and methods; destination rules and costs |
| `/api/commerce/tax` | GET, POST, DELETE | Administrator | Tax classes/rates, locations, priority, compound and shipping flags |
| `/api/commerce/tickets` | GET | Editor+ | `status,priority,search,page,per_page` → ticket list and `open_count` |
| `/api/commerce/tickets/{id}` | GET, PATCH | Editor+ | Detail; PATCH `{status,priority,assigned_to}` |
| `/api/commerce/tickets/{id}/reply` | POST | Editor+ | `{body,attachment_ids?,close?}` → support reply/detail |
| `/api/commerce/referrals` | GET | Editor+ | Paginated attributions plus leaderboard |
| `/api/commerce/notifications` | GET, POST, PATCH, DELETE | Editor+ | Feed, broadcast/targeted announcement, read state and deletion |
| `/api/commerce/contact-messages` | GET, PATCH, DELETE | Editor+ | Contact inbox list, handled state and deletion |
| `/api/commerce/payments/test` | POST | Editor+ | Zarinpal connection test using configured callback base |
| `/api/commerce/products/{id}/sms` | GET, PATCH, POST | Editor+ | Product SMS settings/groups and manual newsletter send |
| `/api/commerce/sms/settings` | GET, POST | Editor+ | Legacy non-gateway SMS event/template settings only; gateway and gateway-secret fields are stripped from GET/POST payloads (provider configuration lives in the SMS Center `/api/sms/provider`) |
| `/api/commerce/sms/contacts` | GET, POST, DELETE | Editor+ | SMS newsletter contact list/add/remove |
| `/api/commerce/sms/contacts/{id}` | GET, PATCH, DELETE | Editor+ | Contact detail/update/remove |
| `/api/commerce/sms/send` | GET, POST | Editor+ | Send context and SMS dispatch |
| `/api/commerce/sms/archive` | GET, POST, DELETE | Editor+ | SMS archive, retry/send operations and deletion |

**Unified provider override:** when the Unified SMS Provider (section 12.9) is enabled and configured, Commerce SMS sends automatically route through it regardless of the legacy gateway selected in these settings. The legacy gateway fields below remain the fallback for installs that have not enabled the unified provider.

**SMS Center (single source of provider configuration):** all operator SMS configuration now lives under the standalone SMS Center at `/studio/sms` (tabs Provider, Hub & OTP, Send, Archive, Contacts, Events & Templates). Administrators read/write the provider-agnostic configuration (`sms_provider_config`, encrypted secrets, protocol presets and built-in gateway credentials) via `GET/PUT /api/sms/provider`, and run connectivity tests via `POST /api/sms/provider {action:"test_send",to,message?}`. `GET` also returns `presets`, `gateways` (excluding `unified`) and `configured`. The legacy `/api/commerce/sms/settings` route no longer reads or accepts gateway credentials: it strips `sms_gateway*` fields (including secret headers) on both GET and POST and only stores non-gateway commerce event/template settings in `sms_settings`; the legacy gateway fields remain a read-only fallback inside the server when the unified provider is not enabled. OTP and transactional notification flows use `/api/sms/hub/*` together with `/api/sms/provider`.

**Phone rules under auto-routing:** when Unified Provider auto-routing is active, every recipient passes through the strict E.164 mobile rules in `lib/sms/phone.ts`. Iranian landlines (for example `021...`) and local numbers without a configured `defaultCountryCode` are rejected fail-closed; they are not sent through the legacy Commerce gateway.

**Product-write fields:** `type,parent_id,name,slug,description,short_description,status,sku,regular_price,sale_price,price,stock_status,stock_quantity,manage_stock,virtual,downloadable,featured,catalog_visibility,weight,images,attributes,default_attributes,children,files,download_limit,download_expiry,tax_status,categories,tags`.

Categories/tags here accept arrays of numeric IDs, `{id}` objects or `{name}` objects; named terms can be created under product taxonomy. This differs from publishing `category_ids`/`tag_ids`. Variations are created/patched as separate product records with `type="variation"` and `parent_id`; posting a guessed `variations` array does not automatically persist all children.

**Coupon-write fields:** use `code,discount_type,amount,description,usage_limit,individual_use,free_shipping,minimum_amount,maximum_amount,product_ids,category_ids,expiry_date,enabled`. `usage_count`, ID and creation timestamp are server/record state, not visitor-controlled checkout fields.

**Customer summaries:** customer/subscriber user identity fields plus `order_count,total_spent,billing,shipping` for management. Never publish the list.

**Commerce report object:** `summary`, `downloads`, `series`, `top`, `statuses`, `categories`.

- `summary`: `days,orders,items_sold,gross_sales,net_sales,refunds,shipping,discounts,average_order`.
- `downloads`: `total,period,unique,byMethod:[{method,c}]`.
- `series`: `[{date,orders,sales,downloads}]`.
- `top`: `[{id,name,qty,sales}]`.
- `statuses`: object mapping order status to count.
- `categories`: `[{name,sales,qty}]`.

### 12.6 Downloads

| Path | Methods | Access | Query/body and success |
| --- | --- | --- | --- |
| `/api/downloads/download` | POST | Public/session-aware under eligibility rules | Initiation body → direct/email/redirect union in section 11 |
| `/api/downloads/token` | GET | Bearer download token | `token` → valid metadata or `{ok:false,reason,message}` |
| `/api/downloads/file` | GET | Bearer token + permitted file grants | `token,f,zip,files,view` → binary, or error JSON |
| `/api/downloads/subscribe` | POST | Public when newsletter enabled | `{email,name?}` → `{ok:true,already:boolean}` |
| `/api/downloads/settings` | GET, POST | Administrator | Full download settings / JSON patch → merged full settings |
| `/api/downloads/stats` | GET | Administrator | `days`, `product_id`, `page`; `format=csv` → CSV; otherwise `{summary,series,top,log}` |
| `/api/downloads/subscribers` | GET, POST, PATCH, DELETE | Administrator | GET `{items}`; POST `{email,name?}` subscribes; PATCH `{email}` unsubscribes; DELETE `?id=...` deletes; writes return refreshed `{items}` |
| `/api/downloads/emails` | GET | Administrator | `{items: email_log records[]}`, most recent up to 200 |

Download stats `summary` has `total,period,unique,byMethod`; `series` has date/order/sales/download counts; `top` has product `id,name,downloads`; `log` is `{items,total,pages}`. Log items contain `downloads` row fields, parsed `files: string[]`, plus `product_name` and `username`. These are request issuance/logging statistics, not proof of completed file transfers.

The separate `/api/storefront/newsletter/*` routes manage SMS newsletter groups/subscriptions. They do not replace the email subscriber workflow above.

### 12.7 Mobile application APIs

These endpoints use the CMS bearer API-token support rather than a browser cookie. `POST /api/mobile/auth` accepts username/email, password and optional device metadata, returning a long-lived token; other mobile endpoints require that token and their stated role. Do not expose mobile bearer tokens to browser JavaScript or analytics.

| Path | Methods | Minimum access | Contract |
| --- | --- | --- | --- |
| `/api/mobile/auth` | GET, POST | Public POST; valid bearer GET | Sign in/register optional device; inspect current token user |
| `/api/mobile/bootstrap` | GET | Subscriber+ bearer | User, site identity, unread count and capabilities |
| `/api/mobile/content` | GET | Contributor+ bearer | Role-clamped content feed with own-draft protection |
| `/api/mobile/moderation` | GET, POST | Editor+ bearer | Comment queue and approve/spam/trash/delete actions |
| `/api/mobile/notifications` | GET, POST | Subscriber+ bearer | Incremental notification feed and read state |
| `/api/mobile/devices` | GET, POST, DELETE | Subscriber+ bearer | Register/list/revoke the current user's devices |

### 12.8 Rayomand Login access

Rayomand Login adds passwordless and password authentication on top of the existing session cookie (`rm_session`). Every response is a Rayomand access envelope: `{success, message, data}`. Failures return HTTP 400 with `success:false` and a Persian `message` (also mirrored to `message_key` for the shared client helper). Successful logins set the same `rm_session` cookie used by `/studio` and the rest of the API.

| Path | Methods | Access | Query/body and success |
| --- | --- | --- | --- |
| `/api/access/authenticate` | POST | Public | `{identifier, force_otp?, forget?}` → `{has_account, has_password, login_method: "password"|"otp", jwt?, ttl?, back_url?}`; blocked identifiers and firewall limits rejected |
| `/api/access/login/password` | POST | Public | `{identifier, password}` → `{user_id, ...}`; sets session; wrong password 400 |
| `/api/access/login/otp` | POST | Public | `{jwt, code}` → `{user_id, ...}`; verifies the OTP bound to `jwt`, creates the account on first login, sets session |
| `/api/access/auth/forgot/verify` | POST | Public | `{jwt, code}` → `{jwt, reset_key}`; marks the OTP verified and issues a single-use reset key |
| `/api/access/auth/forgot/change` | POST | Public | `{jwt, reset_key, password_1, password_2}` → success; sets the new password and logs in; reset key is single-use |
| `/api/access/account/mobile` | GET, POST | Current session | GET → `{mobile}`; POST `{mobile, current_password?}` validates/unblocks/uniqueness and renames the username; changing it requires re-login. Accounts with a password must re-prove `current_password` (403 when wrong); a 409 is returned while SMS second factor is active — disable it first |
| `/api/access/account/telegram` | DELETE | Current session | Unlink Telegram; returns 409 if no password and no email sign-in would remain |
| `/api/access/account/telegram/link` | GET, POST | Current session | Inspect the linked identity or link/refresh it using `{initData}` with replay/conflict checks |
| `/api/access/settings` | GET, POST, PUT | Administrator | GET `{sections, gateways}`; POST `{sections, gateways}` merges access/SMS settings and mirrors core registration/role options; PUT `{action:"test_sms"|"test_channel", identifier, channel?}` sends a fixed connectivity test (test_sms) or a channel dispatch test (test_channel); no OTP code is generated into, or echoed back from, the response |
| `/api/access/blocks` | GET, POST | Administrator | GET `page,per_page` → `{blocks,total,pages}`; POST `{action:"add",identifier}` or `{action:"delete",block_id}`; system blocks (`blocked_by` null) cannot be deleted |
| `/api/access/users` | GET | Administrator | `page,per_page,search` → `{users,total,pages}`; each user includes `mobile` |
| `/api/access/export/excel` | GET | Administrator | XLSX download (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) with RTL sheet, frozen header, Persian labels |
| `/api/access/export/vcf` | GET | Administrator | `text/vcard` download of users that have a mobile |

**Checkout coupling:** `general.commerce_checkout_registration_required` drives guest checkout. `no` allows guest orders without an account; `yes_automatic` creates a customer from the billing details and requires a valid Iranian mobile (`billing.phone`), rejecting a mobile/email that already has an account; `yes_redirect` refuses anonymous checkout and requires sign-in first. In every mode `billing.phone` is validated and normalized to `+98…` before being stored on the order, the profile and the account.

### 12.9 Unified SMS Hub Protocol v1

The SMS Hub is a language-agnostic, framework-agnostic HTTP/JSON protocol (Steps 2A–2C) so any frontend in any language can drive OTP and transactional notification flows. Administrators configure it in the standalone SMS Center (`/studio/sms`, Hub & OTP tab at `/studio/sms/hub`); provider-agnostic gateway configuration lives at `/api/sms/provider` (see section 12.5). The Unified SMS Provider underneath it may be a REST/form/SOAP gateway or a legacy bridge.

**Envelope.** Every hub endpoint answers with the same two shapes; `protocol_version` is the stable string `"1"`:

- Success: `{ ok: true, protocol_version: "1", code, data }`
- Error: `{ ok: false, protocol_version: "1", code, message_key, error, retry_after_seconds? }`

Codes are stable snake_case so clients localize on their own side. Raw OTP codes, provider secrets/URLs and unmasked phone numbers never leave the server; responses only ever contain masked numbers (the canonical E.164 stays inside the signed `verification_token`).

**Recipient validation.** When the Unified Provider is enabled (auto-routing), recipient numbers pass through the strict E.164 mobile rules in `lib/sms/phone.ts`: Iranian landlines (for example `021...`) and local numbers without a configured `defaultCountryCode` are rejected fail-closed, and the batch reports those entries as failed instead of dropping them silently.

| Path | Methods | Auth | Request → success |
| --- | --- | --- | --- |
| `/api/sms/hub/capabilities` | GET | Public | No body → `{enabled, provider_configured, purposes:{<purpose>:{enabled}}, otp:{length, ttl_seconds, resend_cooldown_seconds}, max_recipients_per_batch, max_message_length, auth_modes}` |
| `/api/sms/hub/otp/send` | POST | Browser session or scoped Bearer (below) | `{purpose, phone, vars?}` → `{purpose, masked_phone, challenge_token, expires_in_seconds}`; anti-enumeration may answer with an identical decoy challenge for accounts that do not exist |
| `/api/sms/hub/otp/verify` | POST | Same identity as the send | `{purpose, challenge_token, code}` (6–8 digits) → `{verified: true, purpose, masked_phone, verification_token, expires_in_seconds, reset_ticket?}`; `reset_ticket` only for `password_reset`. The raw E.164 phone is never returned in the JSON body; it is carried strictly inside the signed server-side `verification_token` |
| `/api/sms/hub/send` | POST | Scoped Bearer or staff session | `{to, message, title?, templateId?, vars?, sender?, sensitive?}`; `to` is one number or an array up to `max_recipients_per_batch` → `{sent, failed, results:[{mobile, ok, error?}]}` |
| `/api/sms/hub/config` | GET, PUT | Administrator | GET → `{data:{config}}`; PUT takes the raw `SmsHubConfig` and answers `{data:{config}}` |
| `/api/sms/hub/hooks` | GET, PUT | Administrator | GET → `{data:{hooks}}` with `{lms, tickets, assembly, lmsRequireExplicitOptIn}`; PUT takes the raw hooks object and answers `{data:{hooks}}`. All subsystem flags default to `false`; `lmsRequireExplicitOptIn` defaults to `true` |

**Auth modes.**

- Browser: `GET /api/csrf` → send the `x-csrf-token` header with the `rm_session` cookie; when `require_client_token_for_browser` is on, the signed `access_client` device identity (cookie or `x-rm-access-client` header) is also required, and the challenge is bound to that device and IP.
- Server-to-server: `Authorization: Bearer rma_…` API tokens with scopes `sms:otp` (OTP send/verify), `sms:notify` (notification send) or `sms:write` (both). A missing scope is `forbidden_scope`; an unknown/expired token is `unauthorized`.

**Purposes.** `signup`, `login`, `password_reset`, `phone_verify` are the public OTP purposes. `two_factor` is internal-only: it is invoked by the login second-factor flows (`/api/auth/login`, `/api/security/2fa`) and can never be requested through the public `otp/send` endpoint. `notification` policy drives `/api/sms/hub/send`.

**Subsystem SMS hooks (opt-in).** `GET`/`PUT /api/sms/hub/hooks` manage the LMS, Tickets and Forum/Assembly notification hooks stored under the `sms_subsystem_hooks` option. Every hook flag defaults to `false`; an SMS is sent only when the whole gate chain is open: the subsystem flag is `true`, the Unified SMS Provider is enabled and configured, the SMS Hub is enabled and its `notification` purpose is enabled, and the recipient resolves to a valid mobile number. LMS additionally requires an explicit `ry_learning_notification_preferences` row (`channel='sms'`, matching trigger, `opt_in=1`) while `lmsRequireExplicitOptIn` is `true` (the default); when it is `false`, LMS SMS is sent unless the user explicitly set `opt_in=0`. Sends are fire-and-forget via `sendUnifiedSms()` and archived with masked numbers as `sms_lms` / `sms_ticket` / `sms_assembly`.

**Partial failure (207).** When at least one recipient is reached and at least one is not, the hub answers HTTP 207 with `ok: false`, `code: "partial_failure"` and `data: {sent, failed, results:[{mobile, ok, error?}]}`. Treat 207 as "delivered partially", never as full success.

**Stable error codes.** `invalid_request` 400, `invalid_phone` 400, `challenge_invalid` 400, `unauthorized` 401, `hub_disabled` 403, `purpose_disabled` 403, `forbidden_scope` 403, `challenge_expired` 410, `rate_limited` 429, `cooldown_active` 429, `too_many_attempts` 429, `provider_unavailable` 502, `internal_error` 500, `partial_failure` 207. 429 responses also carry `retry_after_seconds` (and the `Retry-After` header where applicable). Localize on `code`/`message_key`, never on the English `error` text.

**Framework-agnostic examples.** Plain HTTP is the whole contract — no SDK is required:

```bash
# Browser flow: CSRF token, then a login OTP (cookie session + device identity)
TOKEN=$(curl -s "$BASE/api/csrf" | jq -r .token)
curl -s -X POST "$BASE/api/sms/hub/otp/send" \
  -H "Content-Type: application/json" -H "x-csrf-token: $TOKEN" \
  -b "$COOKIE" \
  -d '{"purpose":"login","phone":"+989121234567"}'
# → {"ok":true,"protocol_version":"1","code":"otp_sent","data":{"masked_phone":"0912***4567","challenge_token":"…","expires_in_seconds":180}}

# Server-to-server flow: scoped Bearer token, no CSRF or cookie needed
curl -s -X POST "$BASE/api/sms/hub/otp/verify" \
  -H "Content-Type: application/json" -H "Authorization: Bearer rma_…" \
  -d '{"purpose":"login","challenge_token":"…","code":"123456"}'

# Transactional notification (staff session or sms:notify/sms:write Bearer)
curl -s -X POST "$BASE/api/sms/hub/send" \
  -H "Content-Type: application/json" -H "Authorization: Bearer rma_…" \
  -d '{"to":["+989121234567","+989130000000"],"message":"Your order shipped."}'
```

### 12.10 Assembly / Forum

Assembly is the community forum subsystem (`ry_assembly_*` tables) with its own group-based capability model (not the global CMS role alone).

| Path | Methods | Access | Contract |
| --- | --- | --- | --- |
| `/api/assembly` | GET, POST | GET public/session-aware; POST signed-in user + Assembly capability | GET `view=overview` returns `{enabled,forums,recent,recentTotal,members,memberTotal,tags,unread,accesses,groups,settings,email}` (manager-only fields empty/null for lower viewers); `view=forums|topics|members|tags|activity|email|moderation|sitemap|sitemap-index|feed`. POST `{action:"create-forum"|"update-forum"|"delete-forum"|"merge-forums"}` requires `manage_forums`; `settings`/`queue-email`/`flush-email`/`retry-email` require `manage_settings` |
| `/api/assembly/topics` | GET, POST | GET public/session-aware; POST depends on capability (guest topic if `guestPosting`) | GET `topicId` → `{topic,forum,posts,subscribed,reactions,canEdit}`; list filters `forumId,tag,q,status,limit,offset,order`. POST actions: `create-topic`, `reply`, `edit-topic`, `delete-topic`, `move-topic`, `merge-topics`, `topic-flag`, `view`, `edit-post`, `delete-post`, `replace-attachments`, `post-status`, `answer`, `react`, `bookmark`, `follow`, `subscribe`, `revisions`; 503 when Assembly is disabled |
| `/api/assembly/search` | GET | Public/session-aware | `q`, optional `tag`, `type`, `offset`; `view=tags` lists tags; scoped to accessible forums |
| `/api/assembly/members` | GET, POST | GET public/session-aware; POST signed-in user + capabilities | GET `view=list|groups|me|profile|bookmarks|manage-members` (`manage-members` needs `manage_members`). POST `{action:"update-profile"|"follow"|"activity-read"|"activity-delete"|"rebuild-stats"|"save-group"|"delete-group"}` |
| `/api/assembly/subscriptions` | GET, POST | Token or signed-in user | GET own topic/forum subscriptions (auth) or `?confirm_key=` token lookup; POST `{action:"confirm"|"unsubscribe"}` via token, or authenticated subscribe/unsubscribe operations |
| `/api/assembly/phrases` | GET, POST, DELETE | GET public; writes `manage_settings` | GET `locale` → `{locale,phrases,values}`; POST/DELETE save/remove localized Assembly UI phrases |
| `/api/assembly/prefixes` | GET, POST, DELETE | GET list; writes `manage_forums` or `moderate_content` | Topic prefixes; POST actions `create|save|upsert`, `update`, `delete|remove`, `reorder` |
| `/api/assembly/attachments` | POST, DELETE | Signed-in user + forum `attach` capability | POST multipart `file,forumId,topicId?` → `{id,media_id,filename,mime,size,url:"/api/assembly/attachments/{id}"}` (private media, pending-upload cap); DELETE `?id=` own unattached upload |
| `/api/assembly/attachments/{id}` | GET | Post visibility + uploader | Serves a private attachment file |
| `/api/assembly/reports` | GET, POST | Signed-in user; moderation actions `moderate_content` | GET moderation report list (`moderate_content`); POST create report for an accessible topic/post, or `{action:"resolve"}` as moderator |
| `/api/assembly/transfer` | GET, POST | `manage_settings` + `manage_forums` | GET downloadable JSON transfer bundle; POST `{bundle,mode:"upsert"|"replace",dryRun?}` (default `dryRun:true`, 2 MB limit) → plan/apply result |

### 12.11 Learning / LMS

Learning is the LMS subsystem (`ry_learning_*` tables) with course/instructor/admin access controls.

| Path | Methods | Access | Contract |
| --- | --- | --- | --- |
| `/api/learning/courses` | GET, POST | GET public/session-aware; POST instructor or course manager | GET lists published courses by default (managers may filter any `status`); filters `categoryId,instructorId,q,limit,offset,order`; `id|slug` → `{course,curriculum,canManage}`. POST actions `save-course`, `duplicate-course`, `delete-course`, `save-section|delete-section`, `save-lesson|delete-lesson`, `save-quiz|delete-quiz`, `save-assignment|delete-assignment`, `save-question|delete-question`, `questions`, `curriculum` |
| `/api/learning/progress` | GET, POST | GET public/session-aware; POST signed-in user (instructor/admin for grading/management) | GET `action=dashboard` (empty lists anonymous), `enrollments`, `certificates`, `verify-certificate`, `attempts`, `submissions` (instructor/admin), `assignments`, `curriculum`, `lesson-notes`. POST actions `enroll`, `update-enrollment` (instructor/admin), `delete-enrollment` (admin), `reset-progress`, `complete-lesson`, `start-attempt`, `submit-attempt`, `grade-attempt` (instructor/admin), `submit-assignment`, `grade-assignment` (instructor/admin), `certificate-revoke` (admin), `notify-read`, `save-note` |
| `/api/learning/addons` | GET, POST | GET public/session-aware; POST signed-in user + role checks | GET `action=settings|bundles|bundle|plans|subscriptions|collections|content-items|reviews|analytics|gradebook|grade-scales|email-templates|email-queue|prerequisites|questions|notification-preferences` (`analytics`/`gradebook` instructor/admin; `email-*` admin; preferences auth). POST `save-settings|save-plan|delete-plan|save-grade-scale|save-email-template` admin; bundles/collections/content items/prerequisites instructor/admin; `enroll-bundle`, `subscribe`, `cancel-subscription`, `save-review`, `toggle-wishlist`, `ask-question`, `save-notification-preference`, `mark-notifications-read` signed-in user |
| `/api/learning/checkout` | GET, POST | GET public; POST `start` signed-in user, `verify` session-aware | GET `courseId` → price/checkout info; POST `{action:"start",courseId,callbackUrl?}` (relative callback, defaults `/learning/my`) starts payment; `{action:"verify",orderId,authority}` verifies it |

### 12.12 Public helper endpoints (profile fields, Network Gallery, Chat Desk)

| Path | Methods | Access | Contract |
| --- | --- | --- | --- |
| `/api/public/profile-fields` | GET, OPTIONS | Public | `audience=register|dashboard` (default `register`) → `{fields}` (see section 12.3) |
| `/api/socialfeeds/public` | GET | Public | `slug` → `{feed,items,total}` for a published Network Gallery feed; applies `layout/theme/columns/limit/size/sort/offset` query overrides, display filters (`hide_media`, `include_media`, `allow_hashtags`, `block_hashtags`), `disableSandbox` gating for custom CSS/JS and consent settings; 404 if missing/unpublished |
| `/api/chatdesk/public` | GET, POST | Public | GET `path` (`/`) and `surface=widget|product` → `{hidden,agents,settings,commerce}` with per-agent availability and path display rules; POST `{action:"event",agentId?,eventType?,pageUrl?,pageTitle?,channelValue?,meta?}` logs a Chat Desk click event |

## 13. PostgreSQL schema and relationships

### 13.1 Connection rules

- PostgreSQL is the only application database. Redis is not required.
- `lib/db.ts` uses `pg`, a pool of up to 10 connections, parameterized queries and transaction-bound connections through AsyncLocalStorage.
- Migrations initialize through a database advisory lock and `schema_migrations`; version 1 applies the base schema. Numbered forward-only migrations run through version 30 (v18–v30 described below), followed by the platform migration arrays applied from `lib/db.ts` (`DISCOVERY_MIGRATIONS`, `POST_PASSWORD_MIGRATIONS`, `IMAGE_MIGRATIONS`, `ASSEMBLY_MIGRATIONS`, `LEARNING_MIGRATIONS`, `SOCIAL_FEED_MIGRATIONS`, `CHATDESK_MIGRATIONS`, `MCP_MIGRATIONS`, `ACCESS_KEY_MIGRATIONS`, `AUDIT_MIGRATIONS`, `TWO_FACTOR_MIGRATIONS`, `PROFILE_FIELD_MIGRATIONS`, `HIGH_TRAFFIC_INDEXES`, `SMS_AND_V52_REMEDIATION`); the highest numbered migration version is currently 50 (SMS/2FA security migrations). Check `lib/db.ts` for the exact current set before assuming a schema state. Migrations are not a rollback mechanism: take a PostgreSQL backup before upgrading.
- Current migration responsibilities include: v2 order access tokens; v3–v4 moderation/modeling; v5 slug history; v6 destination shipping/tax; v7 SMS and order consent; v8–v9 access/OTP/reset state; v10 native naming and user metadata; v11–v14 mail control/local mailbox/session/theme-delivery audit; v15 mobile/notification/package state; v16–v17 multilingual content and translation services; and the Phase 8 migrations below.
- **v18** creates `tickets`, `ticket_messages` and `contact_messages`; **v19** creates `referral_codes` and `referral_attributions`; **v20** creates `payment_attempts`; **v21** creates `linked_identities`, adds `users.telegram_auth_at` and makes `users.email`/`users.password_hash` nullable for Telegram-native identities; **v22** adds `linked_identities.last_init_hash`; **v23** rewrites stored theme/theme-pack/theme-license slugs to canonical values and renames model indexes; **v24** adds durable Telegram replay records; **v25** adds scoped OTP metadata; **v26** adds payment/refund idempotency and coupon reservations; **v27** removes unsafe legacy staff broadcasts; **v28** adds `ticket_reads`; **v29** indexes contact rate-limit lookups; **v30** adds `order_event_deliveries` for idempotent payment-confirmation email, SMS and customer notification delivery.
- Do not run a second automatic schema initializer with a different table design from a frontend project.
- Connect through server `DATABASE_URL` only. Browser code has no SQL connection contract.
- Backend functions maintain revisions, term synchronization, session expiry, order stock/sales, coupons and download file grants. Read/write through those functions and APIs rather than bypassing their invariants.

### 13.2 Storage type conventions

- Entity `id` fields normally use INTEGER identity primary keys. IDs are independent per table.
- Currency/rating aggregates generally use NUMERIC(18,4). The server converts numeric and int8/count results to JavaScript numbers.
- Most timestamps are ISO strings in TEXT columns, not native PostgreSQL timestamp columns. `schema_migrations.applied_at` is TIMESTAMPTZ.
- JSON fields below are serialized TEXT, **not JSONB**. API/server hydration parses them into objects/arrays.
- Flags commonly use INTEGER 0/1, not SQL BOOLEAN.
- Parentless hierarchy uses `parent_id=0`. Many guest store IDs use 0; nullable fields are separately listed.
- Foreign-key constraints cover selected ownership relations only. A logical relation in the diagram is not a claim that SQL enforces it.

### 13.3 Logical relationship map

```text
users.id
  ├─ posts.author_id
  ├─ comments.user_id (nullable guest)
  ├─ media.uploaded_by (nullable)
  ├─ sessions.user_id
  ├─ revisions.author_id (nullable)
  ├─ orders.customer_id (0 guest)
  ├─ customer_profiles.user_id
  ├─ reviews.user_id (0 guest)
  ├─ downloads/download_tokens.user_id (0 guest)
  ├─ tickets.user_id / ticket_messages.author_id
  ├─ notifications.user_id (null for public broadcasts)
  ├─ referral_codes.user_id / referral_attributions.referred_user_id
  ├─ linked_identities.user_id
  └─ payment_attempts.order_id → orders.id

posts.id
  ├─ comments.post_id
  ├─ revisions.post_id
  ├─ postmeta.post_id
  ├─ posts.parent_id
  └─ term_relationships.post_id, ONLY taxonomy category/tag
posts.featured_media_id → media.id

products.id
  ├─ products.parent_id (variation → parent)
  ├─ products.children JSON (grouped → child IDs)
  ├─ cart_items.product_id / variation_id
  ├─ order_items.product_id / variation_id
  ├─ reviews.product_id
  ├─ downloads/download_tokens.product_id / variation_id
  └─ term_relationships.post_id, ONLY taxonomy product_cat/product_tag

terms.id → term_relationships.term_id
menus.id → menu_items.menu_id
menu_items.id → menu_items.parent_id
orders.id → order_items/order_notes/order_refunds/payment_attempts.order_id
tickets.id → ticket_messages.ticket_id
download_tokens.token → download_token_files.token
ry_cart cookie → cart_items.cart_key
one-release fallback: absent ry_cart can be initialized from wc_cart, copied to ry_cart, then the legacy cookie is no longer used
rm_session cookie → sessions.token → users.id
```

### 13.4 Critical taxonomy namespace warning

`term_relationships.post_id` is overloaded: it represents either `posts.id` or `products.id`. The taxonomy distinguishes the namespaces:

- publishing: `category`, `tag`;
- commerce: `product_cat`, `product_tag`.

A product and a post can both have ID 7. Do not join relationships based on numeric ID alone. Include the expected taxonomy whenever resolving relationships. Do not add an unconditional foreign key from `term_relationships.post_id` to `posts.id`.

Current post/product deletion code can delete relationships broadly by ID, creating a collision-related data-loss risk. Fixing that is a separate backend migration/hardening task. A frontend document must not imply that this shared join table already has safe independent namespace constraints.

### 13.5 Core table/column dictionary

`PK` identifies primary key fields; `JSON text` means serialized JSON stored in TEXT. Column names below are actual application schema names.

#### Publishing, identity and navigation

| Table | Columns | Key/relations and frontend use |
| --- | --- | --- |
| `users` | `id,username,email,password_hash,display_name,role,bio,created_at,mobile,telegram_auth_at` | PK `id`; v8 adds nullable unique mobile; v21 makes email/password nullable for Telegram-native users; password hash private; public author DTO is a subset |
| `posts` | `id,type,title,slug,content,excerpt,status,author_id,parent_id,featured_media_id,comment_status,sticky,format,menu_order,created_at,updated_at,published_at,lang,translation_id` | PK `id`; `content` JSON text; `featured_media_id,published_at` nullable; v16 language fields; pages/articles share IDs |
| `terms` | `id,taxonomy,name,slug,description,parent_id,lang,translation_id` | PK `id`; separate taxonomy namespaces; v16 language/translation fields; term slug index is not a universal unique constraint |
| `term_relationships` | `post_id,term_id` | Composite PK; overloaded entity reference; taxonomy-aware joins required |
| `comments` | `id,post_id,user_id,author_name,author_email,author_url,content,status,parent_id,created_at` | PK `id`; nullable `user_id`; public UI uses approved subset and omits email |
| `media` | `id,filename,stored_name,mime,size,width,height,alt,caption,title,uploaded_by,created_at,lang,translation_id` | PK `id`; nullable dimensions/uploader; v16 language fields; `url` is hydrated, not a stored column |
| `options` | `name,value` | PK text `name`; settings stored as string or serialized JSON; arbitrary option values are not public configuration |
| `menus` | `id,name,location` | PK `id`; header convention `location=primary` |
| `menu_items` | `id,menu_id,label,url,type,object_id,parent_id,position` | PK `id`; nullable `object_id`; position comes from saved array order |
| `sessions` | `token,user_id,created_at,expires_at` | PK text secret `token`; expiry index; server authorization only |
| `revisions` | `id,post_id,title,content,author_id,created_at,moderation_state` | PK `id`; nullable author; JSON text content; no dedicated public revisions API |
| `postmeta` | `id,post_id,key,value` | PK `id`; nullable value; no generic public meta API contract |
| `schema_migrations` | `version,applied_at` | PK `version`; server migration ledger, not UI content |

#### Commerce and customers

| Table | Columns | Key/relations and frontend use |
| --- | --- | --- |
| `products` | `id,type,parent_id,name,slug,description,short_description,status,sku,regular_price,sale_price,price,stock_status,stock_quantity,manage_stock,virtual,downloadable,featured,catalog_visibility,weight,images,attributes,default_attributes,children,files,download_limit,download_expiry,tax_status,rating_count,average_rating,total_sales,created_at,updated_at,length,width,height,shipping_class,tax_class,moderation_state` | PK `id`; v4 moderation; v6 dimensions/classes; nullable sale price/stock quantity; image/attribute/child/file arrays are JSON text; stock nonnegative constraint |
| `orders` | `id,number,status,customer_id,billing,shipping,payment_method,payment_method_title,transaction_id,currency,discount_total,shipping_total,cart_tax,total,total_tax,customer_note,refunded_total,created_at,updated_at,paid_at,access_token,shipping_method,shipping_method_title,shipping_tax,tax_lines,sms_opt_in` | PK `id`; unique display number; billing/shipping/tax lines are JSON text; access_token added by v2 is private; v6 shipping/tax; v7 SMS opt-in; nullable `paid_at` |
| `order_items` | `id,order_id,product_id,variation_id,name,quantity,subtotal,total,tax,sku,tax_class` | PK `id`; FK order with cascade; v6 snapshots the tax class; immutable order-line snapshot rather than always current product display |
| `order_notes` | `id,order_id,author,content,is_customer_note,created_at` | PK `id`; FK order with cascade; distinguish customer note from internal note |
| `order_refunds` | `id,order_id,amount,reason,created_at` | PK `id`; FK order with cascade; manual accounting record, not proof of an automatic gateway refund |
| `payment_attempts` | `id,order_id,provider,authority,ref_id,amount,status,request_payload,callback_payload,error,created_at,verified_at` | v20 audit trail for gateway round-trips; authority unique per provider when present; states `requesting,pending,verifying,paid,failed`; payloads are private and server-side |
| `order_event_deliveries` | `order_id,event,channel,status,attempts,claimed_at,completed_at,error,created_at` | v30; composite PK `(order_id,event,channel)`; durable payment-confirmation email/SMS/notification claims; `sent` rows never resend and stale `sending` claims retry |
| `coupons` | `id,code,discount_type,amount,description,usage_limit,usage_count,individual_use,free_shipping,minimum_amount,maximum_amount,product_ids,category_ids,expiry_date,enabled,created_at` | PK `id`; unique/lowercase code index; JSON text ID arrays; nullable expiry date |
| `cart_items` | `cart_key,product_id,variation_id,quantity,created_at` | Composite PK `(cart_key,product_id,variation_id)`; quantity > 0; key comes from HttpOnly `ry_cart`, not a user ID or client-submitted cart selector |
| `reviews` | `id,product_id,user_id,author_name,author_email,rating,content,status,verified,created_at` | PK `id`; 0 guest user; approved rating aggregates; omit email publicly |
| `customer_profiles` | `user_id,billing,shipping` | PK `user_id`; JSON text addresses; authenticated customer-only data |
| `shipping_classes` | `id,name,slug,description,created_at` | v6; unique slug; optional product shipping classification |
| `shipping_zones` | `id,name,zone_order,created_at,updated_at` | v6; destination-zone ordering |
| `shipping_zone_locations` | `id,zone_id,location_type,location_code` | v6; country/state/city/postcode matching rules |
| `shipping_zone_methods` | `id,zone_id,method_type,title,enabled,settings,method_order` | v6; flat-rate, free-shipping and pickup methods; settings JSON text |
| `tax_classes` | `id,name,slug,created_at` | v6; unique slug; optional product tax classification |
| `tax_rates` | `id,tax_class,country,state,postcode,city,rate,name,priority,compound,shipping,created_at` | v6; destination/class rates with priority, compound and shipping-tax behavior |
| `notifications` | `id,user_id,kind,level,title,body,url,dedupe_key,read_at,created_at` | v15; nullable user for broadcasts; `read_at` nullable; owner-scoped read state |
| `tickets` | `id,user_id,subject,status,priority,order_id,assigned_to,last_reply_at,created_at,updated_at` | v18; customer owner; statuses `open,pending,resolved,closed`; priorities `low,normal,high` |
| `ticket_messages` | `id,ticket_id,author_id,author_role,body,attachment_ids,created_at` | v18; ticket FK cascade; attachment IDs JSON text; staff/customer authorship |
| `ticket_reads` | `ticket_id,user_id,last_read_message_id,read_at` | v28; composite PK `(ticket_id,user_id)`; viewer-specific unread baseline for customer and staff conversations |
| `contact_messages` | `id,name,email,subject,message,ip,handled,created_at` | v18; durable public-contact inbox record; `ip`/handling state are administrative data |
| `referral_codes` | `code,user_id,created_at` | v19; one code per user |
| `referral_attributions` | `id,code,referrer_user_id,referred_user_id,source,created_at` | v19; unique referred user prevents repeated attribution; registration source is `register` |
| `linked_identities` | `id,user_id,provider,provider_id,username,avatar_url,created_at,last_init_hash` | v21/v22; unique provider identity; replay hash private; current provider is Telegram |

#### Downloads, subscribers and mail

| Table | Columns | Key/relations and frontend use |
| --- | --- | --- |
| `downloads` | `id,product_id,variation_id,user_id,email,ip,method,files,created_at` | PK `id`; JSON text filename log; issuance/tracking record, not an entitlement URL |
| `download_tokens` | `token,product_id,variation_id,user_id,email,expires_at,used_at,created_at` | PK secret text token; nullable `used_at`; current initiation can bind target variation as product_id with variation_id=0, so resolve via server rather than inventing token SQL |
| `download_token_files` | `token,file_index,consumed_at` | Composite PK; token FK with cascade; nullable consumption timestamp; zero-based file grant |
| `subscribers` | `id,email,name,source,subscribed,created_at` | PK `id`; unique email; source includes newsletter/admin/capture workflow; no public list |
| `email_log` | `id,to_email,subject,heading,body,type,created_at,status,message_id,error` | PK `id`; real SMTP status/error metadata; message bodies can contain secrets/PII; administrator only |

#### Migration-added publishing, language and platform state

| Tables | Migration | Relationship/use |
| --- | --- | --- |
| `post_slug_history` | v5 | `post_id,slug,created_at`; preserves renamed public slugs for 301 resolution |
| `sms_contacts`, `sms_archive`, `sms_product_meta`, `sms_queue` | v7 | Product contacts, dispatch archive, per-product settings and retry queue; not a public messaging API |
| `user_meta` | v10 | Per-user `(user_id,key,value)`; never expose arbitrary values |
| `theme_asset_logs`, `theme_installations`, `package_installs` | v14/v15 | Vendor delivery audit and package installation state; packs/licenses themselves are stored in `options` |
| `api_tokens`, `device_tokens`, `server_sites` | v15 | Mobile bearer-token hashes/scopes, device registration and configured remote-site records; all server-private or role-scoped |
| `languages`, `language_strings` | v16 | Language definitions/UI overrides; `posts`, `terms` and `media` carry `lang` plus shared `translation_id` |
| `translation_services`, `translation_usage`, `language_fallbacks`, `slug_translations`, `user_languages`, `translation_imports` | v17 | Provider configuration, fallback chains, translated structural slugs, authoring capabilities and import previews; provider credentials are private |
| `access_otp`, `access_blocks`, `access_password_resets` | v8/v9 | Authentication codes, blocked identifiers and single-use reset hashes; never public DTOs |
| Modeling tables (`model_*`) | v3/v4/v10/v23 | Custom content/workflow state and native index names; use the modeling APIs rather than frontend SQL |

There is also `order_number_sequence`, starting at 1001, separate from order ID generation. A PostgreSQL database backup plus persistent media/download storage backup is required for real recovery; the content-export API is not a substitute.

### 13.6 Settings persistence names

- Publishing settings: individual names in `options`, read through `getSettings`/`getOption`.
- Commerce settings: `options.name="shop_settings"`, serialized JSON merged with `SHOP_DEFAULTS`.
- Download settings: `options.name="downloads_settings"`, serialized JSON merged with `DOWNLOADS_DEFAULTS`.
- Applied cart coupon: internal option name `shop_cart_coupon_${cart_key}`.
- Per-product download overrides currently live in `downloads_settings.indy_items`, keyed by string product ID. Do not assume a generic product-meta REST endpoint controls them.

`disable_ecommerce` is a download/settings rule surfaced by the storefront settings endpoint; `enable_downloads` comes from commerce settings. Use the public resolved flags, not a guessed table column on each product.

## 14. Adding and selecting a new theme

### 14.1 What a theme currently means

Rayomand has three supported presentation paths:

1. **Built-in/declarative themes** — validated data in `lib/theme/builtin.ts` and `lib/theme/spec.ts` controls design tokens, layout variants and ordered homepage sections. Installed JSON packs use the same renderer and validator.
2. **Coded themes** — developer-authored React shells registered in `lib/theme/coded.ts`; they are compiled with the application and selected by stable slug. Uploaded packages do not execute arbitrary React source inside the integrated app.
3. **Separate frontend packages** — package format v1 supports T1 declarative themes, T2 prebuilt static frontends and T3 separately supervised Node frontends. T4 packages for another CMS are rejected and require an adapter.

Current canonical built-in slugs/display names:

| Stored slug | Display name | License |
| --- | --- | --- |
| `meadow` | Meadow | Free |
| `sandstone` | Sandstone | Free |
| `evening` | Evening | Free |
| `classic` | Linen | Free |
| `aurora` | Aurora | Premium |
| `monograph` | Monograph | Premium |

The former `twentytwentyfive`, `twentytwentyfour` and `twentytwentythree` slugs remain permanent resolver aliases for `meadow`, `sandstone` and `evening`; new integrations must use the canonical slugs. Premium themes require an active matching license. `GET /api/content/themes` lists definitions with `active` and `unlocked`; administrator `POST {activate: slug}` selects a known theme, and unknown or locked themes are rejected.

### 14.2 Adding a design

For an integrated palette/layout, add a trusted built-in or validated declarative pack and activate it through **Studio → Appearance → Themes**. Preserve `LanguageProvider` and `StoreProvider`, reuse the documented CMS reads/writes, and scope public CSS so Studio/editor/login controls are unchanged. A palette alone does not create new route layouts; changing the integrated React layout is an application code change.

Existing theme/package routes:

- `GET/POST/DELETE /api/content/themes/packs` — `GET` is public (lists installed declarative pack summaries); `POST` (install/replace a JSON declarative pack) and `DELETE` (remove an installed pack) are administrator-only.
- `POST /api/content/themes/upload` — administrator; multipart `file` plus optional `confirm_server_code`; validates package format v1, manifest, declared file hashes, entry presence, safe paths and size limits before installation.
- `GET/POST /api/content/themes/vendor` and `POST /api/content/themes/install` — administrator; configure an operator vendor, activate a serial, download and install a package.
- `GET/POST/DELETE /api/content/themes/licenses` — administrator; manage product licenses and engine mode.
- `GET/POST/DELETE /api/content/themes/frontend` — administrator; inspect, switch or clear which installed prebuilt front-end serves the public site.
- `GET /api/public/frontend` and `GET/OPTIONS /api/public/profile-fields` are public reads (sections 12.3 and 12.12).

T1 installs a declarative theme and activates it immediately; T2 installs static files under `public/frontends/<slug>/` (with injected `config.js`) and is activated immediately on upload; T3 writes a separate server package and requires explicit administrator confirmation before third-party Node code may be installed. T3 is recorded for an operator to supervise; it is not automatically executed by the CMS web process and `start.command` is never launched by the app. T4 is rejected with an adapter explanation.

### 14.3 Package and trust boundaries

Package format v1 uses a `manifest.json` with stable slug, version, `install_class`, CMS major version, entry/start metadata where required, and a SHA-256 for every payload file. Validation rejects undeclared or missing files, hash mismatches, traversal/absolute paths, unsupported compression, excessive entry counts and expanded size. Install writes are recorded in `package_installs`; T2/T3 use staging directories before replacing an existing frontend.

Hashes establish archive integrity, not vendor trust. License/serial validation and administrator confirmation are separate trust decisions. Never extract or execute an unreviewed visitor upload, never treat a package as permission to read secrets, and never claim a T4 package is compatible without a tested adapter.

### 14.4 Required visual and functional coverage

A compatible complete public template must include:

- Header/site identity, real primary navigation, language switch, search and optional basket/account controls.
- Homepage, article/page detail, publishing archives and intentional no-content states.
- All current block types with responsive media, readable typography and safe HTML policy.
- Catalog filters/search/sort/pagination; product images/price/stock/reviews/related products.
- Valid variation selection and grouped child presentation.
- Basket editing/coupon/shipping totals and checkout with real manual-payment instructions.
- Correct unpaid/paid/status receipt labels and authorized account screens.
- Download offer/login/capture/selection/direct/email/redirect/PDF/expired-token states.
- Newsletter form when enabled, without false consent or mail-delivery claims.
- Footer with configured policy/content links rather than fabricated legal pages.
- 404, unavailable product, authorization failure, service error and offline/network uncertainty states.

## 15. Fresh publication, caching, SEO and UI requirements

### 15.1 Publication freshness

The existing public pages/API handlers generally use `dynamic="force-dynamic"`. Published changes become visible on a new request; this is not a WebSocket/push notification promise for an already-open page.

For the fastest reliable integration:

- Server data reads happen per public request.
- API fetches that must stay fresh use `cache: "no-store"`.
- Do not hard-code an article/product list at build time using `generateStaticParams` and then assume later publications appear automatically.
- Refresh browser query state after successful mutations or language changes.
- When admin publishes/updates content, subsequent visitor loads must read the updated database without rebuilding the website.
- Publishing a `future` status does not automatically schedule a worker to switch it to `publish`. Do not expose future posts merely because a date has passed.

If adding ISR/CDN caching, **Requires backend/infrastructure work:** define explicit invalidation on article/page/product/menu/settings writes. Invalidate detail, list, archives, related items, home, feed and sitemap where relevant. TTL-based refresh is an alternative, but document its maximum delay rather than calling it immediate publication.

Never shared-cache personalized product `state`, cart, checkout, order/account responses or download token/file responses. Setting browser fetch `no-store` alone does not configure every reverse-proxy/CDN cache.

### 15.2 SEO and index boundaries

- Render article/page/product content on the server for indexable pages when possible.
- Generate title, description, canonical URL and Open Graph image from authorized published records, not from a second mock content source.
- Use `/read/{slug}` and `/collection/items/{slug}` canonicals.
- Verify visibility before generating metadata; private titles should not leak through metadata even if page rendering rejects the body.
- Product structured data must reflect the real price/currency/stock/reviews; do not fabricate ratings or paid order outcomes.
- `blog_public=false` is implemented by `/robots.txt`: crawlers receive `Disallow: /` and no sitemap reference.
- `/sitemap.xml` is implemented from published/allowed posts, pages, terms, authors and visible products, with multilingual alternates for real translation groups. JSON-LD is emitted by the native article/product metadata layer and must continue to reflect real records only.
- Exclude `/studio`, `/api`, sign-in/account/basket/checkout, keyed receipts, token landing pages and protected files from indexing as appropriate; the native robots route already disallows the main private/transactional prefixes.
- Do not publish email addresses, access tokens or internal notes in structured data.
- Locale selection changes interface copy and, when real translated records exist, language-aware canonical/hreflang routes. Do not invent translated canonical pairs for untranslated content.

### 15.3 Brand and assets

- Service identity is **Rayomand CMS**. The site's editable `site_title` may be used as public site identity; administrative and product-service surfaces should use the same native identity.
- Original logo: `/rayomand-logo.png`, with transparent background.
- Use an image with `object-fit: contain`; do not add an opaque black tile behind the artwork.
- Existing assets: `/favicon.ico`, `/rayomand-icon-32.png`, `/rayomand-icon-192.png`, `/rayomand-apple-icon.png`.
- Preserve root metadata/icon declarations when adding a theme.
- Avoid font downloads from third-party services when the bundled Persian font suffices.

### 15.4 Responsive/accessibility standards

- Functional phone/tablet/desktop layouts in both directions; no unintended horizontal overflow.
- Semantic navigation, headings, main/footer landmarks, labels and real buttons for actions.
- Keyboard access, visible focus, modal focus management/escape behavior and meaningful alerts/status announcements.
- Alt text and readable contrast; image placeholders must not substitute fake product imagery.
- Respect `prefers-reduced-motion`; modern micro-animations should not block interactions or hide errors.
- Loading, empty, error and disabled states for every API-driven feature.
- Long Persian/English names, mixed-direction email/SKU, missing images and zero prices must be usable.
- Avoid broad CSS selectors that break Studio/editor controls.

## 16. Explicit backend extensions and release blockers

### 16.1 Formerly proposed adapters — now implemented

The three adapters formerly listed here as proposals (`GET /api/public/site`, `GET /api/public/content?slug={slug}&type={post-or-page}`, `GET /api/public/creators/{username}`) are now implemented and documented in section 12.3. A frontend may call them. They still expose a narrow public projection; do not assume any additional adapter endpoint exists unless it is listed in section 12.

### 16.2 Current safety gaps requiring backend attention

Do not claim production security solely because a new theme hides unsafe UI fields.

| Observed source limitation | Required release action |
| --- | --- |
| Public post/page list and detail APIs and server-rendered archives are publication-filtered. Contributor+ content/mobile APIs intentionally expose nonpublished records by role. | Do not reuse staff-capable endpoints as public DTOs. |
| Public comment detail is unauthenticated/session-aware but now restricts non-managers to `approved` comments on visible published content and redacts `author_email`; comment creation checks the target post is published/visible and comments open, and validates `parent_id` (same post, approved parent for non-managers). Review creation still accepts an existing product and auto-approves. | Keep the comment restrictions and parent checks; enforce an explicit review-moderation policy. |
| Dedicated `/api/public` routes use reduced author DTOs, but general content/comment/review responses still expose emails; storefront products expose `files[].file`; customer-visible order responses include internal notes. | Apply context-specific safe projections at every public/customer boundary. |
| Direct product detail rejects nonpublished products, but still accepts `catalog_visibility=hidden`; variation/grouped hydration includes children without status/visibility filters. | Apply one public visibility policy to direct, metadata, list, and nested reads. |
| `/api/downloads/token` validates token state and product existence before returning metadata, while `/api/downloads/file` also requires publication. | Use a shared publication/visibility check before metadata delivery. |
| HTML sanitizer is regex-based | Vetted parser sanitizer, safe URL validation and an appropriate CSP; safe fallback before enabling HTML |
| CSRF is enforced globally: `middleware.ts` runs `csrfGuard` from `lib/security/csrf.ts` (double-submit `x-csrf-token` header issued by `GET /api/csrf`) on state-changing `/api/` requests; public auth routes (login/OTP/setup) are deliberately exempt | Keep the exemption list minimal and test every new state-changing route against `csrfGuard` |
| Cart cookie currently lacks Secure | Harden production cookie transport with HTTPS/Secure; preserve HttpOnly and scoped forwarding |
| A global fixed-window limiter runs in `middleware.ts` via `lib/security/rate-limit.ts`: `auth` 20/min covering `/api/auth/`, `/api/access/` and `/api/sms/hub/otp/`; `write` 120/min; `read` 600/min; MCP `Bearer rma_…` 60/min (`RAYOMAND_MCP_RATE_PER_MIN`). State is per runtime instance, not shared across load-balanced nodes. | Move the window counters to a shared store when running multiple instances; keep the scoped OTP controls as defense in depth. |
| Overloaded term relation IDs and broad deletion risk | Taxonomy-scoped deletion and/or reviewed namespace migration |
| Download grants persist array indexes into mutable `products.files`; ZIP silently omits unreadable selected members and consumes their grants when another member succeeds. | Bind tokens to immutable file IDs/versions and make selected-set ZIP delivery all-or-nothing. |
| Next middleware denies direct `/downloads/*`, and the bundled `next start` path preserves that boundary. Protected files still reside under `public/downloads`, so any static/proxy service serving that root directly bypasses application authorization. Localized `/{lang}/downloads/*` rewrite paths also need testing. | Preserve denial at every layer, close localized rewrite paths, and move protected goods outside generic public roots. |

Any backend hardening performed by the implementing AI should be explicit, scoped, tested and reported separately from theme styling. Do not silently rewrite database identifiers or invalidate existing sessions/tokens without a reviewed migration.

### 16.3 Additional features that need deliberate implementation

- Checkout idempotency keys and guest uncertain-outcome recovery.
- True scheduled publishing and publication events.
- Object-storage downloads, immutable file IDs, large-file streaming and resume/range support.
- Consent tracking, verified newsletter opt-in and self-service unsubscribe.
- (Implemented) Public site bootstrap, exact type/slug content and author adapters are now live at `/api/public/site`, `/api/public/content` and `/api/public/creators/{username}` (section 12.3). The `/api/public/slug-map` endpoint still returns translated structural segments, not full content resolution.

These must not appear as working frontend controls backed by guessed routes.

## 17. Implementation examples

The examples demonstrate current contracts and explicit design choices. They do not seed records or implement the proposed adapters.

### 17.1 Same-origin JSON client preserving workflow flags

```ts
type ApiErrorPayload = {
  error?: string;
  message_key?: string;
  code?: number;
  require_login?: boolean;
  capture_required?: boolean;
  limit_reached?: boolean;
  redirect_url?: string;
};
class CmsRequestError extends Error {
  constructor(public status: number, public payload: ApiErrorPayload) {
    super(payload.error || `Request failed (${status})`);
  }
}
async function cmsJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!path.startsWith("/api/")) throw new Error("A same-origin CMS API path is required");
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  const payload = await response.json();
  if (!response.ok) throw new CmsRequestError(response.status, payload);
  return payload as T;
}
```

Use a separate binary/navigation flow for file downloads and export files. For production, handle non-JSON proxy/service failures separately rather than presenting a JSON parser exception to the visitor. The existing `lib/client.ts` can be reused; preserve extra download flags if designing a new wrapper.

### 17.2 Public list and product reads

```ts
const query = new URLSearchParams({
  status: "publish",
  page: String(page),
  per_page: "10",
});
const articles = await cmsJson<ContentList>(`/api/content/posts?${query}`);
const visibleArticles = articles.items.filter(post => post.status === "publish");

const catalogQuery = new URLSearchParams({page: String(page), per_page: "12"});
if (category) catalogQuery.set("category", category);
if (search) catalogQuery.set("search", search);
const catalog = await cmsJson<ProductList>(`/api/storefront/products?${catalogQuery}`);
const detail = await cmsJson<ProductDetail>(
  `/api/storefront/products/${encodeURIComponent(productSlug)}`
);
```

Use `articles.totalPages` for publishing and `catalog.pages` for products. This product detail call is session-aware; do not put it into a shared personalized-response cache.

### 17.3 Integrated server article/page lookup

This is a public visibility-aware data read, not a complete component file:

```ts
import {notFound} from "next/navigation";
import {getPostBySlug} from "@/lib/posts";

async function loadPublishedContent(slug: string) {
  const article = await getPostBySlug(slug, "post");
  const record = article || await getPostBySlug(slug, "page");
  if (!record || record.status !== "publish") notFound();
  return record;
}
```

Use the same publication check when generating metadata. Render with a secure block renderer as specified in section 7. Preserve current post-first collision precedence unless an explicit routing/uniqueness change is implemented. Do not serialize the full hydrated author into a client component when only display name/username/bio are needed.

Server `listPosts(...)` returns `{items,total}`, not the HTTP `ContentList` envelope. Compute pagination or use the route adapter deliberately; do not conflate the two types.

### 17.4 Basket mutation using loaded product IDs

```ts
const cart = await cmsJson<CartView>("/api/storefront/cart", {
  method: "POST",
  body: JSON.stringify({
    product_id: detail.product.id,
    variation_id: selectedVariation?.id ?? 0,
    quantity,
  }),
});
```

A variable product must have a selected valid variation before this request. Update the store context with the returned `cart`, not a locally calculated substitute.

### 17.5 Checkout and receipt navigation

```ts
const result = await cmsJson<{order: Order; email_warning?: string}>(
  "/api/storefront/checkout",
  {
    method: "POST",
    body: JSON.stringify({
      billing,
      shipping,
      ship_to_different: shipToDifferent,
      payment_method: selectedPaymentId,
      customer_note: customerNote,
      shipping_method: pickup ? "pickup" : undefined,
    }),
  }
);

if (selectedPaymentId === "zarinpal" || selectedPaymentId === "mock") {
  const started = await cmsJson<{redirectUrl: string}>(
    "/api/storefront/payments/start",
    {
      method: "POST",
      body: JSON.stringify({
        order_id: result.order.id,
        access_token: result.order.access_token,
      }),
    }
  );
  const destination = new URL(started.redirectUrl, window.location.origin);
  if (destination.origin !== window.location.origin) {
    throw new Error("Invalid payment destination");
  }
  window.location.assign(destination.toString());
  return;
}

const receiptQuery = new URLSearchParams({key: result.order.access_token});
if (result.email_warning) receiptQuery.set("email_not_sent", "1");
router.push(`/purchase/receipt/${result.order.id}?${receiptQuery}`);
```

Checkout only records an order. Online methods must follow the same-origin payment redirect and wait for the server-verified callback before showing payment success; manual/free methods can navigate to the keyed receipt. The start endpoint derives the provider from the stored order, so do not submit a provider override. Do not log `receiptQuery`, order access tokens or payment URLs, and do not add them to analytics.

### 17.6 Download union handling

```ts
type DownloadResult =
  | {type: "direct"; files: Array<{name: string; url: string}>; zip: {name: string; url: string} | null}
  | {type: "email"; message: string}
  | {type: "redirect"; url: string};

const result = await cmsJson<DownloadResult>("/api/downloads/download", {
  method: "POST",
  body: JSON.stringify({
    product_id: parentProduct.id,
    variation_id: selectedVariation?.id ?? 0,
    files: selectedOriginalFileIndexes,
    email,
    name,
  }),
});
if (result.type === "email") {
  showAcceptedMessage(result.message);
} else if (result.type === "redirect") {
  const destination = new URL(result.url, window.location.origin);
  if (destination.origin !== window.location.origin) throw new Error("Invalid download destination");
  window.location.assign(destination.pathname + destination.search);
} else {
  showExplicitDownloadLinks(result.files, result.zip);
}
```

`showAcceptedMessage` and `showExplicitDownloadLinks` represent UI functions you implement, not existing CMS APIs. Render download links as ordinary non-prefetched anchors, with an explicit user action, and do not navigate to both ZIP and individual files automatically.

For failed requests, branch on `CmsRequestError.payload.require_login`, `capture_required` or `limit_reached`. Do not discard the payload and reduce every workflow state to a generic toast.

### 17.7 Filesystem/media paths with a separate frontend

Public media URLs such as `/uploads/...` need the same-origin gateway route. Do not blindly prepend the internal database host or an internal service URL. Resolve returned API URLs against the configured public origin at the server/gateway boundary and validate the destination. Token/download URLs are returned by the CMS and must preserve their exact query parameters.

## 18. Local setup and deployment

### 18.1 Existing project baseline

- Next.js 14.2.15, React 18.3.1, TypeScript 5.4.5.
- Tailwind CSS 3.4.10.
- Node.js 24.15 or newer.
- PostgreSQL provided locally by the bundled Docker stack (`compose.yaml`), or any reachable PostgreSQL 14+ server addressed by `DATABASE_URL`.
- `pg`, Nodemailer and local Vazirmatn font dependency.
- Scripts: `dev`, `build`, `start`, `db:setup`, `test:commerce` (`test:woo` is a one-release alias).

From the application root:

```bash
npm ci
npm run db:setup      # writes/validates the single DATABASE_URL and checks reachability
npm run dev -- -p 3005
```

On Windows `start-local.cmd` installs dependencies when needed, runs database setup and starts development. Its default dev command does not guarantee port 3005; an explicit `-p` option selects that port.

Production:

```bash
npm run build
npm run start -- -p 3005
```

These are operator commands, not instructions to execute against an unrelated or populated database automatically.

### 18.2 Environment variables

There is exactly one user-facing database setting. The existing `.env.example` declares:

```text
DATABASE_URL
SETUP_TOKEN
MAIL_SESSION_SECRET
TWO_FACTOR_KEY
WEB_PORT
```

Optional advanced settings also present in `.env.example`:

```text
MAIL_SECRET_KEY
SESSION_SECRET
MAIL_DATA_DIR
MAIL_SMTP_PORT
MAIL_SUBMISSION_PORT
MAIL_SMTPS_PORT
MAIL_IMAP_PORT
MAIL_IMAPS_PORT
MAIL_POP3_PORT
MAIL_POP3S_PORT
```

`DATABASE_URL` is written in uppercase and must use the form `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`. The former split `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_PORT` variables are legacy: `install.sh`, `scripts/configure-docker.sh` and `setup-database.mjs` convert them into `DATABASE_URL` and remove them. Do not ask an operator to set the split values, and do not add new ones.

- `DATABASE_URL` is server-only, is sensitive because it contains the database password, and must target the intended database. Inside the bundled Docker stack its host is the Compose service name `postgres`; the official postgres `*_FILE` variables that consume it are internal implementation detail.
- `SETUP_TOKEN` is a one-time bootstrap secret checked only by `POST /api/auth/setup` while no CMS user exists. It is not a login token, database password, mobile bearer token or GitHub PAT, and it grants nothing after the first owner is created. Compose still requires it to be a non-empty private random value.
- `MAIL_SESSION_SECRET` signs webmail session cookies and is the primary key for encrypted at-rest mail settings; it also derives the default CSRF signing key (domain-separated) unless `SESSION_SECRET` is set. It is permanent: keep it private and unchanged, since rotating it invalidates webmail sessions and can make stored mail secrets unreadable unless they are re-entered.
- `TWO_FACTOR_KEY` is a required independent 32+ byte secret (`openssl rand -hex 32`) used only for 2FA AES-256-GCM secret sealing and recovery-code HMAC hashing. `configure-docker.sh`, `install.sh`, `provision-postgres.sh`, and `setup-database.mjs` generate it automatically when missing, and all three Compose variants require it. It is permanent once 2FA is enrolled: rotating or losing it makes existing encrypted 2FA secrets unreadable and recovery codes invalid.
- `SESSION_SECRET` is an optional dedicated override for CSRF signing only. Compose does not require or auto-generate it, and it is not used by 2FA.
- `MAIL_SECRET_KEY` is an optional advanced override for at-rest mail encryption only; normally leave it unset so `MAIL_SESSION_SECRET` is used.
- Do not reuse any of these values for another purpose.
- Local development defaults may use different database/user names and ports, but credentials are private generated/configured values. Do not infer production credentials from those names or copy secrets into this document.
- Outbound mail configuration lives in Studio → Mail (SMTP/mailbox settings), not in a frontend variable. To enable email workflows, a real sender/mailbox must be configured there.
- No `NEXT_PUBLIC_DATABASE_URL` or frontend database password is valid.
- A separate frontend might introduce a server-only CMS upstream origin setting; that is a new frontend deployment setting, not an existing secret automatically read by the CMS.

### 18.3 Production infrastructure requirements

- HTTPS is required for secure production sessions.
- Preserve request public origin and cookies across proxy/BFF boundaries.
- Persistent storage for uploads and protected downloads; containers with ephemeral filesystem alone are insufficient.
- No static-export-only deployment for the complete CMS: authentication, PostgreSQL, checkout, SMTP and downloads require a server runtime.
- Database backups, storage backups, migration monitoring and SMTP failure observability.
- No raw public serving of protected download folders.
- Ensure network/storage limits are adequate for buffered file/ZIP handling; do not promise large-file scalability without changes.
- Restrict caches/logs/analytics on personalized and bearer-token endpoints.
- Complete section 16 hardening before claiming the site is safe for an untrusted public production environment.

### 18.4 Test isolation

The main application database must not be seeded for theme testing. Use an isolated test database and fixtures; clean up only the database/files created by that test run. Do not reset/drop the main database, restore an archive over source or delete unfamiliar QA files.

Existing verification resources:

- `commerce-smoke.mjs`: real PostgreSQL/API/download/SMTP workflow checks; `npm run test:commerce` is canonical and `npm run test:woo` remains a one-release alias.
- `browser-smoke.mjs`: real browser publishing/commerce/localization checks.
- `npm run test:access`, `test:access:checkout`, `test:access:otp`, `test:access:telegram`, `test:access:security`, `test:referral`, `test:seo`, `test:sms` and `test:deploy`: the broader regression matrix.
- `scripts/mail-live-setup.ts`, `mail-live-test.ts` and `mail-negative-test.ts`: real SMTP/IMAP/POP3/DKIM checks against an explicitly isolated database, temporary mail-data directory and non-default local ports.

The commerce and SMS harnesses create throwaway databases from a local `DATABASE_URL`. Access, checkout, Telegram and referral scripts connect directly to the configured database and must be pointed at an explicit disposable QA database; the browser suite needs its own disposable QA server. Never run direct-database scripts against the operator's main database.

The native application has a successful production build and isolated PostgreSQL/SMTP/browser suite. A future theme implementation must rerun appropriate checks against its own changes; an earlier result is not a test of a yet-to-be-built template.

## 19. Acceptance tests and AI delivery checklist

### 19.1 Data and publishing

- [ ] Empty production database produces useful empty states without inserting sample records.
- [ ] Publish an article in an isolated test database; it appears on home/archive and `/read/{slug}` on the next fresh request without redeployment.
- [ ] Update title, slug, excerpt, blocks and featured media; correct data and URLs are shown.
- [ ] Draft/pending/private/future/trash bodies and titles are not exposed through public pages, metadata, feeds or proposed public adapters.
- [ ] Staff visiting the public website does not cause drafts to enter public caches.
- [ ] Published pages render as pages; post/page collision behavior is deliberate and tested.
- [ ] Topics/labels/creators query the right numeric identities and namespaces.
- [ ] Menu edits appear, order is correct and invalid/orphan links do not break navigation.
- [ ] Search result scope and pagination match the actual endpoints.
- [ ] Every supported block renders; unsafe HTML/URLs and unknown types are handled safely.
- [ ] Long content, missing images, null dimensions and empty taxonomy lists are usable.

### 19.2 Store and money

- [ ] Published visible products appear; unpublished and disallowed hidden/nested records are not leaked.
- [ ] Product changes appear on fresh request; no hard-coded sample catalog.
- [ ] Variable selection uses the actual child ID and correct price/stock/files.
- [ ] Grouped parent is not directly added to cart; unsupported external purchase behavior is not fabricated.
- [ ] Basket identity remains in the real cookie; another cart cannot be selected by a submitted ID/key.
- [ ] Quantity, removal, clear, coupon success/failure and shipping recalculate server totals.
- [ ] Zero price, sale-price null versus zero, unmanaged stock and stock errors are handled correctly.
- [ ] Disabled purchasing/guest checkout/coupons/payment methods produce correct UI and real server rejection.
- [ ] Manual-payment checkout creates an unpaid order, not a fake paid success.
- [ ] Free checkout, price/stock changes and concurrent submissions are tested.
- [ ] SMTP checkout failure still shows the created order and mail warning without duplicate checkout.
- [ ] Receipt uses `order.id`; guest key/owner/admin access works and unauthorized/email-only access fails.
- [ ] Internal notes/access keys/customer PII are not exposed through public DTOs or analytics.

### 19.3 Authentication, downloads and account

- [ ] Login/logout/me and enabled/disabled registration work with real sessions.
- [ ] Public registration cannot create elevated roles.
- [ ] English/Persian cookie and server/client UI stay in sync across refresh.
- [ ] Account access requires login; profile updates do not silently alter login identity.
- [ ] Reviews use server verification/moderation and hide email addresses.
- [ ] Download master switch, login/capture requirements, limits and exclusions are honored.
- [ ] Selected original file indexes remain aligned for variations and token metadata subsets.
- [ ] Direct, email and redirect success modes all use returned native URLs.
- [ ] Real SMTP acceptance and failure are distinguished from delivered-to-inbox claims.
- [ ] Normal file/ZIP consumption, expiry, missing files and replay 410 are tested.
- [ ] No download token URL is prefetched or spent by a preview/analytics fetch.
- [ ] PDF view policy and unreadable ZIP-member behavior are represented honestly.
- [ ] `/downloads/*` is denied even behind the deployment proxy/static layer.
- [ ] Newsletter enabled/disabled/repeated-email states work; consent is not falsely represented.

### 19.4 UI, routing and delivery

- [ ] All native public routes work and no new link/request uses removed classic-style paths.
- [ ] Studio/editor/commerce administration remains functional after CSS/layout changes.
- [ ] Transparent original logo and all favicon assets are preserved.
- [ ] Mobile/desktop English and Persian RTL layouts are browser-tested with no runtime exceptions or unintended overflow.
- [ ] Keyboard dialogs, focus, announcements, forms and reduced motion are verified.
- [ ] API service errors/non-JSON failures/uncertain checkout outcomes have useful real states.
- [ ] Public content is server-rendered or otherwise has a deliberate SEO strategy; indexing excludes private/sensitive routes.
- [ ] No secrets, session/cart tokens, order keys or private mail data enter delivered archives/public assets.
- [ ] Main database remains untouched; only owned isolated fixtures are cleaned up.
- [ ] Build, type checks, API tests and actual browser feature tests pass.
- [ ] Delivery lists implemented theme features, explicitly added backend changes and unresolved release blockers. Do not report an unsupported feature as complete.

## 20. Source navigation

Paths below are relative to the application root. These files are the source of truth if the application evolves beyond this snapshot.

| Concern | Source files |
| --- | --- |
| Schema and migrations | `lib/schema.ts`, `lib/db.ts` |
| Publishing entities/role ranks | `lib/types.ts` |
| Auth/session/permissions | `lib/auth.ts`, `lib/users.ts`, `lib/password.ts`, `app/api/auth/*/route.ts` |
| JSON/error helpers | `lib/api.ts`, `lib/client.ts` |
| Publishing queries/writes | `lib/posts.ts`, `lib/api-posts.ts` |
| Taxonomies/comments/media/menus | `lib/terms.ts`, `lib/api-terms.ts`, `lib/comments.ts`, `lib/media.ts`, `lib/menus.ts` |
| Publishing settings/theme definitions | `lib/options.ts`, `lib/themes.ts` |
| Blocks and current renderer | `lib/block-defs.ts`, `lib/blocks.tsx` |
| Root language/brand metadata | `app/layout.tsx`, `components/LanguageProvider.tsx`, `components/BrandMark.tsx` |
| Interface localization | `lib/i18n.ts`, `lib/i18n-server.ts`, `lib/messages-fa.ts` |
| Public publishing layouts/routes | `app/(site)/layout.tsx`, `app/(site)/page.tsx`, `app/(site)/read/[slug]/page.tsx`, sibling archive routes |
| RSS | `app/journal/feed/route.ts` |
| Products and store settings | `lib/shop/products.ts`, `lib/shop/core.ts`, `lib/shop/schema.ts` |
| Basket and coupons | `lib/shop/cart.ts`, `lib/shop/cartKey.ts` |
| Orders/payments/ownership | `lib/shop/orders.ts`, `lib/shop/payments/`, `app/api/storefront/checkout/route.ts` |
| Customer/review/newsletter data | `lib/shop/people.ts` |
| Download eligibility/tokens/history | `lib/shop/downloads.ts`, `app/api/downloads/*/route.ts` |
| ZIP/local delivery | `lib/shop/zip.ts`, `app/api/downloads/file/route.ts`, `middleware.ts` |
| Real mail transport | `lib/mail.ts`, `lib/mail/` |
| Reports | `lib/shop/reports.ts` |
| Store UI and context | `components/shop/StoreContext.tsx`, `ProductDetail.tsx`, `ShopBrowser.tsx`, `CheckoutPage.tsx`, `FreeDownloadButton.tsx`, `DownloadReadyPage.tsx` in the same folder |
| Product attribute write format | `components/shop/admin/ShopProductEditor.tsx` |
| Full API implementations | `app/api/content`, `app/api/storefront`, `app/api/commerce`, `app/api/downloads` |
| Local deployment/testing | `compose.yaml`, `compose.coolify.yaml` (Coolify, no host web/mail ports), `compose.external-db.yaml` (existing PostgreSQL), `.env.example`, `scripts/configure-docker.sh`, `scripts/provision-postgres.sh`, `setup-database.mjs`, `start-local.cmd`, `commerce-smoke.mjs`, `browser-smoke.mjs` |

**Definition of a compatible frontend:** a new presentation that reads the CMS's real published data, respects its exact identities and authorization flows, preserves administration and transactional behavior, and explicitly implements or reports any missing adapter/security capability. It is not a visual mockup pretending to be connected or an undocumented replacement for the Rayomand CMS theme system.
