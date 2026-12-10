// The vendor storefront HTTP service. It speaks the three-endpoint contract
// the CMS consumer expects (see ../../lib/theme/vendor.ts on the CMS side):
//
//   POST /api/license/activate   { serial, host, fingerprint, cms_version }
//        → 200 { ok: true, token, download_url, theme, expires_at }
//        → 4xx { ok: false, reason, message }
//   GET  /api/license/download/:token   (token consumed single-use)
//        → 200 the package ZIP
//   GET  /healthz
//
// Configuration is environment only, so the shop can wrap this in its own
// process manager or run it behind its existing TLS site.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { LicenseStore, DownloadTokens, canActivate, normalizeSerial } from "./license.js";

export interface StoreConfig {
    port: number;
    host: string;
    dataFile: string;
    packagesDir: string;
    /** Public origin of this store, used to build the download_url. */
    origin: string;
    maxPackageBytes: number;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): StoreConfig {
    const port = Number(env.STORE_PORT || 8088);
    const host = env.STORE_HOST || "127.0.0.1";
    const packagesDir = env.STORE_PACKAGES_DIR || path.join(process.cwd(), "packages");
    const origin = (env.STORE_ORIGIN || `http://${host}:${port}`).replace(/\/+$/, "");
    return {
        port: Number.isFinite(port) && port > 0 ? port : 8088,
        host,
        dataFile: env.STORE_DATA_FILE || path.join(process.cwd(), "data", "serials.json"),
        packagesDir,
        origin,
        maxPackageBytes: Number(env.STORE_MAX_PACKAGE_BYTES || 256 * 1024 * 1024),
    };
}

export function createStoreServer(config: StoreConfig, deps: { store: LicenseStore; tokens: DownloadTokens } ) {
    const { store, tokens } = deps;
    return http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", `http://${config.host}:${config.port}`);
        try {
            if (req.method === "GET" && url.pathname === "/healthz") {
                return json(res, 200, { ok: true, service: "rayomand-theme-store", serials: store.list().length });
            }

            if (req.method === "POST" && url.pathname === "/api/license/activate") {
                const body = await readJson(req);
                const serial = normalizeSerial(String(body.serial || ""));
                const host = String(body.host || "").split(":")[0].toLowerCase();
                const fingerprint = String(body.fingerprint || "");
                if (!serial || !host)
                    return json(res, 400, { ok: false, reason: "serial", message: "A serial and the site host are required." });

                const record = store.find(serial);
                if (!record)
                    return json(res, 403, { ok: false, reason: "serial", message: "This serial is not known to this store." });
                const decision = canActivate(record, host, fingerprint);
                if (!decision.ok)
                    return json(res, 403, { ok: false, reason: decision.reason, message: decision.message });

                store.addActivation(record.serial, { host, fingerprint, token_id: "" });
                const token = tokens.mint(record.serial, host, fingerprint, record.product);
                return json(res, 200, {
                    ok: true,
                    token: token.id,
                    download_url: `${config.origin}/api/license/download/${token.id}`,
                    theme: record.theme,
                    expires_at: new Date(token.expires_at).toISOString(),
                });
            }

            if (req.method === "GET" && url.pathname.startsWith("/api/license/download/")) {
                const id = url.pathname.slice("/api/license/download/".length);
                const token = tokens.consume(id);
                if (!token)
                    return json(res, 403, { ok: false, message: "This download link is invalid, expired, or already used." });
                const record = store.find(token.serial);
                if (!record || record.revoked)
                    return json(res, 403, { ok: false, message: "This serial is no longer valid." });
                const file = packagePath(config, record);
                if (!file || !fs.existsSync(file))
                    return json(res, 404, { ok: false, message: "The purchased package is not available for download. Contact the vendor." });
                const size = fs.statSync(file).size;
                if (size > config.maxPackageBytes)
                    return json(res, 413, { ok: false, message: "The package is larger than the store allows." });
                res.writeHead(200, {
                    "content-type": "application/zip",
                    "content-length": String(size),
                    "cache-control": "no-store",
                });
                fs.createReadStream(file).pipe(res);
                return;
            }

            json(res, 404, { ok: false, message: "Not found." });
        }
        catch (error) {
            json(res, 500, { ok: false, message: error instanceof Error ? error.message : String(error) });
        }
    });
}

function packagePath(config: StoreConfig, record: { product: string }): string {
    // Convention: packages/<product>.zip (or any file named <product>*).
    const direct = path.join(config.packagesDir, `${record.product}.zip`);
    if (fs.existsSync(direct)) return direct;
    try {
        const match = fs.readdirSync(config.packagesDir).find((name) => name.startsWith(`${record.product}-`) && name.endsWith(".zip"));
        if (match) return path.join(config.packagesDir, match);
    }
    catch { /* packages directory missing */ }
    return "";
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 64 * 1024) { reject(new Error("Request too large.")); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
            catch { reject(new Error("Invalid JSON body.")); }
        });
        req.on("error", reject);
    });
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
}

/** Start the service. Resolves with the actual port once listening. */
export async function serveStore(config: StoreConfig, deps: { store: LicenseStore; tokens: DownloadTokens }): Promise<http.Server> {
    const server = createStoreServer(config, deps);
    await new Promise<void>((resolve) => server.listen(config.port, config.host, resolve));
    return server;
}