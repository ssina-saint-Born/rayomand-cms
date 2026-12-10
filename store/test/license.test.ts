// Store tests: serial lifecycle and the HTTP contract, end to end over a real
// server with a real ZIP, exactly as the CMS consumer talks to it.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { LicenseStore, DownloadTokens, canActivate, normalizeSerial, randomSerial } from "../src/license.js";
import { serveStore, configFromEnv, type StoreConfig } from "../src/server.js";

function tempPaths() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rayomand-store-"));
    return { root, dataFile: path.join(root, "serials.json"), packagesDir: path.join(root, "packages") };
}

function makeConfig(root: string): { config: StoreConfig; dataFile: string; packagesDir: string } {
    const dataFile = path.join(root, "serials.json");
    const packagesDir = path.join(root, "packages");
    fs.mkdirSync(packagesDir, { recursive: true });
    const config: StoreConfig = {
        port: 0,
        host: "127.0.0.1",
        dataFile,
        packagesDir,
        origin: "http://store.test",
        maxPackageBytes: 1024 * 1024,
    };
    return { config, dataFile, packagesDir };
}

function writeTestPackage(packagesDir: string, product = "harbor") {
    const manifest = { format: 1, slug: product, name: "Harbor", version: "1.0.0", install_class: "t1", cms_major: 14, files: {} };
    const payload = Buffer.from("theme payload");
    manifest.files["theme.bin"] = crypto.createHash("sha256").update(payload).digest("hex");
    const entries = [{ name: "theme.bin", data: payload }, { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) }];
    // Local ZIP writer: store-only entries, no compression needed for the test.
    const local: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const crc = crc32(entry.data);
        const head = Buffer.alloc(30);
        head.writeUInt32LE(0x04034b50, 0);
        head.writeUInt16LE(0x0800, 6);
        head.writeUInt32LE(crc, 14);
        head.writeUInt32LE(entry.data.length, 18);
        head.writeUInt32LE(entry.data.length, 22);
        head.writeUInt16LE(name.length, 26);
        local.push(head, name, entry.data);
        const c = Buffer.alloc(46);
        c.writeUInt32LE(0x02014b50, 0);
        c.writeUInt16LE(0x0800, 8);
        c.writeUInt32LE(crc, 16);
        c.writeUInt32LE(entry.data.length, 20);
        c.writeUInt32LE(entry.data.length, 24);
        c.writeUInt16LE(name.length, 28);
        c.writeUInt32LE(offset, 42);
        central.push(c, name);
        offset += head.length + name.length + entry.data.length;
    }
    const centrals = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centrals.length, 12);
    eocd.writeUInt32LE(offset, 16);
    const zip = Buffer.concat([...local, centrals, eocd]);
    const file = path.join(packagesDir, `${product}.zip`);
    fs.writeFileSync(file, zip);
    return file;
}

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c;
        t[n] = (c ^ 0xffffffff) >>> 0;
    }
    return t;
})();
function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

test("license: issue activates once and enforces the install limit", () => {
    const { root, dataFile } = tempPaths();
    try {
        const store = new LicenseStore(dataFile);
        const record = store.issue({ product: "harbor", theme: "harbor", buyer: "buyer@example.com", sites: 1 });
        assert.equal(record.sites, 1);
        assert.match(record.serial, /^RAY-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/);

        const first = canActivate(record, "site-a.example", "fp-1");
        assert.equal(first.ok, true);
        const used = store.addActivation(record.serial, { host: "site-a.example", fingerprint: "fp-1", token_id: "t1" });
        assert.equal(used.activations.length, 1);

        const second = canActivate(store.find(record.serial)!, "site-b.example", "fp-2");
        assert.equal(second.ok, false);
        assert.equal(second.reason, "install_limit");
    }
    finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("license: the same site may re-arm; a revoked serial may not", () => {
    const { root, dataFile } = tempPaths();
    try {
        const store = new LicenseStore(dataFile);
        const record = store.issue({ product: "harbor", sites: 1 });
        store.addActivation(record.serial, { host: "site-a.example", fingerprint: "fp-1", token_id: "t1" });
        assert.equal(canActivate(store.find(record.serial)!, "site-a.example", "fp-1").ok, true, "same site re-arms");

        store.revoke(record.serial);
        const afterRevoke = canActivate(store.find(record.serial)!, "site-a.example", "fp-1");
        assert.equal(afterRevoke.ok, false);
        assert.equal(afterRevoke.reason, "revoked");
    }
    finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("license: serial normalisation accepts pasted text with spaces", () => {
    const serial = randomSerial();
    assert.equal(normalizeSerial(serial.toLowerCase().replace(/-/g, " ")), serial);
    assert.equal(normalizeSerial(serial), serial);
});

test("server: activate, download once, then refuse the burned token", async () => {
    const { root } = tempPaths();
    const { config, packagesDir } = makeConfig(root);
    const server = await serveStore(config, { store: new LicenseStore(config.dataFile), tokens: new DownloadTokens() });
    try {
        writeTestPackage(packagesDir);
        const store = new LicenseStore(config.dataFile);
        const record = store.issue({ product: "harbor", sites: 1 });
        const port = (server.address() as any).port;
        const base = `http://127.0.0.1:${port}`;

        const activation = await fetch(`${base}/api/license/activate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ serial: record.serial, host: "cms.example.com", fingerprint: "fp-1", cms_version: "1.0.0" }),
        });
        const activationJson: any = await activation.json();
        assert.equal(activation.status, 200, JSON.stringify(activationJson));
        assert.equal(activationJson.ok, true);
        assert.ok(activationJson.token, "a token is issued");
        assert.equal(activationJson.theme, "harbor");

        const downloadUrl = String(activationJson.download_url).replace("http://store.test", base);
        const download = await fetch(downloadUrl);
        assert.equal(download.status, 200);
        assert.equal(download.headers.get("content-type"), "application/zip");
        const bytes = Buffer.from(await download.arrayBuffer());
        assert.ok(bytes.length > 100, "the package arrives");

        const again = await fetch(downloadUrl);
        assert.equal(again.status, 403, "the download token is single-use");

        const second = await fetch(`${base}/api/license/activate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ serial: record.serial, host: "another.example.com", fingerprint: "fp-2", cms_version: "1.0.0" }),
        });
        const secondJson: any = await second.json();
        assert.equal(second.status, 403);
        assert.equal(secondJson.reason, "install_limit");

        const health = await fetch(`${base}/healthz`);
        const healthJson: any = await health.json();
        assert.equal(healthJson.ok, true);
        assert.equal(healthJson.serials, 1);
    }
    finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("server: an unknown serial is refused before any download", async () => {
    const { root } = tempPaths();
    const { config } = makeConfig(root);
    const server = await serveStore(config, { store: new LicenseStore(config.dataFile), tokens: new DownloadTokens() });
    try {
        const port = (server.address() as any).port;
        const res = await fetch(`http://127.0.0.1:${port}/api/license/activate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ serial: "RAY-ZZZZZ-ZZZZZ-ZZZZZ", host: "cms.example.com", fingerprint: "fp", cms_version: "1.0.0" }),
        });
        assert.equal(res.status, 403);
        const body: any = await res.json();
        assert.equal(body.ok, false);
    }
    finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("config: defaults are safe (loopback host, no public origin by accident)", () => {
    const config = configFromEnv({});
    assert.equal(config.host, "127.0.0.1");
    assert.ok(config.port > 0);
    assert.ok(config.origin.endsWith(`:${config.port}`));
});