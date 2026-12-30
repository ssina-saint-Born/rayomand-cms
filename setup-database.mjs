import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
    MANAGED_ENV_KEYS,
    canonicalizeDatabaseUrl,
    parseDatabaseUrl,
    parseEnv,
    renderEnv,
} from "./scripts/deployment-env.mjs";

function legacyUrl(values) {
    const password = values.get("POSTGRES_PASSWORD");
    if (!password)
        return "";
    const user = values.get("POSTGRES_USER") || "rayomand";
    const database = values.get("POSTGRES_DB") || "rayomand";
    const port = values.get("POSTGRES_PORT") || "5432";
    return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${encodeURIComponent(port)}/${encodeURIComponent(database)}`;
}

function validateDatabaseUrl(value) {
    return parseDatabaseUrl(value);
}

const existing = fs.existsSync(".env") ? fs.readFileSync(".env", "utf8") : "";
const values = parseEnv(existing);
let databaseUrl = process.env.DATABASE_URL || values.get("DATABASE_URL") || legacyUrl(values);
if (!databaseUrl || databaseUrl.includes("replace-with-a-long-random-password")) {
    console.error("DATABASE_URL is required. Set it in .env or the environment first.");
    console.error("  Bare metal: ./scripts/provision-postgres.sh");
    console.error("  Docker:     ./scripts/configure-docker.sh");
    console.error("  External:   DATABASE_URL=postgresql://user:password@host:5432/database npm run db:setup");
    process.exit(1);
}
const setupToken = process.env.SETUP_TOKEN || values.get("SETUP_TOKEN") || randomBytes(32).toString("hex");
const mailSecret = process.env.MAIL_SESSION_SECRET || values.get("MAIL_SESSION_SECRET") || randomBytes(32).toString("hex");
const twoFactorKey = process.env.TWO_FACTOR_KEY || values.get("TWO_FACTOR_KEY") || randomBytes(32).toString("hex");

let parsed;
try {
    parsed = validateDatabaseUrl(databaseUrl);
    databaseUrl = canonicalizeDatabaseUrl(databaseUrl);
}
catch (error) {
    console.error(error.message);
    process.exit(1);
}

let next;
try {
    next = renderEnv(existing, [
        ["DATABASE_URL", databaseUrl],
        ["SETUP_TOKEN", setupToken],
        ["MAIL_SESSION_SECRET", mailSecret],
        ["TWO_FACTOR_KEY", twoFactorKey],
    ], MANAGED_ENV_KEYS);
}
catch (error) {
    console.error(error.message);
    process.exit(1);
}
const temporary = `.env.tmp-${process.pid}`;
try {
    fs.writeFileSync(temporary, next, { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, ".env");
    fs.chmodSync(".env", 0o600);
}
catch (error) {
    try { fs.unlinkSync(temporary); } catch { }
    console.error(`Could not write private .env: ${error.message}`);
    process.exit(1);
}

console.log(existing ? "Updated .env: one DATABASE_URL; legacy POSTGRES_* entries removed." : "Created private .env with one DATABASE_URL.");
console.log(`PostgreSQL target: ${parsed.host}:${parsed.port || 5432}`);
console.log("Use SETUP_TOKEN from .env to create the first owner. Schema migrations run automatically on first request.");

const ready = spawnSync("pg_isready", ["-h", parsed.host, "-p", parsed.port || "5432"], { stdio: "pipe", shell: false, encoding: "utf8" });
if (ready.error) {
    console.log("pg_isready was not found on PATH; start PostgreSQL, then run \"npm run dev\".");
    process.exit(0);
}
if (ready.status !== 0) {
    console.error(`PostgreSQL is not accepting connections at ${parsed.host}:${parsed.port || 5432}.`);
    console.error("Start the server (for example: pg_ctl start, or your system service), then retry.");
    process.exit(ready.status ?? 1);
}

console.log(`PostgreSQL is reachable at ${parsed.host}:${parsed.port || 5432}.`);
