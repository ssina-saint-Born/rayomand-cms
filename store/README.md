# Vendor storefront — frontend serials for Rayomand CMS

This is the **store side** of the frontend license flow. Your shop sells a
frontend (a ZIP package), the buyer pastes the purchase serial into their own
CMS, and the CMS downloads, hash-verifies and installs it. One serial installs
on one site.

```
buyer pays on your shop
  └─ you issue a serial (CLI or checkout webhook)
        buyer opens their CMS → Studio → Appearance → Install with serial
              CMS ──POST /api/license/activate──▶ your store
              CMS ◀── { token, download_url } ───── your store
              CMS ──GET /api/license/download/:token──▶ your store (ZIP)
              CMS verifies every file hash, then installs
```

The CMS consumer side already exists (`lib/theme/`, `app/api/content/themes`).
This directory implements the three endpoints it calls. It runs with **no
runtime dependencies** (Node's standard library only), so a small shop can run
it next to its existing checkout; a production shop swaps `src/license.ts` for
its own database and keeps `src/server.ts` untouched.

## The contract (what your web team must implement)

| Endpoint | Request | Success | Failure |
| --- | --- | --- | --- |
| `POST /api/license/activate` | `{ serial, host, fingerprint, cms_version }` | `200 { ok: true, token, download_url, theme, expires_at }` | `403/409 { ok: false, reason, message }` |
| `GET /api/license/download/:token` | token in the path, single use | `200` `application/zip` | `403` invalid/used/expired, `404` package missing |
| `GET /healthz` | — | `200 { ok: true }` | — |

Rules the CMS relies on:

1. **`download_url`** must be absolute, or relative to your base — the token
   lives in the URL path, because the CMS fetches it with plain `fetch()` and
   sends no extra headers.
2. **One serial, one site.** Repeat activation from the same site (same
   `fingerprint` or `host`) may re-arm so the owner can reinstall; a different
   site is refused with `reason: "install_limit"`.
3. **Tokens are short-lived and single-use** (default 30 minutes here).
4. **The serial is yours to revoke** — the CMS checks again on every download.
5. **`fingerprint`** is a random id the CMS generates once per install and
   keeps; treat it as the install's identity.

## Running it

```bash
cd store
npm install
npm run build          # emits dist/
npm start              # http://127.0.0.1:8088
```

Configuration (environment):

| Variable | Default | Meaning |
| --- | --- | --- |
| `STORE_PORT` | `8088` | listen port |
| `STORE_HOST` | `127.0.0.1` | bind address — put it behind your TLS site for the public storefront |
| `STORE_ORIGIN` | `http://host:port` | public origin used to build `download_url` |
| `STORE_DATA_FILE` | `./data/serials.json` | serial records (mode 0600) |
| `STORE_PACKAGES_DIR` | `./packages` | where `<product>.zip` or `<product>-<version>.zip` lives |
| `STORE_MAX_PACKAGE_BYTES` | `268435456` | refuse larger downloads |

## Issuing serials (from your checkout)

```bash
# after a successful payment:
node --import tsx src/cli.ts issue --product harbor --buyer customer@example.com --sites 1
# → RAY-A1B2C-3D4EF-5G6HI    (hand this to the buyer)

npm run list      # every serial, activations and revocations
npm run revoke -- --serial RAY-A1B2C-3D4EF-5G6HI
```

The `product` is the package file name under `packages/` (without the port
suffix). `--sites 2` sells a license valid on two installs.

## The package ZIP

Same format the CMS downloads and verifies (`lib/theme/package.ts`):

- `manifest.json` with `format: 1`, `slug`, `name`, `version`, `install_class`
  (`t1` declarative theme … `t4` raw bundle), `cms_major`, and
  `files: { "<path>": "<sha256 hex>" }` for every payload file.
- Payload files next to it. Any undeclared file, or a hash mismatch, and the
  install is refused before anything is written.

`install_class` meanings: `t1` declarative theme (JSON), `t2` prebuilt static
frontend (`entry: "index.html"`), `t3` server-rendered frontend
(`start: { command, port }`), `t4` raw bundle for another CMS.

## Tests

```bash
npm test    # serial lifecycle + the HTTP contract over a real server
npm --prefix .. run test:vendor   # the CMS consumer side against a mock store
```

## Security notes

- The store never sends the package to anyone without a fresh activation.
- Activation answers `ok:false` with a `reason` — the CMS shows it verbatim to
  the owner, so write messages for a human.
- Keep `data/serials.json` private (it is written mode 0600) and run the
  service behind your existing TLS site with `STORE_HOST` on loopback if a
  reverse proxy fronts it.
- Rate-limit `/api/license/activate` at your proxy if it is publicly reachable.