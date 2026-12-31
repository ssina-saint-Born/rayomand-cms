import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import {
    bundledConnectionUrl,
    parseBundledDatabaseUrl,
    writeBundledDatabaseFiles,
} from "./postgres-url-init.mjs";
import {
    canonicalizeDatabaseUrl,
    parseEnv,
    renderEnv,
    serializeEnvValue,
} from "./deployment-env.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "rayomand-deploy-"));
}

function envMap(text) {
    return parseEnv(text);
}

test("bundled URL parser decodes credentials and database names", () => {
    assert.deepEqual(
        parseBundledDatabaseUrl("postgresql://ray%20omand:p%40ss%3Aword%23@postgres:5432/rayo%20mand"),
        { user: "ray omand", password: "p@ss:word#", database: "rayo mand", host: "postgres", port: 5432 },
    );
});

test("bundled URL parser rejects wrong schemes and unsafe names", () => {
    assert.throws(() => parseBundledDatabaseUrl("mysql://u:p@postgres:5432/app"), /must use postgresql/);
    assert.throws(() => parseBundledDatabaseUrl("postgresql://u:p@postgres:5432/"), /database name/);
    assert.throws(() => parseBundledDatabaseUrl("postgresql://u:p%0A@postgres:5432/app"), /line breaks/);
    assert.throws(() => parseBundledDatabaseUrl("postgresql://u:p@postgres:0/app"), /invalid port/);
});

test("database URLs reject control characters and canonicalize hostile credentials", () => {
    for (const value of [
        "postgresql://user:secret\r@host/db",
        "postgresql://user:secret\n@host/db",
        "postgresql://user:secret\0@host/db",
        "postgresql://user:p%0D@host/db",
        "postgresql://user:p%00@host/db",
        "postgresql://user:p%ZZ@host/db",
        "postgresql://user@host/db",
        "postgresql://user:secret@host/db#fragment",
    ]) {
        assert.throws(() => canonicalizeDatabaseUrl(value), undefined, JSON.stringify(value));
    }
    assert.equal(
        canonicalizeDatabaseUrl("postgres://ray omand:p@ss:$%23'\"\\@PoStGrEs:05432/rayo%20mand?sslmode=require"),
        "postgresql://ray%20omand:p%40ss%3A%24%23%27%22%5C@postgres:5432/rayo%20mand?sslmode=require",
    );
});

test("dotenv serialization keeps dollars, hashes, quotes, and backslashes literal", () => {
    const secret = "token $HOME # comment ' \" \\ end";
    const text = renderEnv("# keep me\nUNRELATED=value\n", [
        ["DATABASE_URL", "postgresql://user:p%24%23%27%22%5C@host:5432/db"],
        ["SETUP_TOKEN", secret],
        ["MAIL_SESSION_SECRET", "different"],
    ]);
    assert.equal(text.trimEnd().split("\n").length, 6, "hostile values must not create extra entries");
    assert.match(text, /SETUP_TOKEN="token \$\$HOME # comment ' \\" \\\\ end"/);
    assert.deepEqual(Object.fromEntries(parseEnv(text)), {
        UNRELATED: "value",
        DATABASE_URL: "postgresql://user:p%24%23%27%22%5C@host:5432/db",
        SETUP_TOKEN: secret,
        MAIL_SESSION_SECRET: "different",
    });
    assert.equal(serializeEnvValue("$#\"'\\"), "\"$$#\\\"'\\\\\"");
});

// bundled stack must not reject it: it rewrites the connection to its own
// internal `postgres` service and keeps only the credentials and database name.
test("bundled URL parser keeps credentials but always targets the internal service", () => {
    const parsed = parseBundledDatabaseUrl("postgresql://rayomand:secret@u207sgiseqosuuqfc49xwiem:5432/rayomand");
    assert.equal(parsed.host, "u207sgiseqosuuqfc49xwiem");
    assert.equal(
        bundledConnectionUrl(parsed),
        "postgresql://rayomand:secret@postgres:5432/rayomand",
    );
    assert.equal(
        bundledConnectionUrl("postgresql://rayomand:secret@db.example.com/rayomand"),
        "postgresql://rayomand:secret@postgres:5432/rayomand",
    );
});

test("bundled URL parser writes the three official-postgres files", () => {
    const dir = tempDir();
    writeBundledDatabaseFiles("postgresql://rayomand:secret@postgres/rayomand", dir);
    assert.equal(fs.readFileSync(path.join(dir, "user"), "utf8"), "rayomand");
    assert.equal(fs.readFileSync(path.join(dir, "password"), "utf8"), "secret");
    assert.equal(fs.readFileSync(path.join(dir, "database"), "utf8"), "rayomand");
    assert.equal(fs.readFileSync(path.join(dir, "url"), "utf8"), "postgresql://rayomand:secret@postgres:5432/rayomand");
    if (process.platform !== "win32") {
        assert.equal(fs.statSync(path.join(dir, "password")).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.join(dir, "url")).mode & 0o777, 0o600);
        assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    }
});

test("existing bundled PostgreSQL accepts unchanged credentials and ignored host changes", () => {
    const root = tempDir();
    const init = path.join(root, "init");
    const data = path.join(root, "pgdata");
    writeBundledDatabaseFiles("postgresql://rayomand:secret@postgres/rayomand", init);
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, "PG_VERSION"), "16");
    const before = Object.fromEntries(["user", "password", "database", "url"].map((name) => [
        name,
        fs.readFileSync(path.join(init, name), "utf8"),
    ]));
    writeBundledDatabaseFiles("postgresql://rayomand:secret@coolify-generated-host/rayomand", init, { dataDirectory: data });
    const after = Object.fromEntries(["user", "password", "database", "url"].map((name) => [
        name,
        fs.readFileSync(path.join(init, name), "utf8"),
    ]));
    assert.deepEqual(after, before);
});

test("existing bundled PostgreSQL refuses changed credentials, database names, and missing metadata", () => {
    const root = tempDir();
    const init = path.join(root, "init");
    const data = path.join(root, "pgdata");
    writeBundledDatabaseFiles("postgresql://rayomand:secret@postgres/rayomand", init);
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, "PG_VERSION"), "16");
    const before = Object.fromEntries(["user", "password", "database", "url"].map((name) => [
        name,
        fs.readFileSync(path.join(init, name), "utf8"),
    ]));
    for (const url of [
        "postgresql://rayomand:changed@postgres/rayomand",
        "postgresql://other:secret@postgres/rayomand",
        "postgresql://rayomand:secret@postgres/other",
    ]) {
        assert.throws(() => writeBundledDatabaseFiles(url, init, { dataDirectory: data }), /does not match the existing bundled PostgreSQL cluster/);
    }
    const missing = path.join(root, "missing-init");
    fs.mkdirSync(missing);
    assert.throws(
        () => writeBundledDatabaseFiles("postgresql://rayomand:secret@postgres/rayomand", missing, { dataDirectory: data }),
        /bootstrap files were left unchanged/,
    );
    assert.equal(fs.existsSync(path.join(missing, "password")), false);
    const after = Object.fromEntries(["user", "password", "database", "url"].map((name) => [
        name,
        fs.readFileSync(path.join(init, name), "utf8"),
    ]));
    assert.deepEqual(after, before);
});

test("an empty bundled PostgreSQL volume accepts first-run credentials", () => {
    const root = tempDir();
    const init = path.join(root, "init");
    const data = path.join(root, "pgdata");
    fs.mkdirSync(data);
    writeBundledDatabaseFiles("postgresql://rayomand:first-secret@postgres/rayomand", init, { dataDirectory: data });
    assert.equal(fs.readFileSync(path.join(init, "password"), "utf8"), "first-secret");
});

function runConfigure(dir, args = []) {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(import.meta.dirname, "env-file.sh"), path.join(dir, "scripts", "env-file.sh"));
    fs.copyFileSync(path.join(import.meta.dirname, "configure-docker.sh"), path.join(dir, "scripts", "configure-docker.sh"));
    fs.copyFileSync(path.join(import.meta.dirname, "configure-caddy.sh"), path.join(dir, "scripts", "configure-caddy.sh"));
    return spawnSync("bash", ["scripts/configure-docker.sh", ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: "", SETUP_TOKEN: "", MAIL_SESSION_SECRET: "", WEB_PORT: "" },
    });
}

test("Docker configuration creates one URL and independent secrets", () => {
    const dir = tempDir();
    const result = runConfigure(dir, ["--web-port", "8080"]);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.match(values.get("DATABASE_URL"), /^postgresql:\/\/rayomand:[0-9a-f]{64}@postgres:5432\/rayomand$/);
    assert.match(values.get("SETUP_TOKEN"), /^[0-9a-f]{64}$/);
    assert.match(values.get("MAIL_SESSION_SECRET"), /^[0-9a-f]{64}$/);
    assert.match(values.get("TWO_FACTOR_KEY"), /^[0-9a-f]{64}$/);
    assert.notEqual(values.get("SETUP_TOKEN"), values.get("MAIL_SESSION_SECRET"));
    assert.notEqual(values.get("TWO_FACTOR_KEY"), values.get("SETUP_TOKEN"));
    assert.notEqual(values.get("TWO_FACTOR_KEY"), values.get("MAIL_SESSION_SECRET"));
    assert.equal(values.get("WEB_PORT"), "8080");
    assert.equal(values.has("POSTGRES_PASSWORD"), false);
});

test("Docker configuration migrates legacy credentials without keeping split variables", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.writeFileSync(path.join(dir, ".env"), [
        "POSTGRES_DB=old_db",
        "POSTGRES_USER=old_user",
        "POSTGRES_PASSWORD=p@ss word#1",
        "POSTGRES_PORT=5432",
        "SETUP_TOKEN=existing-token",
        "MAIL_IMAP_PORT=143",
    ].join("\n"));
    const result = runConfigure(dir);
    assert.equal(result.status, 0, result.stderr);
    const text = fs.readFileSync(path.join(dir, ".env"), "utf8");
    const values = envMap(text);
    const url = new URL(values.get("DATABASE_URL"));
    assert.equal(url.hostname, "postgres");
    assert.equal(decodeURIComponent(url.username), "old_user");
    assert.equal(decodeURIComponent(url.password), "p@ss word#1");
    assert.equal(url.pathname, "/old_db");
    assert.equal(values.get("SETUP_TOKEN"), "existing-token");
    assert.equal(values.get("MAIL_IMAP_PORT"), "143");
    assert.equal(text.includes("POSTGRES_"), false);
});

test("Docker configuration safely quotes hostile values and remains idempotent", () => {
    const dir = tempDir();
    const secret = "setup $HOME # comment ' \" \\ token";
    fs.writeFileSync(path.join(dir, ".env"), renderEnv("", [
        ["DATABASE_URL", "postgres://old user:p@ss:$%23'\"\\@Postgres:05432/old%20db"],
        ["SETUP_TOKEN", secret],
        ["MAIL_SESSION_SECRET", "mail # $value \" ' \\ secret"],
        ["TWO_FACTOR_KEY", "twofactor # $value \" ' \\ secret"],
        ["WEB_PORT", "8080"],
    ]));
    const first = runConfigure(dir);
    assert.equal(first.status, 0, first.stderr);
    const firstText = fs.readFileSync(path.join(dir, ".env"), "utf8");
    const firstValues = envMap(firstText);
    assert.equal(firstValues.get("DATABASE_URL"), "postgresql://old%20user:p%40ss%3A%24%23%27%22%5C@postgres:5432/old%20db");
    assert.equal(firstValues.get("SETUP_TOKEN"), secret);
    assert.equal(firstValues.get("MAIL_SESSION_SECRET"), "mail # $value \" ' \\ secret");
    assert.equal(firstValues.get("TWO_FACTOR_KEY"), "twofactor # $value \" ' \\ secret");
    assert.equal(firstValues.get("WEB_PORT"), "8080");
    assert.equal(firstText.includes("\nINJECTED="), false);
    if (process.platform !== "win32")
        assert.equal(fs.statSync(path.join(dir, ".env")).mode & 0o777, 0o600);
    const second = runConfigure(dir);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), firstText);
});

test("Docker configuration rejects line-breaking URLs without rewriting .env", () => {
    const dir = tempDir();
    const original = "DATABASE_URL=postgresql://user:secret@host/db\rINJECTED=yes\n";
    fs.writeFileSync(path.join(dir, ".env"), original);
    const result = runConfigure(dir);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CR or LF/);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), original);
});

test("shell deployment entry points reject NUL bytes without rewriting .env", () => {
    const dir = tempDir();
    const original = Buffer.concat([
        Buffer.from("DATABASE_URL=postgresql://user:secret@host/db"),
        Buffer.from([0]),
        Buffer.from("INJECTED=yes\n"),
    ]);
    fs.writeFileSync(path.join(dir, ".env"), original);
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.copyFileSync(path.join(import.meta.dirname, "env-file.sh"), path.join(dir, "scripts", "env-file.sh"));
    fs.copyFileSync(path.join(import.meta.dirname, "configure-docker.sh"), path.join(dir, "scripts", "configure-docker.sh"));
    fs.copyFileSync(path.join(ROOT, "install.sh"), path.join(dir, "install.sh"));
    fs.copyFileSync(path.join(import.meta.dirname, "provision-postgres.sh"), path.join(dir, "scripts", "provision-postgres.sh"));
    for (const script of ["scripts/configure-docker.sh", "install.sh", "scripts/provision-postgres.sh"]) {
        const result = spawnSync("bash", [script], { cwd: dir, encoding: "utf8" });
        assert.notEqual(result.status, 0, script);
        assert.match(result.stderr, /NUL/, script);
        assert.deepEqual(fs.readFileSync(path.join(dir, ".env")), original, script);
    }
});

test("Docker configuration replaces the example placeholder and is idempotent", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".env"), "DATABASE_URL=postgresql://rayomand:replace-with-a-long-random-password@postgres:5432/rayomand\nSETUP_TOKEN=\nMAIL_SESSION_SECRET=\nTWO_FACTOR_KEY=\n");
    const first = runConfigure(dir, ["--web-port", "9090"]);
    assert.equal(first.status, 0, first.stderr);
    const firstValues = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.doesNotMatch(firstValues.get("DATABASE_URL"), /replace-with/);
    assert.match(firstValues.get("TWO_FACTOR_KEY"), /^[0-9a-f]{64}$/);
    const second = runConfigure(dir, ["--web-port", "9090"]);
    assert.equal(second.status, 0, second.stderr);
    const secondValues = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(secondValues.get("DATABASE_URL"), firstValues.get("DATABASE_URL"));
    assert.equal(secondValues.get("SETUP_TOKEN"), firstValues.get("SETUP_TOKEN"));
    assert.equal(secondValues.get("TWO_FACTOR_KEY"), firstValues.get("TWO_FACTOR_KEY"));
});

test("local setup migrates legacy split variables to one URL", () => {
    const dir = tempDir();
    fs.copyFileSync(path.join(import.meta.dirname, "..", "setup-database.mjs"), path.join(dir, "setup-database.mjs"));
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.copyFileSync(path.join(import.meta.dirname, "deployment-env.mjs"), path.join(dir, "scripts", "deployment-env.mjs"));
    fs.writeFileSync(path.join(dir, ".env"), [
        "POSTGRES_DB=rayomand",
        "POSTGRES_USER=rayomand",
        "POSTGRES_PASSWORD=legacy password",
        "POSTGRES_PORT=55432",
        "MAIL_IMAP_PORT=143",
    ].join("\n"));
    const emptyPath = path.join(dir, "empty-bin");
    fs.mkdirSync(emptyPath);
    const result = spawnSync(process.execPath, ["setup-database.mjs"], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: emptyPath, DATABASE_URL: "", SETUP_TOKEN: "", MAIL_SESSION_SECRET: "", TWO_FACTOR_KEY: "" },
    });
    assert.equal(result.status, 0, result.stderr);
    const text = fs.readFileSync(path.join(dir, ".env"), "utf8");
    const values = envMap(text);
    const url = new URL(values.get("DATABASE_URL"));
    assert.equal(url.port, "55432");
    assert.equal(decodeURIComponent(url.password), "legacy password");
    assert.match(values.get("TWO_FACTOR_KEY"), /^[0-9a-f]{64}$/);
    assert.equal(values.get("MAIL_IMAP_PORT"), "143");
    assert.equal(text.includes("POSTGRES_"), false);
});

test("local setup canonicalizes and safely quotes hostile URL and secret values", () => {
    const dir = tempDir();
    fs.copyFileSync(path.join(ROOT, "setup-database.mjs"), path.join(dir, "setup-database.mjs"));
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.copyFileSync(path.join(ROOT, "scripts", "deployment-env.mjs"), path.join(dir, "scripts", "deployment-env.mjs"));
    fs.writeFileSync(path.join(dir, ".env"), "# preserved\nMAIL_IMAP_PORT=143\n");
    const emptyPath = path.join(dir, "empty-bin");
    fs.mkdirSync(emptyPath);
    const env = {
        ...process.env,
        PATH: emptyPath,
        DATABASE_URL: "postgres://old user:p@ss:$%23'\"\\@PoStGrEs:05432/old%20db",
        SETUP_TOKEN: "setup $HOME # ' \" \\ token",
        MAIL_SESSION_SECRET: "mail $value # secret",
        TWO_FACTOR_KEY: "twofactor $value # secret",
    };
    const first = spawnSync(process.execPath, ["setup-database.mjs"], { cwd: dir, encoding: "utf8", env });
    assert.equal(first.status, 0, first.stderr);
    const firstText = fs.readFileSync(path.join(dir, ".env"), "utf8");
    const values = envMap(firstText);
    assert.equal(values.get("DATABASE_URL"), "postgresql://old%20user:p%40ss%3A%24%23%27%22%5C@postgres:5432/old%20db");
    assert.equal(values.get("SETUP_TOKEN"), env.SETUP_TOKEN);
    assert.equal(values.get("MAIL_SESSION_SECRET"), env.MAIL_SESSION_SECRET);
    assert.equal(values.get("TWO_FACTOR_KEY"), env.TWO_FACTOR_KEY);
    assert.equal(values.get("MAIL_IMAP_PORT"), "143");
    assert.equal(firstText.includes("\nINJECTED="), false);
    if (process.platform !== "win32")
        assert.equal(fs.statSync(path.join(dir, ".env")).mode & 0o777, 0o600);
    const second = spawnSync(process.execPath, ["setup-database.mjs"], { cwd: dir, encoding: "utf8", env });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), firstText);
});

test("local setup rejects raw CR/LF in DATABASE_URL before writing", () => {
    const dir = tempDir();
    fs.copyFileSync(path.join(ROOT, "setup-database.mjs"), path.join(dir, "setup-database.mjs"));
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.copyFileSync(path.join(ROOT, "scripts", "deployment-env.mjs"), path.join(dir, "scripts", "deployment-env.mjs"));
    const original = "# unchanged\nMAIL_IMAP_PORT=143\n";
    fs.writeFileSync(path.join(dir, ".env"), original);
    const result = spawnSync(process.execPath, ["setup-database.mjs"], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: "postgresql://user:secret@host/db\rINJECTED=yes" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /NUL, CR, or LF/);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), original);
});

test("database preflight rejects non-PostgreSQL URLs", () => {
    const result = spawnSync(process.execPath, [path.join(import.meta.dirname, "db-preflight.mjs")], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: "https://example.com/db" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout + result.stderr, /must use postgresql/);
});

test("database preflight never logs a URL or password on connection failure", () => {
    const marker = "do-not-log-this-password";
    const url = `postgresql://user:${marker}@127.0.0.1:1/db`;
    const result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "db-preflight.mjs")], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: url },
        timeout: 10000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal((result.stdout + result.stderr).includes(marker), false);
    assert.equal((result.stdout + result.stderr).includes(url), false);
});

function int32(value) {
    const buffer = Buffer.alloc(4);
    buffer.writeInt32BE(value);
    return buffer;
}

function pgPacket(type, payload = Buffer.alloc(0)) {
    return Buffer.concat([Buffer.from(type), int32(payload.length + 4), payload]);
}

async function withPostgresProtocolServer(options, check) {
    const startup = [];
    const passwords = [];
    const queries = [];
    const sockets = new Set();
    const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => { });
        socket.on("close", () => sockets.delete(socket));
        let buffer = Buffer.alloc(0);
        let startupPhase = true;
        let awaitingPassword = false;
        let authenticated = false;
        socket.on("data", (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            while (buffer.length >= 5) {
                if (startupPhase) {
                    if (buffer.length < 4) return;
                    const length = buffer.readInt32BE(0);
                    if (buffer.length < length) return;
                    const message = buffer.subarray(0, length);
                    buffer = buffer.subarray(length);
                    if (length === 8 && message.readInt32BE(4) === 80877103) {
                        socket.write("N");
                        continue;
                    }
                    startup.push(message);
                    startupPhase = false;
                    if (options.authError) {
                        const fields = Buffer.concat([
                            Buffer.from("SFATAL\0", "utf8"),
                            Buffer.from("C28P01\0", "utf8"),
                            Buffer.from(`Mdriver echoed ${options.marker} and ${options.url}\0`, "utf8"),
                            Buffer.from([0]),
                        ]);
                        socket.write(pgPacket("E", fields));
                        socket.end();
                        return;
                    }
                    // Request cleartext password authentication so the test
                    // observes the driver's credential exchange, not just TCP.
                    awaitingPassword = true;
                    socket.write(pgPacket("R", int32(3)));
                    continue;
                }
                const type = String.fromCharCode(buffer[0]);
                const length = buffer.readInt32BE(1);
                if (buffer.length < length + 1) return;
                const payload = buffer.subarray(5, length + 1);
                buffer = buffer.subarray(length + 1);
                if (awaitingPassword) {
                    if (type !== "p") continue;
                    passwords.push(payload.subarray(0, payload.indexOf(0)).toString("utf8"));
                    awaitingPassword = false;
                    authenticated = true;
                    socket.write(Buffer.concat([
                        pgPacket("R", int32(0)),
                        pgPacket("S", Buffer.from("server_version\0" + "16.0\0", "utf8")),
                        pgPacket("K", Buffer.concat([int32(1234), int32(5678)])),
                        pgPacket("Z", Buffer.from("I")),
                    ]));
                    continue;
                }
                if (!authenticated || type !== "Q") continue;
                queries.push(payload.subarray(0, payload.indexOf(0)).toString("utf8"));
                const rowDescription = Buffer.concat([
                    Buffer.from([0, 1]),
                    Buffer.from("?column?\0", "utf8"),
                    int32(0), Buffer.from([0, 0]), int32(23), Buffer.from([0, 4]), int32(-1), Buffer.from([0, 0]),
                ]);
                socket.write(Buffer.concat([
                    pgPacket("T", rowDescription),
                    pgPacket("D", Buffer.concat([Buffer.from([0, 1]), int32(1), Buffer.from("1")])),
                    pgPacket("C", Buffer.from("SELECT 1\0", "utf8")),
                    pgPacket("Z", Buffer.from("I")),
                ]));
            }
        });
    });
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
        server.listen(0, "127.0.0.1");
    });
    try {
        await check(server.address().port, { startup, passwords, queries });
    }
    finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
    }
}

function runPreflight(url) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(ROOT, "scripts", "db-preflight.mjs")], {
            env: { ...process.env, DATABASE_URL: url },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk; });
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.once("error", reject);
        child.once("close", (status) => resolve({ status, stdout, stderr }));
    });
}

test("database preflight authenticates and runs SELECT 1", async () => {
    const marker = "startup-password-marker";
    await withPostgresProtocolServer({ marker }, async (port, captured) => {
        const url = `postgresql://user:${marker}@127.0.0.1:${port}/db`;
        const result = await runPreflight(url);
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(captured.queries, ["SELECT 1"]);
        assert.equal(captured.startup.length, 1);
        assert.deepEqual(captured.passwords, [marker], "password must be sent during PostgreSQL authentication");
        assert.match(result.stdout, /authentication and SELECT 1 succeeded/);
        assert.equal((result.stdout + result.stderr).includes(marker), false);
        assert.equal((result.stdout + result.stderr).includes(url), false);
    });
});

test("database preflight sanitizes authentication errors", async () => {
    const marker = "sensitive-auth-error-marker";
    const url = `postgresql://user:${marker}@127.0.0.1/db`;
    await withPostgresProtocolServer({ authError: true, marker, url }, async (port) => {
        const result = await runPreflight(`postgresql://user:${marker}@127.0.0.1:${port}/db`);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /authentication failed \(28P01\)/);
        assert.equal((result.stdout + result.stderr).includes(marker), false);
        assert.equal((result.stdout + result.stderr).includes("postgresql://"), false);
    });
});

// Coolify runs Compose from an artifacts directory, not the repository. A
// relative bind mount like ./scripts/x.mjs therefore resolves to a missing
// path, Docker creates an empty directory, and the one-shot init container
// exits 1 before the database ever starts. Keep the bootstrap script baked
// into an image instead.
for (const file of ["compose.yaml", "compose.coolify.yaml", "compose.external-db.yaml"]) {
    test(`${file} forwards documented mail, encryption, and proxy settings`, () => {
        const text = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
        assert.match(text, /MAIL_SECRET_KEY:\s*\$\{MAIL_SECRET_KEY:-\}/, `${file} must forward the optional mail encryption key`);
        const twoFactorContext = file === "compose.coolify.yaml" ? "Coolify" : "\\.env";
        assert.match(text, new RegExp(`TWO_FACTOR_KEY:\\s*\\$\\{TWO_FACTOR_KEY:\\?set TWO_FACTOR_KEY in ${twoFactorContext}\\}`), `${file} must require the 2FA encryption key`);
        assert.match(text, /SESSION_SECRET:\s*\$\{SESSION_SECRET:-\}/, `${file} must forward the optional CSRF override`);
        assert.match(text, /RAYOMAND_INTERNAL_ORIGIN:\s*\$\{RAYOMAND_INTERNAL_ORIGIN:-\}/, `${file} must forward the internal origin`);
        assert.match(text, /RAYOMAND_TRUSTED_PROXIES:\s*\$\{RAYOMAND_TRUSTED_PROXIES:-[^}]*\}/, `${file} must forward trusted proxies`);
        for (const name of ["SMTP", "SUBMISSION", "SMTPS", "IMAP", "IMAPS", "POP3", "POP3S"]) {
            assert.match(text, new RegExp(`MAIL_${name}_PORT:\\s*\\$\\{MAIL_${name}_PORT:-\\d+\\}`), `${file} must honor MAIL_${name}_PORT`);
        }
    });
}

for (const file of ["compose.yaml", "compose.external-db.yaml"]) {
    test(`${file} allows occupied host mail ports to be moved independently`, () => {
        const text = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
        for (const name of ["SMTP", "SUBMISSION", "SMTPS", "IMAP", "IMAPS", "POP3", "POP3S"]) {
            assert.match(
                text,
                new RegExp(`"\\$\\{MAIL_${name}_HOST_PORT:-\\d+\\}:\\$\\{MAIL_${name}_PORT:-\\d+\\}"`),
                `${file} must map configurable MAIL_${name}_HOST_PORT to the configurable container port`,
            );
        }
        assert.doesNotMatch(text, /^\s*-\s*"(?:25|587|465|143|993|110|995):(?:25|587|465|143|993|110|995)"\s*$/m, `${file} must not hardcode colliding host mail ports`);
    });
}

for (const file of ["compose.yaml", "compose.coolify.yaml"]) {
    test(`${file} bakes the bootstrap script instead of bind-mounting it`, () => {
        const text = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
        // Only inspect volume entries; comments legitimately mention ./scripts.
        const binds = text.split(/\r?\n/).filter((line) => /^\s*-\s*\.\//.test(line));
        assert.deepEqual(binds, [], `${file} must not use host-relative bind mounts: ${binds.join(", ")}`);
        assert.match(text, /dockerfile:\s*Dockerfile\.init/, `${file} must build postgres-init from Dockerfile.init`);
        assert.match(text, /DB_INIT_DIR:\s*\/db-init/, `${file} must pass DB_INIT_DIR`);
        assert.match(text, /DATABASE_URL_FILE:\s*\/db-init\/url/, `${file} must let the app read the rewritten URL`);
        assert.match(text, /postgres-init:\/db-init:ro/, `${file} must mount the init volume into the app`);
        assert.match(text, /group_add:\s*\n\s*-\s*["']?70["']?/, `${file} must let the unprivileged app read the group-private bootstrap URL`);
        assert.match(text, /pgdata:\/var\/lib\/postgresql\/data:ro/, `${file} must let bootstrap inspect but never mutate an existing cluster`);
        assert.match(text, /PGDATA:\s*\/var\/lib\/postgresql\/data\/pgdata/, `${file} must use a stable cluster path`);
    });
}

for (const file of ["compose.yaml", "compose.coolify.yaml", "compose.external-db.yaml"]) {
    test(`${file} uses no host-relative bind mounts`, () => {
        const text = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
        const binds = text.split(/\r?\n/).filter((line) => /^\s*-\s*\.\//.test(line));
        assert.deepEqual(binds, [], `${file} must not use host-relative bind mounts: ${binds.join(", ")}`);
    });
}

for (const file of ["compose.yaml", "compose.external-db.yaml"]) {
    test(`${file} runs Caddy from a named volume`, () => {
        const text = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
        assert.match(text, /\n {2}caddy:\n/, `${file} must declare the caddy service`);
        assert.match(text, /caddy_etc:\/etc\/caddy/, `${file} must render the Caddyfile into the caddy_etc volume`);
        assert.match(text, /exec caddy run --config \/etc\/caddy\/Caddyfile/, `${file} must run Caddy with the rendered config`);
        assert.match(text, /reverse_proxy app:3131/, `${file} must proxy to the app`);
    });
}

test("install.sh can provide Caddy without any package mirror", () => {
    const text = fs.readFileSync(path.join(ROOT, "install.sh"), "utf8");
    assert.match(text, /caddy_static_install\(\)/, "a static Caddy installer must exist");
    assert.match(text, /github\.com\/caddyserver\/caddy\/releases\/download/, "it downloads the official release binary");
    assert.match(text, /WantedBy=multi-user\.target/, "the static binary gets a systemd unit");
});

test("install.sh never strands the app on an internal port without a proxy", () => {
    const text = fs.readFileSync(path.join(ROOT, "install.sh"), "utf8");
    const guard = text.indexOf("Caddy cannot be installed on this server");
    assert.ok(guard >= 0, "an unavailable Caddy must be reported, not ignored");
    const degrade = text.indexOf("RAYOMAND_NO_CADDY=1", guard);
    const port = text.indexOf("WEB_PORT=80", guard);
    assert.ok(degrade > guard && port > degrade, "the fallback must set direct mode and the public port");
});

test("Docker configuration with --domain writes an https PUBLIC_ORIGIN and Caddyfile", () => {
    const dir = tempDir();
    const result = runConfigure(dir, ["--domain", "cms.example.com"]);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(values.get("PUBLIC_ORIGIN"), "https://cms.example.com");
    assert.equal(values.get("RAYOMAND_DOMAIN"), "cms.example.com");
    assert.equal(values.get("WEB_PORT"), "3131");
    const caddyfile = fs.readFileSync(path.join(dir, "Caddyfile"), "utf8");
    assert.match(caddyfile, /cms\.example\.com \{/);
    assert.match(caddyfile, /reverse_proxy app:3131/);
});

test("Docker configuration without a domain keeps plain HTTP on :80", () => {
    const dir = tempDir();
    const result = runConfigure(dir);
    assert.equal(result.status, 0, result.stderr);
    const caddyfile = fs.readFileSync(path.join(dir, "Caddyfile"), "utf8");
    assert.match(caddyfile, /^:80 \{/m);
});

test("Docker configuration --domain updates an existing IP PUBLIC_ORIGIN", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".env"), [
        "DATABASE_URL=postgresql://rayomand:synthetic-password@postgres:5432/rayomand",
        "PUBLIC_ORIGIN=http://203.0.113.10",
    ].join("\n") + "\n");
    const result = runConfigure(dir, ["--domain", "cms.example.com"]);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(values.get("PUBLIC_ORIGIN"), "https://cms.example.com");
    assert.equal(values.get("RAYOMAND_DOMAIN"), "cms.example.com");
    const caddyfile = fs.readFileSync(path.join(dir, "Caddyfile"), "utf8");
    assert.match(caddyfile, /cms\.example\.com \{/);
});

test("Docker configuration --domain changes an existing domain and keeps unrelated secrets", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".env"), [
        "DATABASE_URL=postgresql://rayomand:synthetic-password@postgres:5432/rayomand",
        "PUBLIC_ORIGIN=https://old.example.com",
        "RAYOMAND_DOMAIN=old.example.com",
        "SETUP_TOKEN=keep-setup-token",
        "MAIL_SESSION_SECRET=keep-mail-secret",
        "TWO_FACTOR_KEY=keep-two-factor-key",
    ].join("\n") + "\n");
    const result = runConfigure(dir, ["--domain", "new.example.com"]);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(values.get("DATABASE_URL"), "postgresql://rayomand:synthetic-password@postgres:5432/rayomand");
    assert.equal(values.get("PUBLIC_ORIGIN"), "https://new.example.com");
    assert.equal(values.get("RAYOMAND_DOMAIN"), "new.example.com");
    assert.equal(values.get("SETUP_TOKEN"), "keep-setup-token");
    assert.equal(values.get("MAIL_SESSION_SECRET"), "keep-mail-secret");
    assert.equal(values.get("TWO_FACTOR_KEY"), "keep-two-factor-key");
    const caddyfile = fs.readFileSync(path.join(dir, "Caddyfile"), "utf8");
    assert.match(caddyfile, /new\.example\.com \{/);
});

test("Docker configuration without --domain preserves a custom https PUBLIC_ORIGIN", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".env"), [
        "DATABASE_URL=postgresql://rayomand:synthetic-password@postgres:5432/rayomand",
        "PUBLIC_ORIGIN=https://custom.example.com:8443",
    ].join("\n") + "\n");
    const result = runConfigure(dir);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(values.get("PUBLIC_ORIGIN"), "https://custom.example.com:8443");
});

test("Docker configuration without --domain preserves an IP PUBLIC_ORIGIN with port", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".env"), [
        "DATABASE_URL=postgresql://rayomand:synthetic-password@postgres:5432/rayomand",
        "PUBLIC_ORIGIN=http://203.0.113.10:3131",
    ].join("\n") + "\n");
    const result = runConfigure(dir);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(values.get("PUBLIC_ORIGIN"), "http://203.0.113.10:3131");
    const caddyfile = fs.readFileSync(path.join(dir, "Caddyfile"), "utf8");
    assert.match(caddyfile, /^:80 \{/m);
});

test("Docker configuration with an IP-only --domain preserves PUBLIC_ORIGIN verbatim", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".env"), [
        "DATABASE_URL=postgresql://rayomand:synthetic-password@postgres:5432/rayomand",
        "PUBLIC_ORIGIN=https://cms.example.com",
    ].join("\n") + "\n");
    const result = runConfigure(dir, ["--domain", "203.0.113.10"]);
    assert.equal(result.status, 0, result.stderr);
    const values = envMap(fs.readFileSync(path.join(dir, ".env"), "utf8"));
    assert.equal(values.get("PUBLIC_ORIGIN"), "https://cms.example.com");
});

test("Dockerfile.init copies both bootstrap modules and runs it", () => {
    const text = fs.readFileSync(path.join(import.meta.dirname, "..", "Dockerfile.init"), "utf8");
    assert.match(text, /COPY scripts\/postgres-url-init\.mjs scripts\/deployment-env\.mjs/);
    assert.match(text, /ENTRYPOINT \["node", "\/app\/postgres-url-init\.mjs"\]/);
});

const dockerComposeAvailable = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;

test("official Compose variants validate with hostile but non-secret values", { skip: dockerComposeAvailable ? false : "Docker Compose CLI unavailable" }, () => {
    const dir = tempDir();
    const values = {
        DATABASE_URL: "postgresql://user:p%24%23%27%22%5C@db.example.com:5432/app",
        SETUP_TOKEN: "synthetic $HOME ${TOKEN} # setup ' \" \\ token",
        MAIL_SESSION_SECRET: "synthetic $$value # mail ' \" \\ secret",
        MAIL_SECRET_KEY: "synthetic $$key # encryption ' \" \\ key",
        TWO_FACTOR_KEY: "synthetic $$twofactor # sealing ' \" \\ key",
        SESSION_SECRET: "synthetic $$session # csrf ' \" \\ key",
        RAYOMAND_INTERNAL_ORIGIN: "http://127.0.0.1:3131",
        RAYOMAND_TRUSTED_PROXIES: "10.0.0.0/8,127.0.0.1/32",
        MAIL_SMTP_PORT: "25",
        MAIL_SMTP_HOST_PORT: "2525",
        WEB_PORT: "3131",
        PUBLIC_ORIGIN: "",
    };
    fs.writeFileSync(path.join(dir, ".env"), renderEnv("", Object.entries(values)));
    const env = { ...process.env, COMPOSE_FILE: "", COMPOSE_PROJECT_NAME: "rayomand-deploy-config-test" };
    for (const key of Object.keys(values)) delete env[key];
    for (const file of ["compose.yaml", "compose.coolify.yaml", "compose.external-db.yaml"]) {
        const result = spawnSync("docker", [
            "compose", "--env-file", ".env", "-f", path.join(ROOT, file), "config", "--format", "json",
        ], {
            cwd: dir,
            encoding: "utf8",
            timeout: 30000,
            env,
        });
        assert.equal(result.status, 0, `${file}: ${result.stderr}`);
        const config = JSON.parse(result.stdout);
        assert.equal(config.services.app.environment.DATABASE_URL, values.DATABASE_URL, file);
        // Compose renders literal dollars doubled in its resolved configuration;
        // they must not expand against the host shell environment.
        assert.equal(config.services.app.environment.SETUP_TOKEN, values.SETUP_TOKEN.replaceAll("$", () => "$$"), file);
        assert.equal(config.services.app.environment.MAIL_SESSION_SECRET, values.MAIL_SESSION_SECRET.replaceAll("$", () => "$$"), file);
        assert.equal(config.services.app.environment.MAIL_SECRET_KEY, values.MAIL_SECRET_KEY.replaceAll("$", () => "$$"), file);
        assert.equal(config.services.app.environment.TWO_FACTOR_KEY, values.TWO_FACTOR_KEY.replaceAll("$", () => "$$"), file);
        assert.equal(config.services.app.environment.SESSION_SECRET, values.SESSION_SECRET.replaceAll("$", () => "$$"), file);
        assert.equal(config.services.app.environment.RAYOMAND_INTERNAL_ORIGIN, values.RAYOMAND_INTERNAL_ORIGIN, file);
        assert.equal(config.services.app.environment.RAYOMAND_TRUSTED_PROXIES, values.RAYOMAND_TRUSTED_PROXIES, file);
        assert.equal(config.services.app.environment.MAIL_SMTP_PORT, "25", file);
        if (file !== "compose.coolify.yaml")
            assert.ok(config.services.app.ports.some((port) => port.published === "2525" && port.target === 25), `${file} must publish the configured SMTP host port`);
        assert.equal(Object.hasOwn(config.services.app.environment, "INJECTED"), false, file);
    }
});

test("PostgreSQL provisioning probes before installing or writing configuration", () => {
    const text = fs.readFileSync(path.join(ROOT, "scripts", "provision-postgres.sh"), "utf8");
    const configuredProbe = text.indexOf('database_url_probe "$configured_url"');
    const localReady = text.indexOf("pg_isready -q");
    const localCredentials = text.indexOf('postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SELECT 1"');
    const install = text.indexOf("apt-get update");
    const candidateProbe = text.indexOf('database_url_probe "$candidate_url"');
    const envWrite = text.indexOf("env_write .env");
    assert.ok(configuredProbe >= 0, "an existing URL must authenticate before the early return");
    assert.ok(localReady >= 0 && localCredentials > localReady && install > localCredentials, "local health and credentials must be probed before package installation");
    assert.ok(candidateProbe > install && envWrite > candidateProbe, "new credentials must authenticate before .env is written");
    assert.match(text, /leaving the database and \.env unchanged/);
    assert.doesNotMatch(text, /echo .*DATABASE_URL=postgresql:/);
});

// Coolify attaches a domain to the first service when none is selected. If that
// is the one-shot postgres-init, Traefik routes to a container that has already
// exited: the browser sees a default self-signed certificate and "no available
// server". `app` must stay first, and it must accept traffic on port 80 as well
// because domains without an explicit port are proxied to 80.
for (const file of ["compose.yaml", "compose.coolify.yaml"]) {
    test(`${file} lists app first and accepts port 80`, () => {
        const text = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
        const services = text.split(/^services:\s*$/m)[1]?.split(/^volumes:/m)[0] ?? "";
        const firstService = /^ {2}([a-z0-9-]+):\s*$/m.exec(services)?.[1];
        assert.equal(firstService, "app", `${file} must declare app before postgres-init`);
        assert.match(text, /WEB_ALIAS_PORT:\s*80/, `${file} must enable the port 80 alias`);
    });
}

test("serve.ts starts the port alias listener", () => {
    const text = fs.readFileSync(path.join(import.meta.dirname, "..", "scripts", "serve.ts"), "utf8");
    assert.match(text, /WEB_ALIAS_PORT/);
    assert.match(text, /startAliasListener\(\);/);
});

// Behind a TLS-terminating proxy Next.js sees http:// on req.url while the
// browser sends Origin: https://…, so the setup endpoint must compare
// hostnames, not full origins, or every first-owner creation returns 403
// "Invalid origin".
//
// The comparison is enforced only when the request actually carries a public
// hostname (X-Forwarded-Host or Coolify's injected COOLIFY_FQDN/SERVICE_URL_*).
// If the proxy strips them all, an internal container address cannot
// distinguish a browser from a forged post, so rejecting there only locks the
// operator out; SETUP_TOKEN remains the gate in that case.
test("setup origin guard compares hostnames and keeps a hard rejection", () => {
    const text = fs.readFileSync(path.join(import.meta.dirname, "..", "app", "api", "auth", "setup", "route.ts"), "utf8");
    assert.doesNotMatch(text, /new URL\(req\.url\)\.origin\s*\)/, "must not compare full origins");
    assert.match(text, /if \(!origin\)\s*\n\s*return true;/, "non-browser clients without Origin must pass");
    assert.match(text, /if \(!sameOrigin\(req\)\) return fail\("Invalid origin", 403\);/, "a mismatch must still be rejected");
    assert.match(text, /if \(known\.includes\(originHost\)\)/, "a matching public host must pass");
    assert.match(text, /publicHosts\(req\)/, "must derive the public host set from the proxy");
    assert.match(text, /COOLIFY_FQDN/, "must accept Coolify's injected public hostname");
    assert.match(text, /SERVICE_URL_\\w\+/, "must accept the per-service public URL");
    assert.match(text, /isPublicHost/, "an internal container address must not count as a public host");
    assert.match(text, /if \(!known\.length\)/, "with no public host the token decides");
    assert.match(text, /guard: GUARD_VERSION/, "GET must report the guard version");
});

test("serve.ts logs the build id for stale-container detection", () => {
    const text = fs.readFileSync(path.join(import.meta.dirname, "..", "scripts", "serve.ts"), "utf8");
    assert.match(text, /BUILD_ID/, "must read the build id");
    assert.match(text, /\[serve\] build/, "must print it in the container log");
});


test("install.sh registers the caddy systemd unit even when the binary is already on disk", () => {
    // Regression: an early probe installed the caddy binary, so the static
    // fallback branch was skipped and the unit was never created — Caddy was
    // configured but never started, leaving the site unreachable. The unit
    // creation must therefore hang off "caddy exists", not the install branch.
    const text = fs.readFileSync(path.join(ROOT, "install.sh"), "utf8");
    const proxyBlock = text.slice(text.indexOf("if [ \"$PROXY_MODE\" = 1 ]"));
    const unitWrite = proxyBlock.indexOf("/etc/systemd/system/caddy.service");
    const existsCheck = proxyBlock.indexOf("if command -v caddy >/dev/null 2>&1; then", proxyBlock.indexOf("Last resort: the official static binary"));
    assert.ok(existsCheck >= 0, "the caddy-exists branch must follow the install attempts");
    assert.ok(unitWrite > existsCheck, "the unit file must be written inside the caddy-exists branch, not only the install branch");
    assert.match(text, /systemctl daemon-reload/, "the new unit must be reloaded");
    assert.match(text, /WantedBy=multi-user\.target/, "the unit must be enabled at boot");
    // The unit must run the static binary with the generated Caddyfile.
    assert.match(text, /ExecStart=\/usr\/local\/bin\/caddy run --config \/etc\/caddy\/Caddyfile/, "the unit must start caddy with the rendered config");
});

const BLUE_GREEN_SCRIPT = path.join(import.meta.dirname, "blue-green-update.sh");

function ensureTwoFactorKeyFunction() {
    const text = fs.readFileSync(BLUE_GREEN_SCRIPT, "utf8");
    const start = text.indexOf("ensure_two_factor_key() {");
    assert.ok(start >= 0, "blue-green-update.sh must define ensure_two_factor_key");
    const end = text.indexOf("\n}\n", start);
    assert.ok(end > start, "ensure_two_factor_key must end with a column-0 closing brace");
    return text.slice(start, end + 3);
}

function runEnsureTwoFactorKey(dir) {
    fs.writeFileSync(path.join(dir, "ensure-two-factor.sh"), ensureTwoFactorKeyFunction());
    fs.mkdirSync(path.join(dir, "staging", "scripts"), { recursive: true });
    fs.copyFileSync(
        path.join(import.meta.dirname, "deployment-env.mjs"),
        path.join(dir, "staging", "scripts", "deployment-env.mjs"),
    );
    // The runner must be a script file, never `bash -c`: on Windows the WSL
    // interop layer pre-expands $references inside -c command strings before
    // bash ever parses them. Plain `node` may also be missing there (only
    // node.exe exists), so a tiny shim maps it when needed.
    const runner = [
        "set -euo pipefail",
        "if ! command -v node >/dev/null 2>&1; then",
        "    mkdir -p bin",
        "    cat > bin/node <<'SHIM'",
        "#!/bin/sh",
        'exec node.exe "$@"',
        "SHIM",
        "    chmod +x bin/node 2>/dev/null || true",
        '    PATH="$PWD/bin:$PATH"',
        "    export PATH",
        "fi",
        // WSL only forwards variables listed in WSLENV to Windows executables,
        // and the function hands its inputs to node exactly that way. Harmless
        // (and ignored) on native Linux.
        'WSLENV="ENV_TARGET_PATH:DEPLOY_ENV_MODULE"',
        "export WSLENV",
        'PHASE="env"',
        'die() { echo "[update] FAIL ($PHASE): $1" >&2; exit 1; }',
        "STAGING_DIR=staging",
        "SHARED_DIR=shared",
        "APP_DIR=app",
        "source ./ensure-two-factor.sh",
        "ensure_two_factor_key",
        "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "runner.sh"), runner);
    return spawnSync("bash", ["runner.sh"], { cwd: dir, encoding: "utf8" });
}

test("ensure_two_factor_key generates a key and preserves comments and hostile unrelated values", () => {
    const dir = tempDir();
    const shared = path.join(dir, "shared");
    fs.mkdirSync(shared);
    const envFile = path.join(shared, ".env");
    const dbUrl = "postgresql://rayomand:p%24%23%27%22%5C@postgres:5432/rayomand";
    const mailSecret = "mail $$value # secret ' \" \\ end";
    const original = `# keep this comment\nDATABASE_URL=${dbUrl}\nMAIL_SESSION_SECRET=${serializeEnvValue(mailSecret)}\n# another comment\nWEB_PORT=3131\n`;
    fs.writeFileSync(envFile, original);
    const result = runEnsureTwoFactorKey(dir);
    assert.equal(result.status, 0, result.stderr);
    const text = fs.readFileSync(envFile, "utf8");
    const values = envMap(text);
    const key = values.get("TWO_FACTOR_KEY");
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(values.get("DATABASE_URL"), dbUrl);
    assert.equal(values.get("MAIL_SESSION_SECRET"), mailSecret);
    assert.equal(values.get("WEB_PORT"), "3131");
    assert.ok(text.includes("# keep this comment"));
    assert.ok(text.includes("# another comment"));
    assert.match(result.stdout, /Generated missing TWO_FACTOR_KEY in shared \.env\./);
    assert.equal((result.stdout + result.stderr).includes(key), false, "the generated key must never be printed");
    assert.deepEqual(fs.readdirSync(shared), [".env"], "the temp file must be renamed away");
});

test("ensure_two_factor_key replaces an empty placeholder and is idempotent", () => {
    const dir = tempDir();
    const shared = path.join(dir, "shared");
    fs.mkdirSync(shared);
    const envFile = path.join(shared, ".env");
    fs.writeFileSync(envFile, 'TWO_FACTOR_KEY=""\nMAIL_SESSION_SECRET=keep-me\n');
    const first = runEnsureTwoFactorKey(dir);
    assert.equal(first.status, 0, first.stderr);
    const firstText = fs.readFileSync(envFile, "utf8");
    const firstKey = envMap(firstText).get("TWO_FACTOR_KEY");
    assert.match(firstKey, /^[0-9a-f]{64}$/);
    assert.equal(envMap(firstText).get("MAIL_SESSION_SECRET"), "keep-me");
    assert.match(first.stdout, /Generated missing TWO_FACTOR_KEY/);
    assert.equal((first.stdout + first.stderr).includes(firstKey), false);
    const second = runEnsureTwoFactorKey(dir);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fs.readFileSync(envFile, "utf8"), firstText);
    assert.match(second.stdout, /TWO_FACTOR_KEY is already configured/);
});

test("ensure_two_factor_key leaves an existing valid key byte-for-byte unchanged", () => {
    const dir = tempDir();
    const shared = path.join(dir, "shared");
    fs.mkdirSync(shared);
    const envFile = path.join(shared, ".env");
    const validKey = "ab".repeat(32);
    const original = `# keep\nTWO_FACTOR_KEY=${validKey}\nOTHER=value\n`;
    fs.writeFileSync(envFile, original);
    const result = runEnsureTwoFactorKey(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(envFile, "utf8"), original);
    assert.match(result.stdout, /TWO_FACTOR_KEY is already configured/);
    assert.equal((result.stdout + result.stderr).includes(validKey), false);
});

test("ensure_two_factor_key rejects a too-short existing key without changing .env", () => {
    const dir = tempDir();
    const shared = path.join(dir, "shared");
    fs.mkdirSync(shared);
    const envFile = path.join(shared, ".env");
    const shortValue = "short-two-factor-secret";
    const original = `# keep\nTWO_FACTOR_KEY=${shortValue}\nOTHER=value\n`;
    fs.writeFileSync(envFile, original);
    const result = runEnsureTwoFactorKey(dir);
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(envFile, "utf8"), original);
    assert.match(result.stderr, /shorter than 32 bytes/);
    assert.match(result.stderr, /refusing to overwrite/);
    assert.equal((result.stdout + result.stderr).includes(shortValue), false, "the rejected value must never be printed");
    assert.deepEqual(fs.readdirSync(shared), [".env"], "no temp file may be left behind");
});

test("ensure_two_factor_key follows a symlinked shared .env and keeps the symlink", () => {
    const dir = tempDir();
    const realEnv = path.join(dir, "real.env");
    fs.writeFileSync(realEnv, "# real target\nMAIL_SESSION_SECRET=keep\n");
    const shared = path.join(dir, "shared");
    fs.mkdirSync(shared);
    const link = path.join(shared, ".env");
    fs.symlinkSync(realEnv, link, "file");
    const result = runEnsureTwoFactorKey(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true, "the shared .env symlink must be preserved");
    const values = envMap(fs.readFileSync(realEnv, "utf8"));
    assert.match(values.get("TWO_FACTOR_KEY"), /^[0-9a-f]{64}$/);
    assert.equal(values.get("MAIL_SESSION_SECRET"), "keep");
    assert.equal(fs.readFileSync(link, "utf8"), fs.readFileSync(realEnv, "utf8"));
});

test("blue-green-update.sh provisions TWO_FACTOR_KEY only in the update branch after build and before standby", () => {
    const text = fs.readFileSync(BLUE_GREEN_SCRIPT, "utf8");
    const calls = [...text.matchAll(/^\s*ensure_two_factor_key\s*$/gm)];
    assert.equal(calls.length, 1, "ensure_two_factor_key must have exactly one call site");
    const call = calls[0].index;
    const stage = text.indexOf('PHASE="stage"');
    const rollbackBranch = text.indexOf('if [ "$ACTION" = "rollback" ]; then', stage);
    const updateBranch = text.indexOf('if [ "$ACTION" = "update" ]; then', stage);
    const build = text.indexOf("npm_unpriv run build", stage);
    const standby = text.indexOf('PHASE="standby"', build);
    assert.ok(stage >= 0 && rollbackBranch > stage && updateBranch > rollbackBranch);
    assert.ok(build > updateBranch && standby > build);
    assert.ok(call > build, "call must come after the production build");
    assert.ok(call < standby, "call must come before standby startup");
    assert.equal(text.slice(stage, updateBranch).includes("ensure_two_factor_key"), false, "rollback staging must not provision the key");
    assert.match(text.slice(build, standby), /^\s*ensure_two_factor_key\s*$/m);
});
