import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseDatabaseUrl } from "./deployment-env.mjs";

// The bundled stacks (compose.yaml, compose.coolify.yaml) always ship their own
// PostgreSQL service named `postgres`. Only the credentials and database name in
// DATABASE_URL matter here; the host/port are ignored and rewritten to the
// internal service. That keeps deployment working even when an operator pastes
// a Coolify-generated hostname or an external server address. For a truly
// external database, use compose.external-db.yaml instead.
const INTERNAL_HOST = "postgres";
const INTERNAL_PORT = 5432;

export function parseBundledDatabaseUrl(value) {
    const parsed = parseDatabaseUrl(value);
    return {
        user: parsed.user,
        password: parsed.password,
        database: parsed.database,
        host: parsed.host.toLowerCase(),
        port: parsed.port,
    };
}

// Connection string the app container should use: same credentials, internal host.
export function bundledConnectionUrl(value) {
    const { user, password, database } = typeof value === "string" ? parseBundledDatabaseUrl(value) : value;
    const auth = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`
        .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return `postgresql://${auth}@${INTERNAL_HOST}:${INTERNAL_PORT}/${encodeURIComponent(database)
        .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

function assertExistingClusterMatches(parsed, directory, dataDirectory) {
    if (!fs.existsSync(path.join(dataDirectory, "PG_VERSION"))) return;
    const readBootstrap = (name) => {
        try {
            return fs.readFileSync(path.join(directory, name), "utf8").replace(/\r?\n$/, "");
        }
        catch {
            return null;
        }
    };
    const matches = ["user", "password", "database"].every((name) => {
        const value = name === "database" ? parsed.database : parsed[name];
        return readBootstrap(name) === value;
    });
    if (matches) return;
    throw new Error(
        "DATABASE_URL does not match the existing bundled PostgreSQL cluster; bootstrap files were left unchanged. " +
        "Keep the current DATABASE_URL, or stop the stack and back up the pgdata volume before deliberately recreating it (recreation erases the database). " +
        "Use compose.external-db.yaml when connecting to an existing external database.",
    );
}

export function writeBundledDatabaseFiles(value, directory, { containerGroup = null, dataDirectory = null } = {}) {
    const parsed = parseBundledDatabaseUrl(value);
    if (dataDirectory !== null) assertExistingClusterMatches(parsed, directory, dataDirectory);
    if (containerGroup !== null && (!Number.isInteger(containerGroup) || containerGroup < 0 || containerGroup > 65535))
        throw new Error("Invalid PostgreSQL bootstrap group.");
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    // Start private. The official PostgreSQL image reads these files as uid/gid
    // 70 (alpine); only the one-shot bootstrap CLI releases them to that shared
    // container group. Direct callers keep the safer 0600 default.
    const files = {
        user: parsed.user,
        password: parsed.password,
        database: parsed.database,
        // Read by the app through DATABASE_URL_FILE so the web process and the
        // database agree even when DATABASE_URL named a different host.
        url: bundledConnectionUrl(parsed),
    };
    for (const [name, content] of Object.entries(files)) {
        const file = path.join(directory, name);
        const temporary = path.join(directory, `.${name}.tmp-${process.pid}`);
        fs.writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
        fs.renameSync(temporary, file);
        fs.chmodSync(file, 0o600);
    }
    if (containerGroup !== null) {
        for (const name of Object.keys(files)) {
            const file = path.join(directory, name);
            fs.chownSync(file, 0, containerGroup);
            fs.chmodSync(file, 0o640);
        }
        fs.chownSync(directory, 0, containerGroup);
        fs.chmodSync(directory, 0o750);
    }
    return parsed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const parsed = writeBundledDatabaseFiles(process.env.DATABASE_URL || "", process.env.DB_INIT_DIR || "/db-init", {
            containerGroup: 70,
            dataDirectory: process.env.PGDATA || "/var/lib/postgresql/data/pgdata",
        });
        if (parsed.host !== INTERNAL_HOST)
            console.warn(`DATABASE_URL host "${parsed.host}" ignored: the bundled stack always uses the internal "${INTERNAL_HOST}" service. Use compose.external-db.yaml for an external database.`);
        console.log(`PostgreSQL bootstrap ready for database "${parsed.database}" on ${INTERNAL_HOST}:${INTERNAL_PORT}.`);
    }
    catch (error) {
        console.error(`postgres-init failed: ${error.message}`);
        process.exit(1);
    }
}
