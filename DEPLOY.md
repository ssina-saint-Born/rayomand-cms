# Deploying Rayomand CMS

Three ways to run this in production. All of them run the **same** process
model: a Next.js server plus the built-in mail engine, under one parent
(`scripts/serve.ts`), so the site and mail start and stop together.

There is no external SMTP relay to configure. The CMS sends application email
from a mailbox that lives inside it.

**PostgreSQL 14+ is the only runtime database.** Any SQLite files left under
`data/_legacy/` are a stale archive from an earlier storage engine. The
application never reads them and does not migrate from them at startup. Do not
treat that folder as a live database or as a recovery source for current data.

For a new manual checkout, use the recommended folder name **`rayomand-cms`**.
Keep an existing checkout's directory and configured paths even if it still has
an older folder name; this deployment guide does not rename it.

**There is exactly one user-facing database setting:** `DATABASE_URL`, in the
form `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`. Set it in uppercase,
exactly as written. Split `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` /
`POSTGRES_PORT` values are legacy: the scripts convert them automatically, but
do not add them by hand. Inside the bundled Docker stack, the official postgres
`*_FILE` variables are implementation detail, not user inputs.

- [Option A — bare metal / VPS with systemd](#option-a--bare-metal--vps-with-systemd)
- [Option B — Docker Compose](#option-b--docker-compose)
- [Option C — Coolify](#option-c--coolify)
- [Secrets and the setup token](#secrets-and-the-setup-token)
- [Mail engine: what runs, and what it needs](#mail-engine-what-runs-and-what-it-needs)
- [Updating](#updating)
- [Troubleshooting](#troubleshooting)

---

## Option A — bare metal / VPS with systemd

Requirements: Linux, Node 24.15.0+, and root (or sudo). PostgreSQL 14+ is installed by
the provisioning script when it is missing.

```bash
git clone https://github.com/ssina-saint-Born/rayomand-cms.git /opt/rayomand
cd /opt/rayomand

sudo bash scripts/provision-postgres.sh
sudo env WEB_PORT=3131 bash ./install.sh --yes
```

`scripts/provision-postgres.sh`:

- exits quietly if `DATABASE_URL` is already present in `.env`;
- authenticates any existing `DATABASE_URL` with `SELECT 1` before returning;
- probes local PostgreSQL readiness and administrative credentials before
  installing packages, and fails without replacing a present but broken server;
- installs PostgreSQL 14+ from apt, dnf, yum or apk when no server is available,
  starts it, and refuses to continue if the installed version is older than 14;
- creates a dedicated `rayomand` role and database (idempotently, and it resets
  the role password on rerun);
- writes `DATABASE_URL=postgresql://rayomand:<password>@127.0.0.1:<port>/rayomand`
  plus independent `SETUP_TOKEN`, `MAIL_SESSION_SECRET` and `TWO_FACTOR_KEY`
  values into `.env`.

If PostgreSQL already exists, skip that script and either export the URL or let
the installer ask:

```bash
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/rayomand ./install.sh --yes
```

The installer walks through:

1. **Preflight** — checks Node, npm, database URL validity, write access, that
   the web port is free, and whether outbound port 25 is reachable. A busy port
   25 or blocked outbound 25 is a *warning*: the site still runs and local
   mailboxes still work; only external delivery is affected.
2. **Configuration** — requires one `DATABASE_URL`, normalizes legacy split
   fields into that URL, preserves existing secrets, generates `SETUP_TOKEN`,
   `MAIL_SESSION_SECRET` and `TWO_FACTOR_KEY` when missing, and writes `.env`
   with mode `600`.
3. **Dependencies + build** — `npm ci` and `npm run build`.
4. **Database** — authenticates and runs `SELECT 1` through `db-preflight.mjs`
   without logging the URL. An unavailable database is a warning at this stage;
   schema migrations run on the first HTTP request after PostgreSQL is started.
5. **Service** — installs `/etc/systemd/system/rayomand.service` running
   `scripts/serve.ts` as the invoking user, with `AmbientCapabilities=CAP_NET_BIND_SERVICE`
   so the mail daemon can bind 25/143/110 without running as root.

Remove the service but keep data:

```bash
./install.sh --uninstall
```

### After install

1. Open `http://<server>:3131`.
2. Paste the `SETUP_TOKEN` from `.env` to create the owner account.
3. **Studio → Mail** → add your domain, then create the `no-reply` mailbox
   (the screen has a one-click "set up system mailbox" button).
4. Publish the MX, SPF and DKIM records the Mail screen shows at your DNS host.

Logs:

```bash
sudo journalctl -u rayomand -f
```

Bare-metal data persists under the install directory: `data/` (mail and logs),
`public/uploads/`, `public/downloads/` and `public/frontends/`. The stale
`data/_legacy/` SQLite archive is not runtime data and is excluded from backup
and restore planning for the current CMS.

---

## Option B — Docker Compose

Prerequisite: **Docker Engine** must be installed and running, with the
**Docker Compose v2 plugin** available (`docker compose version`). The deploying
user must be able to run Docker directly or through `sudo`.

`compose.yaml` is the normal standalone stack: the app plus a bundled
PostgreSQL container, with host mappings for the web port and the mail ports.

```bash
cp .env.example .env
./scripts/configure-docker.sh          # or: bash scripts/configure-docker.sh
docker compose up -d --build
```

`scripts/configure-docker.sh`:

- writes the single `DATABASE_URL`, replacing the example placeholder with a
  fresh password on first run, and validates/canonicalizes the PostgreSQL URL
  with percent-encoded credentials;
- writes mode-600 dotenv values with Compose-safe quoting, so literal `$`, `#`,
  quotes, and backslashes are not interpolated or split into extra entries;
- converts any legacy `POSTGRES_*` entries and removes them;
- generates `SETUP_TOKEN`, `MAIL_SESSION_SECRET` and `TWO_FACTOR_KEY`
  independently if absent;
- optionally sets `WEB_PORT` via `--web-port PORT` (default 3131, validated as
  1–65535);
- is idempotent — rerunning keeps the existing URL and secrets.

Open `http://localhost:3131` and paste `SETUP_TOKEN`.

For an existing PostgreSQL server, use the app-only file instead:

```bash
cp .env.example .env
# set DATABASE_URL to that server, then add the two secrets
docker compose -f compose.external-db.yaml up -d --build
```

Notes:

- The app container is granted **only** `NET_BIND_SERVICE` so the mail daemon can
  bind privileged ports. It runs as an unprivileged user, with `NoNewPrivileges`
  and a read-only system in the bare-metal unit; the container relies on the
  non-root user instead.
- `compose.yaml` and `compose.external-db.yaml` publish the web port and mail
  host ports 25/587/465/143/993/110/995 by default. Override an occupied host
  port with its independent `MAIL_*_HOST_PORT` variable; for example,
  `MAIL_SMTP_HOST_PORT=2525` maps host 2525 to container 25. A conflicting fixed
  mapping prevents the app container from starting rather than being silently
  skipped. Internet inbound SMTP normally still requires public port 25 and MX.
- Internal `MAIL_*_PORT` values plus `MAIL_SECRET_KEY`,
  `RAYOMAND_INTERNAL_ORIGIN`, and `RAYOMAND_TRUSTED_PROXIES` are forwarded by all
  Compose variants. `compose.coolify.yaml` still publishes no host mail ports.
- Named volumes keep PostgreSQL data (`pgdata`), `frontends`, `uploads`,
  `downloads` and app data (`appdata`, which holds mail and logs) across
  rebuilds. On an initialized `pgdata` volume, bootstrap compares the requested
  username, password, and database name with its private metadata. A change is
  refused before any bootstrap file is overwritten; keep the current URL, or
  back up and deliberately recreate the volume (which erases the database).

---

## Option C — Coolify

Use Coolify's **Docker Compose** build pack in **normal** mode — not Raw
Compose, because Coolify must add the Traefik labels for HTTPS.

1. New resource → **Docker Compose** (from the public Git repository
   `https://github.com/ssina-saint-Born/rayomand-cms`).
2. **Base Directory:** `/`
3. **Compose location:** `/compose.coolify.yaml`
4. **Domain** — set it on service `app` and include the internal port:
   `https://cms.example.com:3131`. Coolify's Compose path assumes port 80 when
   the domain has no port, which routes to nothing and shows a self-signed
   certificate plus "no available server". The app also listens on port 80 as a
   fallback (`WEB_ALIAS_PORT`), so `https://cms.example.com` works too, but
   naming `:3131` is the unambiguous choice.
5. Environment variables — only these four are required:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | `postgresql://rayomand:<password>@postgres:5432/rayomand` |
   | `SETUP_TOKEN` | `openssl rand -hex 32` |
   | `MAIL_SESSION_SECRET` | a second, separate `openssl rand -hex 32` |
   | `TWO_FACTOR_KEY` | a third, separate `openssl rand -hex 32` |

   Generate the secrets with `openssl rand -hex 32` and never reuse one value
   for another. The database host is the Compose service name `postgres`; the
   bundled stack ignores any other host in the URL and still connects to its own
   `postgres` service with the same credentials, so a Coolify-generated or
   external hostname will not break the deployment. Use
   `compose.external-db.yaml` to target an external database on purpose.
6. Deploy. Open the generated HTTPS domain and paste `SETUP_TOKEN` to create the
   owner.

Optional `MAIL_SECRET_KEY`, `SESSION_SECRET`, `RAYOMAND_INTERNAL_ORIGIN`,
`RAYOMAND_TRUSTED_PROXIES`, and internal `MAIL_*_PORT` values are forwarded when
set. They are not additional required deployment variables. `SESSION_SECRET` is
an optional dedicated override for CSRF signing only; Compose does not require or
auto-generate it, and 2FA does not use it.

`compose.coolify.yaml` bundles PostgreSQL and publishes **no** host web or mail
ports; Traefik reaches `app:3131` over the internal network, so HTTPS is handled
at the proxy. Named volumes (`pgdata`, `frontends`, `uploads`, `downloads`,
`appdata`) persist database, frontend, upload, download and mail/app data across
redeploys.

`app` is the first service in the file on purpose: Coolify attaches a domain to
the first service when none is selected, and the one-shot `postgres-init` exits
immediately, which would produce a self-signed certificate and "no available
server".

### If the domain shows "no available server" or an untrusted certificate

1. Open the resource → **Domains** and confirm the domain is on service `app`
   with port `3131` (`https://host:3131`).
2. Confirm the certificate in the browser is issued to your hostname, not
   `TRAEFIK DEFAULT CERT`. A self-signed default certificate means Traefik has no
   router for that host yet.
3. Server → Proxy → **Restart Proxy** after changing domains or the Compose file.
4. For Cloudflare, keep SSL/TLS mode on **Full (strict)**. "Flexible" makes
   Cloudflare talk HTTP to port 443 and is a common cause of this error.

### If owner creation says "Invalid origin"

The setup endpoint refuses a bootstrap request whose `Origin` host is not the
site's own host. That check only runs when the request actually carries the
public hostname — from `X-Forwarded-Host`, `X-Forwarded-Server`, a public
`Host`, or `PUBLIC_ORIGIN` / `APP_URL` / `SITE_URL` / `COOLIFY_URL` /
`COOLIFY_FQDN` / `SERVICE_FQDN_*` / `SERVICE_URL_*`. Coolify sets
`COOLIFY_FQDN`/`SERVICE_URL_<service>` itself, so normally nothing needs
configuring.

If a proxy strips all of those and leaves only the internal container address,
there is nothing meaningful to compare against: a forged post and a real
browser would arrive identically. The endpoint then falls back to `SETUP_TOKEN`,
which it requires anyway. The container log says which path was taken:

```
[setup] no public host in the request (host="10.0.1.7:3131"); origin "cms.example.com" left to SETUP_TOKEN
[setup] origin rejected: origin="evil.example" public=["cms.example.com"] host="10.0.1.7:3131"
```

The first line is benign and the request proceeds. The second means a real
mismatch was refused; make the public host resolve to your domain — setting
`PUBLIC_ORIGIN` to the exact address (`https://cms.example.com`) is the direct
fix.

Schemes are never compared, so `X-Forwarded-Proto: http` on an `https` page is
harmless.

To confirm which build a container runs, `GET /api/auth/setup` returns
`{"required":…,"build":"…","guard":…}`, and the first line of the container log
prints `[serve] build <id>`. If `guard` is lower than the value in this
repository, the container is stale and needs a redeploy.


### Automatic deploys

In Coolify, enable the webhook for the application and add it under the GitHub
repository's webhook settings. Public repositories need no GitHub Actions
workflow. After that, each push to `main` triggers a redeploy.

### Coexisting with Stalwart on the same host

If Stalwart already runs in Coolify, host ports 25 and the other mail ports are
open and owned by Stalwart — that arrangement is fine and nothing needs to be
stopped. `compose.coolify.yaml` publishes no host mail ports, so it cannot
collide with Stalwart: the Rayomand web UI, webmail client and **outbound** mail
work inside its own isolated container network.

**External inbound SMTP/IMAP to Rayomand will not be reachable** in that setup.
That is a deliberate routing decision, not a defect. If you want Rayomand to own
inbound mail for a domain, decide explicitly which mail server owns each public
port plus the matching DNS/MX records; two servers cannot bind the same host
IP:port. Choose one owner per port and point the domain's MX at it.

---

## Secrets and the setup token

| Variable | What it is | Lifetime |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL; it contains the database password, so treat it as sensitive | Permanent |
| `SETUP_TOKEN` | One-time bootstrap secret checked only by `/api/auth/setup` while no CMS user exists | Until the first owner is created |
| `MAIL_SESSION_SECRET` | Signs webmail session cookies, is the primary key for encrypted at-rest mail settings, and derives the default CSRF signing key (domain-separated) unless `SESSION_SECRET` is set | Permanent; private and unchanged |
| `TWO_FACTOR_KEY` | Independent 32+ byte secret used only for 2FA AES-256-GCM secret sealing and recovery-code HMAC hashing | Permanent once 2FA is enrolled; private and unchanged |
| `MAIL_SECRET_KEY` | Optional advanced override for at-rest mail encryption only | Optional |

`SETUP_TOKEN` is **not** a login token, database password, mobile bearer token,
or GitHub PAT. It only creates the first owner. Once an owner exists it no longer
grants access. Compose still requires it to be non-empty, so keep a private
random 64-hex-character value and never reuse it for anything else.

`MAIL_SESSION_SECRET` must stay the same. Rotating it invalidates webmail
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

Do not reuse these values for each other.

---

## Operator-configured commerce and identity services

These are Studio-managed settings, not additional deployment URLs or secrets
that a frontend should invent.

- **Zarinpal:** in **Studio → Commerce → Settings**, set
  `payment_zarinpal_enabled` and `payment_zarinpal_merchant_id`.
  `payment_zarinpal_sandbox` defaults enabled; disable it only for the live
  merchant account. `payment_zarinpal_callback_base` defaults empty, so payment
  start uses the configured public site origin when available, then the
  proxy-aware public request origin. Configure an explicit callback base when
  the deployment cannot expose a trustworthy origin, and keep the public
  origin/callback path reachable through the existing proxy.
- **Amount and currency:** Zarinpal amounts are normally **IRR**. Configure the
  shop/order currency consistently, normally IRR, and make the gateway amount
  match the order currency and total exactly. The provider rounds the amount to
  a whole unit and sends no currency field; there is no client conversion or
  client-supplied total. Server-side callback verification and amount matching
  are required before an order is treated as paid.
- **Mock provider:** `payment_mock_enabled` defaults off. The provider is
  rejected in production even if enabled, makes no real charge, and exists only
  to exercise the verified callback flow in development.
- **Order bot notifications:** `super_admin_bot_url` is the operator's complete
  bot send endpoint and defaults to an empty string. No hostname is assumed.
  Sending is skipped until both the endpoint and recipients are configured.
- **Telegram:** configure `telegram_bot_token` and `telegram_login_enabled` in
  the access messenger settings. Sign-in validates Telegram init data; account
  linking requires an existing session and rejects replayed init data or an
  identity already linked to another account.

---

## Mail engine: what runs, and what it needs

`scripts/serve.ts` starts:

| Service | Default port | Purpose |
| --- | --- | --- |
| Web (Next.js) | 3131 | Admin, storefront, webmail, public API |
| SMTP inbound | 25 | Receives mail for your domains |
| Submission | 587 | Authenticated send from webmail |
| SMTPS | 465 | Implicit TLS submission |
| IMAP / IMAPS | 143 / 993 | Webmail and any IMAP client |
| POP3 / POP3S | 110 / 995 | POP3 clients |

Ports are overridable with the internal `MAIL_*_PORT` variables in `.env`.
Standalone and external-database Compose files separately expose
`MAIL_*_HOST_PORT` for the host side of each mapping, so an occupied host port
can move without changing the port the app listens on. Coolify does not publish
host mail ports.

**DNS you must publish** (shown in Studio → Mail):

- `MX` → your server, for each hosted domain.
- `SPF`: `v=spf1 a mx -all` (or `~all` while testing).
- `DKIM`: the TXT record the Mail screen generates.
- `DMARC`: start with `p=none` and tighten after a week of clean reports.
- A `PTR` (reverse DNS) record matching your hostname — Gmail rejects mail
  whose HELO name does not resolve back to the sending IP.

TLS certificates for SMTP/IMAP are obtained automatically (ACME DNS-01) once a
domain is added; set the DNS provider credentials in Studio → Mail → TLS.

---

## Updating

Docker:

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

Migrations are forward-only and run on first request; there is no separate
migrate step. `npm run db:setup` (`setup-database.mjs`) also reads only
`DATABASE_URL`, migrates legacy split fields, and verifies reachability. The
current migration ledger runs through **v30**.

For bundled Docker, do not change the username, password, or database name in
`DATABASE_URL` while retaining an initialized `pgdata` volume. PostgreSQL applies
its bootstrap credentials only on first initialization; Rayomand detects the
mismatch and stops instead of silently breaking the app/database connection.
Restore the previous URL, deliberately recreate the volume after a verified
backup, or migrate to `compose.external-db.yaml`.

| Version | Added or normalized |
| --- | --- |
| v18 | Support tickets, ticket messages and public contact inbox |
| v19 | Referral codes and one-time signup attribution |
| v20 | Online-payment attempt audit records |
| v21 | Linked identities, Telegram login timestamp, and nullable email/password for Telegram-native accounts |
| v22 | Telegram init-data replay hash |
| v23 | Canonical theme values and modeling index-name cleanup |
| v24 | Durable Telegram replay records |
| v25 | Scoped OTP attempt metadata |
| v26 | Payment/refund idempotency and coupon usage reservations |
| v27 | Removal of unsafe legacy customer-visible staff notifications |
| v28 | Per-user ticket read state |
| v29 | Contact rate-limit lookup index |
| v30 | Durable order payment-confirmation email/SMS/notification delivery records |

Before upgrading, take and verify a PostgreSQL backup and a backup of persistent
uploads, protected downloads, frontends and mail data. Migration 23 rewrites
stored theme references; do not restore an old database over a newer one or use
`data/_legacy/` as a migration source.

---

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Site loads, mail never arrives | Inbound 25 is not routed to Rayomand (another mail server owns it, or `compose.coolify.yaml` publishes no mail ports), or a missing MX record |
| Compose reports a mail port is already allocated | Set that service's `MAIL_*_HOST_PORT` to a free host port; a fixed conflicting mapping stops the app container |
| `postgres-init` says DATABASE_URL does not match the existing cluster | An initialized `pgdata` volume has different credentials/database metadata; restore the previous URL or back up and deliberately recreate the volume |
| Mail to Gmail only fails | Missing/incorrect PTR, SPF, or DKIM |
| "Outbound 25 blocked" in installer | Ask your provider to enable port 25 |
| Service exits immediately | `journalctl -u rayomand` shows the error; often a bad `DATABASE_URL` |
| "DATABASE_URL is not a valid URL" | Use the full `postgresql://USER:PASSWORD@HOST:PORT/DATABASE` form |
| Setup page says already configured | A user exists; sign in instead of setting up again |
