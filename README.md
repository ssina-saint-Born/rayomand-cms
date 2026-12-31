# Rayomand CMS

A bilingual (English / Persian) publishing & commerce platform with its own mail
server, a theme/frontend package system with license verification, a mobile API,
and a native Kotlin Multiplatform mobile app.

> **License:** Open source under the **GNU Affero General Public License v3.0
> (AGPL-3.0-only)**. You are free to use, study, modify, redistribute, and host
> it commercially, provided copyright notices are kept and modified or
> network-served versions are released under AGPLv3. See [LICENSE](LICENSE)
> and the [License](#-license) section below.

- [English](#-english)
- [فارسی](#-فارسی)

---

## 🇬🇧 English

### What it is

Rayomand CMS is a self-contained content and commerce platform with a native
React administration workspace ("Studio"), its own publishing and theme
systems, and a PostgreSQL data layer. It is designed to run on a single server
with one process tree — the web server and the mail engine start and stop
together.

### Features

- **Bilingual by design** — full English and Persian (RTL) UI, per-user language,
  configurable content languages, translation groups, translated URL segments
  and locale-prefixed publishing routes.
- **Content modeling** — posts, pages, custom content types/bundles/fields,
  taxonomy, block editor, revisions, media library, workflow/moderation states,
  parameterized Views, configuration import/export/sync, layout builder and
  field/entity access rules.
- **Commerce** — products, cart, checkout, coupons, orders, refunds, digital
  downloads, shipping zones and tax classes (Iran province/city data included).
- **Customer care** — authenticated support tickets, a customer notification
  feed, available-coupon listings, referral attribution and a public contact
  form backed by a Studio inbox.
- **Online payments** — Zarinpal with server-side request verification and a
  development-only mock provider. Manual payment methods remain available.
- **SEO** — per-page metadata, Open Graph, JSON-LD, `sitemap.xml`, `robots.txt`,
  RSS feed.
- **Search Intelligence** — native editor analysis with keyphrase, synonym and
  distribution checks, readability (including Persian), previously used keyphrase
  detection, social previews, internal-link suggestions, redirects, structured
  data, and advisory-only AI writing assistance.
- **Automation & MCP** — a bundled MCP server so AI agents (Qoder, Claude,
  Codex, DeepSeek) can drive the whole workspace through scoped bearer tokens,
  with dry-run, explicit confirmation for destructive calls and a full audit
  log. See [docs/mcp.md](docs/mcp.md) / [docs/mcp-fa.md](docs/mcp-fa.md).
- **Built-in mail server** — SMTP (25/587/465), IMAP (143/993), POP3 (110/995),
  DKIM, and a native webmail client. No external SMTP relay required.
- **SMS** — 12 gateway integrations plus a custom HTTP gateway.
- **Theme & frontend packages** — install declarative themes (T1), prebuilt
  static apps (T2), or SSR/Node frontends (T3) with per-file integrity checks and
  Ed25519 license verification. Packages built for another CMS (T4) are rejected.
- **Mobile API** — bearer-token API for the app: auth, bootstrap, notifications,
  content, moderation, device management.
- **Access & auth** — sessions, roles (administrator/editor/author/subscriber),
  OTP login, password reset, IP/user blocking, CSV/Excel/VCF export, Telegram
  sign-in and account linking/unlinking with validated init data and replay
  protection.

### Tech stack

| Layer | Technology |
| --- | --- |
| Web | Next.js 14 (App Router), React 18, TypeScript |
| Styling | Tailwind CSS |
| Database | PostgreSQL 14+ only |
| Mail | Custom engine (SMTP/IMAP/POP3), `mailauth`, `mailparser`, `smtp-server` |
| Mobile | Kotlin Multiplatform + Compose Multiplatform (Android + iOS) |

PostgreSQL is the only runtime database. Any `data/_legacy/` SQLite files are a
stale archive from an earlier storage engine: Rayomand CMS never reads them,
never migrates from them at runtime, and must not use them as a recovery source
for current data.

For a new manual checkout, the recommended folder name is **`rayomand-cms`**.
An existing checkout whose folder is still named `wordpress-clone` should keep
that folder and its configured paths; the historical folder name does not change
the product's Rayomand identity, and this documentation update does not rename it.

### Installation — Docker (recommended)

Prerequisite: install **Docker Engine**, keep its daemon running, and install the
**Docker Compose v2 plugin** (`docker compose version` must work). The generated
mobile SSH payload uses `sudo` for Git, setup scripts, and Docker, so the SSH user
must be allowed to run those commands through passwordless `sudo`.

`compose.yaml` is the normal standalone stack: the app plus a bundled
PostgreSQL container, with host mappings for the web port and the mail ports.
There is no external mail relay and no separate database server.

```bash
git clone https://github.com/ssina-saint-Born/rayomand-cms.git
cd rayomand-cms

cp .env.example .env
./scripts/configure-docker.sh      # or: bash scripts/configure-docker.sh
docker compose up -d --build
```

`configure-docker.sh` writes the one database setting, `DATABASE_URL`, and
generates independent `SETUP_TOKEN`, `MAIL_SESSION_SECRET`, and `TWO_FACTOR_KEY`
values. If an older
`.env` still has split `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` /
`POSTGRES_PORT` values, it converts them into `DATABASE_URL` and removes the
split entries. Pass `--web-port 8080` (or set `WEB_PORT` in `.env`) to publish
a different web port; the default is 3131. URLs are validated and credentials
are percent-encoded; `.env` values are quoted so `$`, `#`, quotes, and
backslashes stay literal rather than becoming Compose interpolation or new
entries.

Then open **http://localhost:3131** and paste your `SETUP_TOKEN` to create the
first administrator account.

Notes:

- The app container is granted only `NET_BIND_SERVICE` so the mail daemon can
  bind privileged ports; it runs as an unprivileged user.
- Host ports 25/587/465/143/993/110/995 come from the app container. Each host
  port is configurable independently with `MAIL_*_HOST_PORT`; for example,
  `MAIL_SMTP_HOST_PORT=2525` publishes container port 25 on host port 2525. A
  conflicting fixed host port prevents the app container from starting, so move
  it rather than assuming Compose will skip it. Internet inbound SMTP normally
  still requires a public port-25 mapping and an MX record pointing to it.
- `TWO_FACTOR_KEY`, `MAIL_SECRET_KEY`, `SESSION_SECRET`, `RAYOMAND_INTERNAL_ORIGIN`,
  `RAYOMAND_TRUSTED_PROXIES`, and all internal `MAIL_*_PORT` values are forwarded
  to the app by every Compose variant. Coolify does not publish mail ports even
  when host-port variables are present.
- Named volumes keep PostgreSQL data, frontends, uploads, downloads and app data
  (mail and logs) across rebuilds. For an initialized `pgdata` volume, bootstrap
  refuses a changed username, password, or database name instead of leaving the
  app and PostgreSQL with different credentials. Keep the existing `DATABASE_URL`,
  or back up and deliberately recreate the volume (which erases the database).

### Deployment — Coolify (`compose.coolify.yaml`)

Use Coolify's **Docker Compose** build pack in **normal** mode (not Raw Compose);
Coolify then adds the Traefik labels that terminate HTTPS.

1. Create a resource from the public repository
   `https://github.com/ssina-saint-Born/rayomand-cms`.
2. Set **Base Directory** to `/` and **Compose location** to
   `/compose.coolify.yaml`.
3. Set the domain on service `app`, port `3131`.
4. Add exactly four environment variables:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | `postgresql://rayomand:<password>@postgres:5432/rayomand` |
   | `SETUP_TOKEN` | `openssl rand -hex 32` |
   | `MAIL_SESSION_SECRET` | a different `openssl rand -hex 32` |
   | `TWO_FACTOR_KEY` | another separate `openssl rand -hex 32` |

   The database host is the Compose service name `postgres`. Generate each
   secret separately and never reuse one value for another purpose. If you
   paste a URL whose host is something else (a Coolify-generated name or an
   external server), the bundled stack ignores the host and connects to its own
   `postgres` service using the same username, password and database name; use
   `compose.external-db.yaml` to target a truly external database. The bundled
   bootstrap also refuses credential/database changes on an already initialized
   `pgdata` volume so a redeploy cannot silently point the app at unusable
   credentials.
5. Deploy. The first build takes a few minutes.

Optional mail encryption, CSRF, and proxy settings (`MAIL_SECRET_KEY`,
`SESSION_SECRET`, `RAYOMAND_INTERNAL_ORIGIN`, `RAYOMAND_TRUSTED_PROXIES`, and
internal `MAIL_*_PORT` values) are forwarded when set; only the four values above
are required. `SESSION_SECRET` is an optional dedicated override for CSRF signing
only; Compose does not require or auto-generate it, and 2FA does not use it.

`compose.coolify.yaml` bundles PostgreSQL and publishes **no** host web or mail
ports — Traefik routes to the internal `app:3131`. Named volumes keep the
database, frontends, uploads, downloads and mail/app data across redeploys.

For automatic deploys, enable the GitHub webhook in Coolify and add it in the
repository settings; each push to `main` then triggers a redeploy. No GitHub
Actions workflow is needed for this.

**Running next to another mail server (for example Stalwart).** Ports 25 and the
other mail ports are already open on such a host, and Stalwart owns them.
`compose.coolify.yaml` publishes no host mail ports, so it cannot collide with
Stalwart: the Rayomand web UI, webmail client and outbound mail work inside its
own container network. External inbound SMTP/IMAP to Rayomand will not be
reachable in that arrangement — that is a routing decision, not a bug. If you
want Rayomand to own inbound mail for a domain, decide deliberately which mail
server owns each public port and the matching DNS/MX records; two servers cannot
bind the same host IP:port.

### Deployment — existing PostgreSQL (`compose.external-db.yaml`)

`compose.external-db.yaml` runs the app alone against a PostgreSQL server you
already operate, and publishes the web and mail host ports:

```bash
cp .env.example .env
# set DATABASE_URL to your server, e.g.
#   DATABASE_URL=postgresql://rayomand:<password>@127.0.0.1:5432/rayomand
# then generate the two secrets (independent openssl rand -hex 32 values)
docker compose -f compose.external-db.yaml up -d --build
```

This file is not the Coolify default; use `compose.coolify.yaml` there. If a host
mail port is occupied, set the corresponding `MAIL_*_HOST_PORT` in `.env` to a
free port instead of leaving a conflicting fixed mapping in place.

### Installation — bare metal / VPS (systemd)

Requirements: Linux, Node 24.15.0+, and root or sudo. PostgreSQL 14+ is installed by
the provisioning script when it is missing.

```bash
git clone https://github.com/ssina-saint-Born/rayomand-cms.git /opt/rayomand
cd /opt/rayomand

sudo bash scripts/provision-postgres.sh   # installs/starts PostgreSQL 14+, creates role + database, writes DATABASE_URL
sudo env WEB_PORT=3131 bash ./install.sh --yes
# or, interactive:
./install.sh
```

`provision-postgres.sh` uses apt, dnf, yum or apk, creates a dedicated
`rayomand` role and database, and writes `DATABASE_URL`, `SETUP_TOKEN`,
`MAIL_SESSION_SECRET` and `TWO_FACTOR_KEY` into `.env`. It first authenticates an
existing `DATABASE_URL` with `SELECT 1`, or probes local PostgreSQL health and
administrative credentials; a broken existing server is never replaced just to
make installation proceed. Skip it when PostgreSQL already runs: export
`DATABASE_URL` (`DATABASE_URL=... ./install.sh --yes`) or let the installer ask
for it.

`install.sh` requires one `DATABASE_URL`, normalizes any old split `.env`
fields into that URL, generates `SETUP_TOKEN`, `MAIL_SESSION_SECRET` and
`TWO_FACTOR_KEY` when missing, and writes `.env` with mode 600. It also runs
preflight checks (Node, database reachability, free ports, outbound port 25),
runs `npm ci` and `npm run build`, and installs a `rayomand.service` systemd unit
with `CAP_NET_BIND_SERVICE` so mail can bind 25/143/110 without root.

After install:

1. Open `http://<server>:3131`.
2. Paste `SETUP_TOKEN` from `.env` to create the owner.
3. **Studio → Mail** → add your domain and create the `no-reply` mailbox.
4. Publish the MX, SPF, DKIM and DMARC DNS records shown in Studio → Mail.

```bash
sudo journalctl -u rayomand -f     # logs
./install.sh --uninstall           # remove service, keep data
```

Bare-metal data lives in `data/` (mail and logs), `public/uploads/`,
`public/downloads/` and `public/frontends/` inside the install directory.

Cart identity uses the HttpOnly `ry_cart` cookie. For one release only, an
absent `ry_cart` causes the server to read an existing `wc_cart`, copy its value
to `ry_cart`, and continue with the same cart. Do not use a user ID as a cart key.

### Commerce payment configuration

Configure payments in **Studio → Commerce → Settings**, not with invented
frontend environment variables. Zarinpal requires its enabled flag and merchant
ID; its sandbox mode defaults on and its callback base defaults empty, in which
case payment start uses the configured site origin or the proxy-aware public
request origin. The `mock` provider is available
only outside production and only when explicitly enabled; it makes no real
charge.

Zarinpal amounts are normally **IRR**. Configure the shop and order currency
consistently, normally IRR, and ensure the gateway amount matches the order
currency and total exactly. The provider sends a rounded whole-unit amount and
no currency field: there is no frontend conversion or client-supplied total.
Checkout creates an order; only a verified provider callback proves online
payment success. Refunds remain administrator-recorded manual accounting, not
automatic gateway transfers.

For optional order bot notifications, `super_admin_bot_url` is an
operator-configured complete send endpoint. Its default is empty, no host is
assumed, and sending is skipped until both the endpoint and recipients are set.

### Secrets and the setup token

| Variable | What it is | Lifetime |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL; contains the database password | Permanent and sensitive |
| `SETUP_TOKEN` | One-time bootstrap secret for `/api/auth/setup` | Only until the first owner exists |
| `MAIL_SESSION_SECRET` | Signs webmail session cookies, is the primary key for encrypted at-rest mail settings, and derives the default CSRF signing key (domain-separated) unless `SESSION_SECRET` is set | Permanent; keep private and unchanged |
| `TWO_FACTOR_KEY` | Independent 32+ byte secret used only for 2FA AES-256-GCM secret sealing and recovery-code HMAC hashing | Permanent once 2FA is enrolled; keep private and unchanged |

`SETUP_TOKEN` is not a login token, a database password, a mobile bearer token
or a GitHub PAT. Only `/api/auth/setup` checks it, and only while no CMS user
exists; once the first owner is created it grants nothing. Compose still
requires it to be non-empty, so keep a private random 64-hex-character value and
never reuse it.

`MAIL_SESSION_SECRET` must stay unchanged: rotating it invalidates webmail
sessions and can make stored mail secrets unreadable unless they are re-entered.
`SESSION_SECRET` is an optional dedicated override for CSRF signing only; Compose
does not require or auto-generate it, and 2FA does not use it.

`TWO_FACTOR_KEY` is a required independent 32+ byte random secret
(`openssl rand -hex 32`) used only for 2FA secret sealing and recovery-code
hashing. It is generated automatically when missing by `configure-docker.sh`,
`install.sh`, `provision-postgres.sh`, and `setup-database.mjs`, and is required
by all three Compose variants. Rotating or losing it makes existing encrypted 2FA
secrets unreadable and recovery codes invalid, so keep it permanent once any
account enrolls a second factor.

`MAIL_SECRET_KEY` is an optional advanced override for at-rest mail encryption
only. Do not reuse any of these values for another purpose.

### Mail DNS (for real delivery)

| Record | Value |
| --- | --- |
| MX | your server, for each hosted domain |
| SPF | `v=spf1 a mx -all` (use `~all` while testing) |
| DKIM | the TXT record generated by Studio → Mail |
| DMARC | start with `p=none`, tighten later |
| PTR | reverse DNS matching your hostname (Gmail requires it) |

TLS certificates for SMTP/IMAP are obtained automatically via ACME DNS-01 once
a domain is added (configure DNS provider credentials in Studio → Mail → TLS).

### Mobile app (Kotlin Multiplatform + Compose)

The app talks to the CMS's `/api/mobile/*` endpoints with a bearer token. Source
lives under [`mobile/`](mobile/). See [mobile/README.md](mobile/README.md) for
full details.

**Install the CMS from your phone (mobile installer 1.3.0):** on the sign-in
screen tap **"Install the CMS on your server"**. The app asks for server IP,
SSH password, and optional domain, then runs the installer over SSH from the
app (as `root@<ip>:22`, with a live progress screen) and shows the public login
link when it finishes. It does not ask for an SSH user, install directory, or
web port. Inputs are validated and quoted, secrets (`SETUP_TOKEN`,
`MAIL_SESSION_SECRET`, `TWO_FACTOR_KEY`) are generated only on the server and
never embedded in the app or payload, and existing git checkouts use `git
fetch --depth 1 origin main` followed by `git reset --hard FETCH_HEAD`.

- **Bare metal first:** on a fresh server the installer runs
  `scripts/provision-postgres.sh`, which authenticates an existing URL or probes
  local PostgreSQL health/credentials with `SELECT 1` before deciding whether
  to install PostgreSQL 14+, then runs `install.sh --yes`. Node 24.15.0+ remains
  a prerequisite.
- **Docker fallback:** when PostgreSQL provisioning fails, the installer falls
  back to the bundled Docker stack. It installs Docker Engine and the Docker
  Compose v2 plugin if needed, then runs `scripts/configure-docker.sh --web-port
  PORT` (or `--domain` when a domain is set), which writes one `DATABASE_URL`
  and generates `SETUP_TOKEN`, `MAIL_SESSION_SECRET`, and `TWO_FACTOR_KEY`,
  followed by `docker compose up -d --build`.

An invalid web port is rejected by the screen (the shared generator falls back
to 3131 for non-UI callers).

**Download the mobile installer (v1.3.0):**
[Release page](https://github.com/ssina-saint-Born/rayomand-cms/releases/tag/mobile-v1.3.0) ·
[Direct APK download](https://github.com/ssina-saint-Born/rayomand-cms/releases/download/mobile-v1.3.0/rayomand-cms-installer-1.3.0.apk) ·
[SHA-256 checksum](https://github.com/ssina-saint-Born/rayomand-cms/releases/download/mobile-v1.3.0/rayomand-cms-installer-1.3.0.apk.sha256)

> v1.3.0 is a release-signed APK (SHA-256 `2f6a6d0cf1482a71ef5d386d5568ad0ac3730146277817493e8bcedeedfb6712`) with Ubuntu 20.04–24.04+ SSH support (`com.github.mwiede:jsch:0.2.26`). If you previously installed a debug-signed build, uninstall it once before installing this release-signed APK.

**Build it yourself:** JDK 17 and Android SDK (platform 35) for Android; macOS +
Xcode 15+ for iOS.

```bash
cd mobile
./gradlew :composeApp:assembleDebug
# APK: composeApp/build/outputs/apk/debug/composeApp-debug.apk

adb install -r composeApp/build/outputs/apk/debug/composeApp-debug.apk
```

> Debug builds are signed with the standard Android debug key for sideloading
> and testing. Release builds are signed with the git-ignored local keystore
> (`keystore.properties` or the `RAYOMAND_KEYSTORE_*` environment variables); no
> keystore or password is committed to the repository.

On an emulator the CMS is reached at `http://10.0.2.2:3131` (the default server
address). On a physical device, set the server address to your LAN IP or domain
on the sign-in screen. For iOS, build the framework on a Mac:

```bash
cd mobile
./gradlew :composeApp:linkDebugFrameworkIosSimulatorArm64
```

Then create an Xcode app that uses `MainViewController()` from `ComposeApp`.
iOS builds require Apple signing and cannot be distributed as a plain file, so
no prebuilt iOS binary is provided — build it on a Mac for the App Store.

### Updating

```bash
git pull
./scripts/configure-docker.sh      # only if the environment changed
docker compose up -d --build
```

Bare metal:

```bash
git pull
./install.sh
```

Database migrations are forward-only and run automatically on the first request.
The current ledger runs through **v30**; v18–v30 add support/contact storage,
referrals, payment attempts, Telegram identities and replay protection, scoped
OTP metadata, payment/refund idempotency, coupon reservations, notification
privacy cleanup, ticket read state, contact rate-limit indexing and durable
payment-confirmation delivery records. Back up PostgreSQL and persistent upload,
download and frontend storage before upgrading.

Run `npm run test:commerce` for the commerce smoke suite. `npm run test:woo`
remains as a temporary one-release alias to the same `commerce-smoke.mjs`
entrypoint; new automation should use `test:commerce`.

### License

Rayomand CMS is open-source software licensed under the **GNU Affero General
Public License v3.0 (`AGPL-3.0-only`)**. You are free to:

- use, study, and run the software — including commercially and as a hosted service;
- modify the source code and redistribute copies;
- distribute the software or modifications, provided you keep copyright
  notices and provide the source under the same license.

Under AGPLv3, if you modify the software and let users interact with it over a
network, you must make the complete corresponding source code of your modified
version available to those users under AGPLv3. The software is provided without
warranty.

See [LICENSE](LICENSE) for the full license text.

### Project structure

```
app/            Next.js routes (studio admin, storefront, API, auth)
components/     React UI (Studio admin, shop, blocks)
lib/            Core logic (db, auth, posts, comments, mail, theme, shop, seo…)
mobile/         Kotlin Multiplatform app (androidMain / iosMain / commonMain)
vendor/         Reference license server + packaging tools (no private key)
public/         Brand assets (built frontends are gitignored)
scripts/        Installer helpers, mail daemon, smoke tests
package-frontend.cjs   Builds a front-end ZIP the CMS can install (no coding needed)
FRONTEND-PACKAGE-SPEC.md       What a front-end must contain — give this to an AI or developer
FRONTEND-INTEGRATION.md        Full API and data contract for a front-end
install.sh      Bare-metal installer
compose.yaml    Standalone Docker stack (bundled PostgreSQL, host web + mail ports)
compose.coolify.yaml        Coolify Docker Compose stack (no host web/mail ports)
compose.external-db.yaml    App-only stack for an existing PostgreSQL server
Dockerfile      Multi-stage production image
```

---

## 🇮🇷 فارسی

### این پروژه چیست

رایومند یک پلتفرم یکپارچه برای انتشار محتوا و فروشگاه اینترنتی است، با
پشتیبانی کامل از رابط فارسی و انگلیسی، فضای مدیریت بومی React («استودیو»)،
سامانهٔ اختصاصی انتشار محتوا و قالب، و لایهٔ دادهٔ PostgreSQL. برای اجرا روی
یک سرور واحد طراحی شده؛ وب‌سرور و موتور ایمیل در یک فرایند والد با هم بالا
می‌آیند و با هم خاموش می‌شوند.

### امکانات

- **دوزبانه از پایه** — رابط کامل انگلیسی و فارسی (راست‌به‌چپ)، زبان به‌ازای هر
  کاربر، زبان‌های قابل تنظیم محتوا، گروه‌های ترجمه، بخش‌های ترجمه‌شدهٔ نشانی و
  مسیرهای انتشار محتوا با پیشوند زبان.
- **مدل‌سازی محتوا** — نوشته‌ها، برگه‌ها، انواع محتوای دلخواه، bundle و فیلد،
  دسته/برچسب، ویرایشگر بلوکی، فهرست‌ها، نسخه‌ها، کتابخانهٔ رسانه، وضعیت‌ها و
  انتقال‌های تأیید محتوا، Views پارامتری، ورود/خروج/همگام‌سازی پیکربندی،
  سازندهٔ چیدمان و قواعد دسترسی به موجودیت و فیلد.
- **فروشگاه** — محصولات، سبد خرید، تسویه‌حساب، کد تخفیف، سفارش‌ها، بازپرداخت،
  دانلود، مناطق ارسال و رده‌های مالیات (شامل دادهٔ استان/شهر ایران).
- **پشتیبانی مشتری** — تیکت با احراز هویت، فهرست اعلان مشتری، نمایش کدهای
  تخفیف، ارجاع کاربر و فرم تماس عمومی با صندوق ورودی در استودیو.
- **پرداخت آنلاین** — زرین‌پال با تأیید سمت سرور و درگاه آزمایشی مخصوص توسعه.
  روش‌های پرداخت دستی نیز در دسترس‌اند.
- **سئو** — متادیتای هر صفحه، Open Graph، JSON-LD، `sitemap.xml`، `robots.txt`،
  فید RSS.
- **هوش جستجو** — تحلیل بومی در ویرایشگر شامل بررسی کلمهٔ کلیدی، مترادف‌ها و
  توزیع آن، خوانایی (از جمله فارسی)، تشخیص تکرار کلمهٔ کلیدی، پیش‌نمایش شبکه‌های
  اجتماعی، پیشنهاد پیوند داخلی، تغییرمسیرها، دادهٔ ساختاریافته و کمک نوشتاری
  هوش مصنوعی صرفاً مشورتی.
- **سرور ایمیل داخلی** — SMTP (25/587/465)، IMAP (143/993)، POP3 (110/995)،
  DKIM، و کلاینت وب‌میل بومی. نیازی به رلهٔ SMTP خارجی نیست.
- **پیامک** — اتصال به ۱۲ درگاه آماده به‌علاوهٔ یک درگاه HTTP سفارشی.
- **بستهٔ قالب و فرانت‌اند** — نصب قالب‌های اعلانی (T1)، اپ‌های استاتیک آمادهٔ
  اجرا (T2)، یا فرانت‌اند SSR/Node (T3) با بررسی صحت فایل‌ها و تأیید لایسنس با
  امضای Ed25519. بسته‌های ساخته‌شده برای CMS دیگر (T4) رد می‌شوند.
- **API موبایل** — API توکن‌محور برای اپ: احراز هویت، بوت‌استرپ، اعلان‌ها،
  محتوا، مدیریت نظرات، مدیریت دستگاه‌ها.
- **دسترسی و احراز هویت** — نشست‌ها، نقش‌ها (مدیر/ویرایشگر/نویسنده/مشترک)،
  ورود با کد یک‌بارمصرف، بازیابی رمز، مسدودسازی IP/کاربر، خروجی Excel/CSV/VCF،
  ورود و اتصال/قطع حساب تلگرام با اعتبارسنجی init data و محافظت از بازپخش.

### پشتهٔ فناوری

| لایه | فناوری |
| --- | --- |
| وب | Next.js 14 (App Router)، React 18، TypeScript |
| استایل | Tailwind CSS |
| پایگاه داده | فقط PostgreSQL نسخهٔ ۱۴ به بالا |
| ایمیل | موتور اختصاصی (SMTP/IMAP/POP3)، `mailauth`، `mailparser`، `smtp-server` |
| موبایل | Kotlin Multiplatform + Compose Multiplatform (اندروید و iOS) |

PostgreSQL تنها پایگاه دادهٔ اجرایی است. فایل‌های SQLite احتمالی در
`data/_legacy/` بایگانی کهنه از موتور ذخیره‌سازی قبلی‌اند: رایومند هرگز آن‌ها
را نمی‌خواند، در زمان اجرا از آن‌ها مهاجرت نمی‌کند و نباید منبع بازیابی دادهٔ
جاری بدانند.

برای clone دستی جدید، نام پوشهٔ پیشنهادی **`rayomand-cms`** است. اگر پوشهٔ
فعلی هنوز `wordpress-clone` نام دارد، همان پوشه و مسیرهای تنظیم‌شده حفظ شوند؛
این نام تاریخی هویت رایومند را تغییر نمی‌دهد و این به‌روزرسانی مستندات پوشه را
تغییر نام نمی‌دهد.

### نصب با داکر (پیشنهادی)

پیش‌نیاز: **Docker Engine** نصب و در حال اجرا باشد و افزونهٔ **Docker Compose v2**
هم موجود باشد (`docker compose version` باید کار کند). payload موبایل برای Git،
اسکریپت‌های نصب و Docker از `sudo` استفاده می‌کند؛ بنابراین کاربر SSH باید این
دستورها را بدون درخواست رمز از طریق `sudo` اجرا کند.

فایل `compose.yaml` پشتهٔ معمول و مستقل است: اپ به‌همراه PostgreSQL درون‌ساز، با
نگاشت پورت وب و پورت‌های ایمیل روی میزبان. رلهٔ ایمیل خارجی و سرور دیتابیس جدا
لازم نیست.

```bash
git clone https://github.com/ssina-saint-Born/rayomand-cms.git
cd rayomand-cms

cp .env.example .env
./scripts/configure-docker.sh      # یا: bash scripts/configure-docker.sh
docker compose up -d --build
```

`configure-docker.sh` تنها تنظیم دیتابیس یعنی `DATABASE_URL` را می‌نویسد و سه
کلید مستقل `SETUP_TOKEN`، `MAIL_SESSION_SECRET` و `TWO_FACTOR_KEY` را می‌سازد. اگر در `.env` قدیمی
مقادیر جداگانهٔ `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` /
`POSTGRES_PORT` باشد، آن‌ها را به `DATABASE_URL` تبدیل و حذف می‌کند. برای پورت وب
دیگر از `--web-port 8080` (یا `WEB_PORT` در `.env`) استفاده کنید؛ پیش‌فرض ۳۱۳۱
است. نشانی‌ها اعتبارسنجی و بخش اعتبارنامهٔ آن‌ها percent-encode می‌شود؛ مقادیر
`.env` داخل quote امن نوشته می‌شوند تا `$`، `#`، quote و backslash به‌جای
درج‌شدن در Compose یا ساختن ورودی تازه، Literal بمانند.

سپس **http://localhost:3131** را باز کنید و `SETUP_TOKEN` را وارد کنید تا
حساب مدیر نخست ساخته شود.

نکات:

- کانتینر اپ فقط مجوز `NET_BIND_SERVICE` می‌گیرد تا موتور ایمیل بتواند به
  پورت‌های ویژه bind شود؛ خود کانتینر با کاربر غیرروت اجرا می‌شود.
- پورت‌های میزبان ۲۵/۵۸۷/۴۶۵/۱۴۳/۹۹۳/۱۱۰/۹۹۵ از کانتینر اپ منتشر می‌شوند.
  هر پورت میزبان با `MAIL_*_HOST_PORT` مستقل قابل تغییر است؛ مثلاً
  `MAIL_SMTP_HOST_PORT=2525` پورت ۲۵ کانتینر را روی پورت ۲۵۲۵ میزبان منتشر
  می‌کند. اگر پورت ثابت میزبان تعارض داشته باشد، کانتینر اپ اجرا نمی‌شود؛ پس
  پورت را جابه‌جا کنید و فرض نکنید Compose آن را خودکار حذف می‌کند. دریافت SMTP
  از اینترنت معمولاً همچنان به نگاشت عمومی پورت ۲۵ و رکورد MX متناظر نیاز دارد.
- `TWO_FACTOR_KEY`، `MAIL_SECRET_KEY`، `SESSION_SECRET`، `RAYOMAND_INTERNAL_ORIGIN`،
  `RAYOMAND_TRUSTED_PROXIES` و همهٔ مقادیر پورت داخلی `MAIL_*_PORT` به اپ در هر سه
  فایل Compose منتقل می‌شوند. Coolify حتی اگر متغیرهای پورت میزبان تنظیم شده باشند،
  پورت ایمیلی منتشر نمی‌کند.
- volumeهای نام‌دار دادهٔ PostgreSQL، فرانت‌اندها، آپلودها، دانلودها و دادهٔ اپ
  (ایمیل و لاگ) را در بازسازی‌ها نگه می‌دارند. برای volume آماده‌شدهٔ `pgdata`،
  bootstrap تغییر نام کاربر، رمز یا نام دیتابیس را رد می‌کند تا اپ و PostgreSQL با
  اعتبارنامه‌های متفاوت باقی نمانند. `DATABASE_URL` فعلی را نگه دارید یا از volume
  پشتیبان بگیرید و آن را آگاهانه بازسازی کنید (این کار دیتابیس را پاک می‌کند).

### استقرار با Coolify (`compose.coolify.yaml`)

در Coolify از بستهٔ ساخت **Docker Compose** در حالت **معمولی** (نه Raw Compose)
استفاده کنید؛ در این حالت Coolify برچسب‌های Traefik را برای HTTPS اضافه می‌کند.

1. یک منبع از مخزن عمومی `https://github.com/ssina-saint-Born/rayomand-cms`
   بسازید.
2. **Base Directory** را `/` و **Compose location** را `/compose.coolify.yaml`
   بگذارید.
3. دامنه را روی سرویس `app` و پورت `3131` تنظیم کنید.
4. دقیقاً چهار متغیر محیطی اضافه کنید:

   | متغیر | مقدار |
   | --- | --- |
   | `DATABASE_URL` | `postgresql://rayomand:<password>@postgres:5432/rayomand` |
   | `SETUP_TOKEN` | یک `openssl rand -hex 32` |
   | `MAIL_SESSION_SECRET` | یک `openssl rand -hex 32` جداگانه |
   | `TWO_FACTOR_KEY` | یک `openssl rand -hex 32` دیگر و جداگانه |

   میزبان دیتابیس نام سرویس Compose یعنی `postgres` است. هر کلید را جداگانه
   بسازید و هیچ‌کدام را برای کاربرد دیگری استفاده نکنید. bootstrap هم‌پوشان نیز
   تغییر اعتبارنامه یا نام دیتابیس روی volume آمادهٔ `pgdata` را رد می‌کند تا
   بازاستقرار اپ را بی‌صدا با اعتبارنامه‌های نامعتبر رها نکند.
5. استقرار را اجرا کنید. نخستین ساخت چند دقیقه طول می‌کشد.

تنظیمات اختیاری رمزنگاری ایمیل، CSRF و پروکسی (`MAIL_SECRET_KEY`،
`SESSION_SECRET`، `RAYOMAND_INTERNAL_ORIGIN`، `RAYOMAND_TRUSTED_PROXIES` و پورت‌های
داخلی `MAIL_*_PORT`) در صورت تنظیم منتقل می‌شوند؛ فقط چهار مقدار بالا الزامی‌اند.
`SESSION_SECRET` یک بازنویسی اختیاری و اختصاصی فقط برای امضای CSRF است؛ Compose آن
را الزامی نمی‌داند و به‌طور خودکار نمی‌سازد و در 2FA استفاده نمی‌شود.

`compose.coolify.yaml` خودش PostgreSQL را همراه دارد و هیچ پورت وب یا ایمیلی روی
میزبان منتشر نمی‌کند — Traefik به `app:3131` داخلی مسیر می‌دهد. volumeهای نام‌دار
دیتابیس، فرانت‌اندها، آپلودها، دانلودها و دادهٔ ایمیل/اپ را در بازاستقرارها نگه
می‌دارند.

برای استقرار خودکار، webhook گیت‌هاب را در Coolify فعال و در تنظیمات مخزن ثبت
کنید؛ آن‌گاه هر push به `main` بازاستقرار را راه می‌اندازد. برای این کار به
workflow گیت‌هاب اکشنز نیازی نیست.

**اجرای هم‌زمان با سرور ایمیل دیگر (مثلاً Stalwart).** در چنین میزبانی پورت ۲۵ و
دیگر پورت‌های ایمیل از قبل باز و در اختیار Stalwart هستند. `compose.coolify.yaml`
هیچ پورت ایمیلی روی میزبان منتشر نمی‌کند، پس با Stalwart تعارض ندارد: رابط وب،
کلاینت وب‌میل و ارسال ایمیل رایومند در شبکهٔ کانتینری مستقل خود کار می‌کنند.
دریافت SMTP/IMAP بیرونی به رایومند در این چیدمان در دسترس نخواهد بود و این یک
تصمیم مسیریابی است، نه باگ. اگر می‌خواهید رایومند دریافت ایمیل یک دامنه را بر
عهده بگیرد، باید آگاهانه مشخص کنید کدام سرور مالک هر پورت عمومی و رکوردهای
DNS/MX متناظر است؛ دو سرور نمی‌توانند روی یک IP:port میزبان bind شوند.

### استقرار روی PostgreSQL موجود (`compose.external-db.yaml`)

`compose.external-db.yaml` فقط اپ را روی سرور PostgreSQL موجود شما اجرا می‌کند و
پورت وب و ایمیل را روی میزبان منتشر می‌کند:

```bash
cp .env.example .env
# DATABASE_URL را به سرور خود تنظیم کنید، مثلاً:
#   DATABASE_URL=postgresql://rayomand:<password>@127.0.0.1:5432/rayomand
# سپس دو کلید مستقل بسازید (هر کدام openssl rand -hex 32)
docker compose -f compose.external-db.yaml up -d --build
```

این فایل پیش‌فرض Coolify نیست؛ آنجا از `compose.coolify.yaml` استفاده کنید. اگر
پورت ایمیلی میزبان اشغال است، متغیر متناظر `MAIL_*_HOST_PORT` را در `.env` روی
یک پورت آزاد بگذارید و نگاشت ثابتِ متعارض را در فایل باقی نگذارید.

### نصب روی سرور مستقیم (systemd)

پیش‌نیازها: لینوکس، Node نسخهٔ ۲۴٫۱۵٫۰ به بالا، و دسترسی root یا sudo. اگر PostgreSQL
۱۴ به بالا نصب نباشد، اسکریپت آماده‌سازی آن را نصب می‌کند.

```bash
git clone https://github.com/ssina-saint-Born/rayomand-cms.git /opt/rayomand
cd /opt/rayomand

sudo bash scripts/provision-postgres.sh   # نصب/اجرای PostgreSQL ۱۴+، ساخت role و database، نوشتن DATABASE_URL
sudo env WEB_PORT=3131 bash ./install.sh --yes
# یا تعاملی:
./install.sh
```

`provision-postgres.sh` از apt، dnf، yum یا apk استفاده می‌کند، role و database
اختصاصی `rayomand` را می‌سازد و `DATABASE_URL`، `SETUP_TOKEN`،
`MAIL_SESSION_SECRET` و `TWO_FACTOR_KEY` را در `.env` می‌نویسد. نخست `DATABASE_URL` موجود را با
`SELECT 1` اعتبارسنجی می‌کند یا سلامت و اعتبارنامه‌های مدیریتی PostgreSQL محلی را
بررسی می‌کند؛ سرور موجودِ معیوب برای عبور از نصب جایگزین نمی‌شود. اگر PostgreSQL از قبل در حال اجراست،
از آن صرف‌نظر کنید: `DATABASE_URL` را export کنید
(`DATABASE_URL=... ./install.sh --yes`) یا بگذارید نصب‌کننده آن را بپرسد.

`install.sh` یک `DATABASE_URL` لازم دارد، فیلدهای جداگانهٔ قدیمی `.env` را به همان
URL تبدیل می‌کند، در صورت نبود `SETUP_TOKEN`، `MAIL_SESSION_SECRET` و `TWO_FACTOR_KEY`
آن‌ها را می‌سازد و `.env` را با مجوز ۶۰۰ می‌نویسد. هم‌چنین بررسی‌های اولیه (Node، دسترسی
دیتابیس، آزاد بودن پورت‌ها، پورت ۲۵ خروجی) را انجام می‌دهد، `npm ci` و
`npm run build` را اجرا می‌کند و سرویس `rayomand.service` را با
`CAP_NET_BIND_SERVICE` نصب می‌کند تا ایمیل بدون root به پورت‌های ۲۵/۱۴۳/۱۱۰
دسترسی داشته باشد.

پس از نصب:

1. آدرس `http://<server>:3131` را باز کنید.
2. `SETUP_TOKEN` را از `.env` وارد کنید تا حساب مالک ساخته شود.
3. **استودیو ← ایمیل** ← دامنه‌تان را اضافه کنید و صندوق `no-reply` را بسازید.
4. رکوردهای DNS مربوط به MX، SPF، DKIM و DMARC را که در استودیو ← ایمیل نشان
   داده می‌شود منتشر کنید.

```bash
sudo journalctl -u rayomand -f     # مشاهدهٔ لاگ‌ها
./install.sh --uninstall           # حذف سرویس، حفظ داده‌ها
```

دادهٔ نصب مستقیم در `data/` (ایمیل و لاگ)، `public/uploads/`،
`public/downloads/` و `public/frontends/` در پوشهٔ نصب قرار دارد.

هویت سبد خرید در کوکی HttpOnly به نام `ry_cart` نگهداری می‌شود. فقط برای یک
نسخه، اگر `ry_cart` موجود نباشد سرور `wc_cart` فعلی را می‌خواند، مقدار آن را به
`ry_cart` می‌نویسد و همان سبد را ادامه می‌دهد. شناسهٔ کاربر را جای کلید سبد
استفاده نکنید.

### تنظیم پرداخت‌های فروشگاه

پرداخت‌ها را در **استودیو ← فروشگاه ← تنظیمات** تنظیم کنید، نه با متغیرهای
فرانت‌اند ساختگی. زرین‌پال به فعال‌سازی و شناسهٔ پذیرنده نیاز دارد؛ حالت sandbox
به‌صورت پیش‌فرض روشن و آدرس پایهٔ callback خالی است و در این حالت آغاز پرداخت از
origin درخواست استفاده می‌کند. درگاه `mock` فقط خارج از production و با
فعال‌سازی صریح در دسترس است و هیچ مبلغ واقعی دریافت نمی‌کند.

مبلغ زرین‌پال معمولاً **ریال (IRR)** است. ارز فروشگاه و سفارش را یکسان تنظیم
کنید، معمولاً IRR، و مطمئن شوید مبلغ درگاه دقیقاً با ارز و مبلغ کل سفارش
برابر است. درگاه مبلغ را به واحد صحیح گرد می‌کند و فیلد ارز نمی‌فرستد؛ تبدیل
فرانت‌اندی یا مبلغ کل ارائه‌شده توسط کلاینت وجود ندارد. تسویه‌حساب سفارش می‌سازد
و فقط callback تأییدشدهٔ درگاه موفقیت پرداخت آنلاین را ثابت می‌کند. بازپرداخت‌ها
ثبت حسابداری دستی مدیر هستند، نه انتقال خودکار وجه از درگاه.

برای اعلان اختیاری ربات سفارش، `super_admin_bot_url` یک نشانی کامل ارسال است
که اپراتور تنظیم می‌کند. پیش‌فرض آن خالی است، هیچ میزبانی فرض نمی‌شود و تا
تنظیم نشدن نشانی و گیرندگان، ارسال انجام نمی‌شود.

### کلیدها و توکن نصب

| متغیر | چیست | طول عمر |
| --- | --- | --- |
| `DATABASE_URL` | نشانی اتصال PostgreSQL؛ شامل رمز دیتابیس | دائمی و حساس |
| `SETUP_TOKEN` | کلید یک‌بارمصرف راه‌اندازی برای `/api/auth/setup` | فقط تا ساخت نخستین مالک |
| `MAIL_SESSION_SECRET` | امضای کوکی نشست وب‌میل، کلید اصلی رمزنگاری تنظیمات ایمیل در حالت ساکن و مشتق‌کنندهٔ کلید پیش‌فرض امضای CSRF (با جداسازی دامنه) مگر آن‌که `SESSION_SECRET` تنظیم شود | دائمی؛ خصوصی و بدون تغییر بماند |
| `TWO_FACTOR_KEY` | کلید مستقل ۳۲ بایت یا بیشتر، فقط برای مهرکردن AES-256-GCM رازهای 2FA و هش HMAC کدهای بازیابی | پس از ثبت 2FA دائمی؛ خصوصی و بدون تغییر بماند |

`SETUP_TOKEN` توکن ورود، رمز دیتابیس، توکن Bearer موبایل یا PAT گیت‌هاب نیست.
تنها `/api/auth/setup` آن را بررسی می‌کند و فقط تا وقتی هیچ کاربری وجود ندارد؛ پس
از ساخت نخستین مالک هیچ دسترسی‌ای نمی‌دهد. Compose هنوز لازم دارد که این مقدار
خالی نباشد؛ یک مقدار تصادفی خصوصی ۶۴ کاراکتری نگه دارید و هرگز دوباره استفاده
نکنید.

`MAIL_SESSION_SECRET` باید بدون تغییر بماند: تغییر آن نشست‌های وب‌میل را باطل
می‌کند و می‌تواند کلیدهای ذخیره‌شدهٔ ایمیل را ناخوانا کند مگر آن‌که دوباره وارد
شوند. `SESSION_SECRET` یک بازنویسی اختیاری و اختصاصی فقط برای امضای CSRF است؛
Compose آن را الزامی نمی‌داند و به‌طور خودکار نمی‌سازد و در 2FA استفاده نمی‌شود.

`TWO_FACTOR_KEY` یک کلید مستقل و تصادفی ۳۲ بایت یا بیشتر است
(`openssl rand -hex 32`) که فقط برای مهرکردن رازهای 2FA و هش کردن کدهای بازیابی
به‌کار می‌رود. در صورت نبود، `configure-docker.sh`، `install.sh`،
`provision-postgres.sh` و `setup-database.mjs` آن را خودکار می‌سازند و همهٔ سه
فایل Compose آن را الزامی می‌دانند. تغییر یا از‌دست‌رفتن آن رازهای رمزنگاری‌شدهٔ
2FA را ناخوانا و کدهای بازیابی را نامعتبر می‌کند؛ پس از ثبت 2FA آن را دائمی
نگه دارید.

`MAIL_SECRET_KEY` یک بازنویسی پیشرفته و اختیاری فقط برای رمزنگاری ایمیل در
حالت ساکن است. هیچ‌یک از این مقادیر را برای کاربرد دیگری به‌کار نبرید.

### DNS ایمیل (برای ارسال واقعی)

| رکورد | مقدار |
| --- | --- |
| MX | سرور شما، برای هر دامنهٔ میزبانی‌شده |
| SPF | `v=spf1 a mx -all` (هنگام تست از `~all` استفاده کنید) |
| DKIM | رکورد TXT که استودیو ← ایمیل می‌سازد |
| DMARC | با `p=none` شروع کنید و بعداً سخت‌گیرتر کنید |
| PTR | رکورد DNS معکوس هم‌نام با هاست شما (Gmail الزام می‌کند) |

گواهی TLS برای SMTP/IMAP پس از افزودن دامنه به‌صورت خودکار با ACME DNS-01
گرفته می‌شود (اطلاعات ارائه‌دهندهٔ DNS را در استودیو ← ایمیل ← TLS تنظیم کنید).

### اپلیکیشن موبایل (Kotlin Multiplatform + Compose)

اپ با توکن Bearer به نقطه‌پایان‌های `/api/mobile/*` در CMS وصل می‌شود. کد منبع
در پوشهٔ [`mobile/`](mobile/) قرار دارد و جزئیات کامل در
[mobile/README.md](mobile/README.md) آمده است.

**پیش‌نیاز ساخت:** JDK 17 و Android SDK (پلتفرم ۳۵) برای اندروید؛ macOS و
Xcode 15 به بالا برای iOS.

**دانلود نصب‌کنندهٔ موبایل (نسخهٔ ۱٫۳٫۰):**
[صفحهٔ انتشار](https://github.com/ssina-saint-Born/rayomand-cms/releases/tag/mobile-v1.3.0) ·
[دانلود مستقیم APK](https://github.com/ssina-saint-Born/rayomand-cms/releases/download/mobile-v1.3.0/rayomand-cms-installer-1.3.0.apk) ·
[چک‌سام SHA-256](https://github.com/ssina-saint-Born/rayomand-cms/releases/download/mobile-v1.3.0/rayomand-cms-installer-1.3.0.apk.sha256)

> نسخهٔ ۱٫۳٫۰ یک APK امضاشده با کلید Release است (SHA-256: `2f6a6d0cf1482a71ef5d386d5568ad0ac3730146277817493e8bcedeedfb6712`) و از SSH در Ubuntu 20.04–24.04+ پشتیبانی می‌کند (`com.github.mwiede:jsch:0.2.26`). اگر قبلاً نسخهٔ debug-signed را نصب کرده‌اید، یک‌بار آن را حذف کنید و سپس این نسخهٔ release-signed را نصب کنید.

**نصب CMS از روی گوشی (نصب‌کنندهٔ موبایل نسخهٔ ۱٫۳٫۰):** در صفحهٔ ورود روی
**«Install the CMS on your server»** بزنید. اپ آدرس IP سرور، رمز SSH و دامنهٔ
اختیاری را می‌پرسد، سپس نصب را خودش از داخل اپ روی SSH اجرا می‌کند (با کاربر
`root@<ip>:22` و صفحهٔ پیشرفت زنده) و در پایان لینک ورود عمومی را نشان می‌دهد.
کاربر SSH، مسیر نصب و پورت وب پرسیده نمی‌شود. ورودی‌ها اعتبارسنجی و quote
می‌شوند، کلیدها (`SETUP_TOKEN`، `MAIL_SESSION_SECRET` و `TWO_FACTOR_KEY`) فقط
روی سرور ساخته می‌شوند و هرگز در اپ یا payload جاسازی نمی‌شوند، و در checkout
موجود دستورهای `git fetch --depth 1 origin main` و سپس `git reset --hard
FETCH_HEAD` اجرا می‌شوند.

- **نصب مستقیم (ابتدا):** روی سرور تازه، نصب‌کننده ابتدا
  `scripts/provision-postgres.sh` را اجرا می‌کند که پیش از تصمیم دربارهٔ نصب،
  `DATABASE_URL` موجود یا سلامت و اعتبارنامه‌های PostgreSQL محلی را با
  `SELECT 1` بررسی می‌کند، و سپس `install.sh --yes` را اجرا می‌کند. Node نسخهٔ
  ۲۴٫۱۵٫۰ به بالا همچنان پیش‌نیاز است.
- **پشتیبان Docker:** وقتی تأمین PostgreSQL شکست بخورد، نصب‌کننده به استک
  Docker داخلی برمی‌گردد. در صورت نیاز Docker Engine و افزونهٔ Docker Compose v2
  را نصب می‌کند، سپس `scripts/configure-docker.sh --web-port PORT` (یا
  `--domain` وقتی دامنه تنظیم شده باشد) یک `DATABASE_URL` و سه کلید مستقل
  `SETUP_TOKEN`، `MAIL_SESSION_SECRET` و `TWO_FACTOR_KEY` را می‌سازد و
  `docker compose up -d --build` را اجرا می‌کند.

پورت وب نامعتبر در صفحه رد می‌شود (تولیدکنندهٔ shared برای فراخوانی‌های غیر UI
به ۳۱۳۱ برمی‌گردد).

```bash
cd mobile
./gradlew :composeApp:assembleDebug
# فایل APK: composeApp/build/outputs/apk/debug/composeApp-debug.apk

adb install -r composeApp/build/outputs/apk/debug/composeApp-debug.apk
```

> بیلدهای دیباگ با کلید دیباگ استاندارد اندروید برای نصب دستی و تست امضا می‌شوند.
> بیلدهای Release با keystore محلی و git-ignored (`keystore.properties` یا متغیرهای
> محیطی `RAYOMAND_KEYSTORE_*`) امضا می‌شوند و هیچ keystore یا رمزی در مخزن کامیت
> نمی‌شود.

روی شبیه‌ساز، CMS از آدرس `http://10.0.2.2:3131` در دسترس است (آدرس پیش‌فرض در
صفحهٔ ورود). روی دستگاه واقعی، آدرس سرور را در صفحهٔ ورود به IP محلی یا دامنهٔ
خود تغییر دهید. برای iOS، فریم‌ورک را روی مک بسازید:

```bash
cd mobile
./gradlew :composeApp:linkDebugFrameworkIosSimulatorArm64
```

سپس یک اپ Xcode بسازید که از `MainViewController()` متعلق به `ComposeApp`
استفاده کند. ساخت iOS نیاز به امضای اپل دارد و فایل خام قابل توزیع نیست، بنابراین
هیچ باینری آمادهٔ iOS ارائه نمی‌شود — آن را روی مک برای App Store بسازید.

### به‌روزرسانی

```bash
git pull
./scripts/configure-docker.sh      # فقط اگر محیط تغییر کرده باشد
docker compose up -d --build
```

نصب مستقیم:

```bash
git pull
./install.sh
```

مهاجرت‌های پایگاه داده فقط رو به جلو هستند و به‌صورت خودکار در نخستین درخواست
اجرا می‌شوند. دفتر مهاجرت فعلی تا **v30** است؛ v18 تا v30 پشتیبانی و صندوق
تماس، ارجاع کاربر، تلاش‌های پرداخت، هویت تلگرام و محافظت از بازپخش، فرادادهٔ
محدودشدهٔ OTP، یکتاسازی پرداخت/بازپرداخت، رزرو کوپن، پاک‌سازی حریم اعلان‌ها،
وضعیت خوانده‌شدن تیکت، ایندکس محدودیت تماس و سوابق ماندگار تحویل تأیید پرداخت
را اضافه می‌کنند. پیش از ارتقا از PostgreSQL و ذخیره‌سازی ماندگار آپلود، دانلود
و فرانت‌اند پشتیبان بگیرید.

برای آزمون smoke فروشگاه `npm run test:commerce` را اجرا کنید.
`npm run test:woo` فقط تا یک نسخهٔ بعد نام مستعار موقت همان ورودی
`commerce-smoke.mjs` است؛ اتوماسیون جدید باید از `test:commerce` استفاده کند.

### مجوز

Rayomand CMS نرم‌افزار متن‌باز تحت **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** است. شما آزاد هستید:

- از نرم‌افزار استفاده، مطالعه و اجرا کنید — از جمله به‌صورت تجاری و به‌عنوان سرویس میزبانی‌شده؛
- کد منبع را تغییر دهید و نسخه‌ها را توزیع کنید؛
- نرم‌افزار یا نسخه‌های تغییریافته را توزیع کنید، به شرط حفظ اعلان‌های کپی‌رایت و ارائهٔ کد منبع تحت همان مجوز.

بر اساس AGPLv3، اگر نرم‌افزار را تغییر دهید و کاربران از طریق شبکه با آن تعامل کنند، باید کد منبع کامل نسخهٔ تغییریافتهٔ خود را تحت AGPLv3 در اختیار آنان قرار دهید. این نرم‌افزار بدون ضمانت ارائه می‌شود.

متن کامل مجوز را در فایل [LICENSE](LICENSE) ببینید.

### ساختار پروژه

```
app/            مسیرهای Next.js (استودیو، فروشگاه، API، احراز هویت)
components/     رابط React (استودیو، فروشگاه، بلوک‌ها)
lib/            منطق اصلی (db، auth، posts، comments، mail، theme، shop، seo…)
mobile/         اپ Kotlin Multiplatform (androidMain / iosMain / commonMain)
vendor/         سرور مرجع صدور لایسنس + ابزار بسته‌بندی (بدون کلید خصوصی)
public/         دارایی‌های برند (فرانت‌اندهای ساخته‌شده در git نیستند)
scripts/        ابزار نصب، دیمن ایمیل، تست‌های smoke
install.sh      نصب‌کنندهٔ مستقیم
compose.yaml    پشتهٔ مستقل Docker (PostgreSQL همراه، پورت وب و ایمیل روی میزبان)
compose.coolify.yaml        پشتهٔ Docker Compose برای Coolify (بدون پورت وب/ایمیل روی میزبان)
compose.external-db.yaml    پشتهٔ فقط‌اپ برای PostgreSQL موجود
Dockerfile      ایمیج چندمرحله‌ای تولید
```

---

Copyright © 2026 Sina Valizadeh (Rayomand Technology). Licensed under GNU AGPLv3.
