// Shared deployment parsing. Keep URL credentials out of logs and render values
// using dotenv/Compose double-quote escaping rather than interpolating raw input.

export const LEGACY_DATABASE_KEYS = new Set([
    "POSTGRES_DB",
    "POSTGRES_USER",
    "POSTGRES_PASSWORD",
    "POSTGRES_PORT",
]);

export const MANAGED_ENV_KEYS = new Set([
    "DATABASE_URL",
    "SETUP_TOKEN",
    "MAIL_SESSION_SECRET",
    "TWO_FACTOR_KEY",
    ...LEGACY_DATABASE_KEYS,
]);

function assertSingleLine(value, label) {
    if (typeof value !== "string")
        throw new Error(`${label} must be a string.`);
    if (/[\0\r\n]/.test(value))
        throw new Error(`${label} must not contain NUL, CR, or LF characters.`);
}

export function serializeEnvValue(value) {
    assertSingleLine(value, "Environment value");
    // Compose treats $$ as an escaped dollar; backslashes and double quotes are
    // escaped first so the resulting value remains one dotenv entry.
    const escaped = value
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("$", () => "$$");
    return `"${escaped}"`;
}

function decodeDoubleQuoted(value) {
    let result = "";
    for (let index = 0; index < value.length; index++) {
        const char = value[index];
        if (char === "\\" && index + 1 < value.length) {
            const next = value[++index];
            if (next === "n") result += "\n";
            else if (next === "r") result += "\r";
            else if (next === "t") result += "\t";
            else result += next;
        }
        else if (char === "$" && value[index + 1] === "$") {
            result += "$";
            index++;
        }
        else {
            result += char;
        }
    }
    return result;
}

function decodeSingleQuoted(value) {
    return value.replace(/\\(['\\])/g, "$1");
}

export function parseEnv(text) {
    const values = new Map();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#"))
            continue;
        const equal = line.indexOf("=");
        if (equal < 1)
            continue;
        const key = line.slice(0, equal).trim();
        let value = line.slice(equal + 1).trim();
        if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
            value = decodeDoubleQuoted(value.slice(1, -1));
        else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'"))
            value = decodeSingleQuoted(value.slice(1, -1));
        values.set(key, value);
    }
    return values;
}

export function renderEnv(text, entries, managedKeys = MANAGED_ENV_KEYS) {
    const normalized = entries.map((entry) => {
        if (!Array.isArray(entry) || entry.length !== 2)
            throw new Error("Environment entries must be [key, value] pairs.");
        const [key, value] = entry;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
            throw new Error(`Invalid environment key: ${key}`);
        assertSingleLine(value, key);
        return [key, value];
    });
    const keys = new Set([...managedKeys, ...normalized.map(([key]) => key)]);
    const lines = text ? text.split(/\r?\n/) : [];
    const kept = lines.filter((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#"))
            return true;
        const equal = trimmed.indexOf("=");
        return equal < 1 || !keys.has(trimmed.slice(0, equal).trim());
    });
    while (kept.length && !kept[kept.length - 1].trim())
        kept.pop();
    if (kept.length)
        kept.push("");
    kept.push(...normalized.map(([key, value]) => `${key}=${serializeEnvValue(value)}`));
    return kept.join("\n") + "\n";
}

function decodePart(part, label) {
    let text;
    try {
        text = decodeURIComponent(part);
    }
    catch {
        throw new Error(`DATABASE_URL has invalid percent-encoding in ${label}.`);
    }
    if (!text || /[\0\r\n]/.test(text))
        throw new Error(`DATABASE_URL must contain a non-empty ${label} without NUL or line breaks.`);
    return text;
}

function encodePart(value) {
    // encodeURIComponent leaves apostrophes unescaped; encode them too so URL
    // credentials stay portable across dotenv, shell, and PostgreSQL clients.
    return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function parseDatabaseUrl(value) {
    assertSingleLine(value, "DATABASE_URL");
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new Error("DATABASE_URL is not a valid URL.");
    }
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:")
        throw new Error("DATABASE_URL must use postgresql:// or postgres://.");
    if (!url.hostname)
        throw new Error("DATABASE_URL must include a database host.");
    if (url.hash)
        throw new Error("DATABASE_URL must not contain a URL fragment.");

    const user = decodePart(url.username, "username");
    const password = decodePart(url.password, "password");
    const database = decodePart(url.pathname.replace(/^\//, ""), "database name");
    if (database.includes("/"))
        throw new Error("DATABASE_URL must name exactly one database.");
    const port = Number(url.port || 5432);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("DATABASE_URL has an invalid port.");

    const search = url.search.replace(/[$'"\\]/g, (char) => encodePart(char));
    const hostname = url.hostname.toLowerCase();
    const authority = `${hostname}${url.port ? `:${url.port}` : ""}`;
    const canonical = `postgresql://${encodePart(user)}:${encodePart(password)}@${authority}/${encodePart(database)}${search}`;
    return { user, password, database, host: hostname.replace(/^\[|\]$/g, ""), port, url: canonical };
}

export function canonicalizeDatabaseUrl(value) {
    return parseDatabaseUrl(value).url;
}
