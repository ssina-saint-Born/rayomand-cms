import fs from "node:fs";
import pg from "pg";
import { parseDatabaseUrl, parseEnv } from "./deployment-env.mjs";

function readDatabaseUrl() {
    if (process.env.DATABASE_URL)
        return process.env.DATABASE_URL;
    try {
        return parseEnv(fs.readFileSync(".env", "utf8")).get("DATABASE_URL") || "";
    }
    catch {
        return "";
    }
}

function failure(error, target) {
    // Driver errors can embed connection details. Report only a stable category
    // and the non-secret host:port, never the URL, password, or raw error text.
    const category = error.code === "28P01"
        ? "authentication failed"
        : error.code === "3D000"
            ? "database does not exist"
            : ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EHOSTUNREACH"].includes(error.code)
                ? "server unavailable"
                : "connection or query failed";
    const code = typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : "";
    console.error(`PostgreSQL check failed at ${target}: ${category}${code ? ` (${code})` : ""}.`);
    process.exitCode = 1;
}

const value = readDatabaseUrl();
if (!value) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
}

let parsed;
try {
    parsed = parseDatabaseUrl(value);
}
catch (error) {
    console.error(error.message);
    process.exit(1);
}

const target = parsed.host.includes(":") ? `[${parsed.host}]:${parsed.port}` : `${parsed.host}:${parsed.port}`;
const client = new pg.Client({
    connectionString: parsed.url,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
    application_name: "rayomand-db-preflight",
});

try {
    await client.connect();
    const result = await client.query("SELECT 1");
    if (!result.rows.length || Number(result.rows[0][Object.keys(result.rows[0])[0]]) !== 1)
        throw new Error("SELECT 1 returned an unexpected result");
    console.log(`PostgreSQL authentication and SELECT 1 succeeded at ${target}.`);
}
catch (error) {
    failure(error, target);
}
finally {
    try { await client.end(); } catch { }
}
