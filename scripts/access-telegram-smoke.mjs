import pg from "pg";
import crypto from "node:crypto";
import fs from "node:fs";

const env = Object.fromEntries(
    fs.readFileSync(".env", "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
    }),
);
const base = process.env.ACCESS_BASE || "http://localhost:3000";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL || env.DATABASE_URL });
await db.connect();

const results = [];
function check(name, condition, detail = "") {
    results.push(`${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : ` — ${detail}`}`);
}

function passwordHash(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    return `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}

const botToken = `smoke_${crypto.randomBytes(24).toString("hex")}`;
function signedInitData(telegramId, options = {}) {
    const user = JSON.stringify({ id: telegramId, username: `smoke_${telegramId}`, first_name: "Telegram", last_name: "Smoke" });
    const params = new URLSearchParams({ auth_date: String(options.authDate ?? Math.floor(Date.now() / 1000)), query_id: crypto.randomUUID(), user });
    if (options.tamperHash) params.set("hash", "0".repeat(64));
    else {
        const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("\n");
        const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
        params.set("hash", crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex"));
    }
    return params.toString();
}

// Priority 2 — mutating calls must carry the double-submit CSRF token, exactly
// as the browser client does. Fetching it here keeps the jar, otherwise the
// middleware hands back a new device cookie and the test loses its identity.
async function csrfToken(cookie) {
    const response = await fetch(base + "/api/csrf", { headers: { ...(cookie ? { Cookie: cookie } : {}) } });
    const value = response.headers.getSetCookie?.() || [];
    const jar = new Map(cookie.split("; ").filter(Boolean).map((entry) => [entry.split("=")[0], entry]));
    for (const entry of value) {
        const pair = entry.split(";")[0];
        jar.set(pair.split("=")[0], pair);
    }
    const token = (await response.json().catch(() => ({}))).token || "";
    return { token, cookie: [...jar.values()].join("; ") };
}

async function request(route, { method = "GET", body, cookie = "" } = {}) {
    let csrfHeader = {};
    if (method !== "GET" && !route.startsWith("/api/access/authenticate")) {
        const issued = await csrfToken(cookie);
        cookie = issued.cookie;
        if (issued.token) csrfHeader = { "x-csrf-token": issued.token };
    }
    const response = await fetch(base + route, {
        method,
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...csrfHeader },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const setCookies = response.headers.getSetCookie?.() || [];
    const jar = new Map(cookie.split("; ").filter(Boolean).map((value) => [value.split("=")[0], value]));
    for (const value of setCookies) {
        const pair = value.split(";")[0];
        jar.set(pair.split("=")[0], pair);
    }
    const nextCookie = [...jar.values()].join("; ");
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { }
    return { status: response.status, json, text, cookie: nextCookie, session: jar.get("rm_session") || "" };
}

const stamp = Date.now();
const ids = [900000000001 + (stamp % 1000000), 900000000002 + (stamp % 1000000), 900000000003 + (stamp % 1000000), 900000000004 + (stamp % 1000000), 900000000005 + (stamp % 1000000)];
const users = [];
const previous = {};
let bootstrapCookie = "";
try {
    bootstrapCookie = (await request("/api/auth/setup")).cookie;
    for (const key of ["access_messengers", "access_general"]) {
        const row = await db.query("SELECT value FROM options WHERE name=$1", [key]);
        previous[key] = row.rows[0]?.value ?? null;
    }
    const previousGeneral = previous.access_general ? JSON.parse(previous.access_general) : {};
    const previousMessengers = previous.access_messengers ? JSON.parse(previous.access_messengers) : {};
    await db.query(
        "INSERT INTO options (name,value) VALUES ('access_messengers',$1),('access_general',$2) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value",
        [JSON.stringify({ ...previousMessengers, telegram_bot_token: botToken, telegram_login_enabled: 1 }), JSON.stringify({ ...previousGeneral, core_users_can_register: true })],
    );

    for (const suffix of ["a", "b"]) {
        const username = `tg_smoke_${stamp}_${suffix}`;
        const password = "Telegram!Smoke123";
        const inserted = await db.query(
            "INSERT INTO users (username,email,password_hash,display_name,role,created_at) VALUES ($1,$2,$3,$4,'subscriber',$5) RETURNING id",
            [username, `${username}@example.test`, passwordHash(password), username, new Date().toISOString()],
        );
        users.push({ id: inserted.rows[0].id, username, password });
        const login = await request("/api/access/login/password", { method: "POST", body: { identifier: username, password }, cookie: bootstrapCookie });
        check(`password session for user ${suffix}`, login.status === 200 && login.json?.success === true && !!login.session, login.text);
        users.at(-1).cookie = login.cookie;
    }

    const userA = users[0];
    const userB = users[1];
    const initA = signedInitData(ids[0]);
    let response = await request("/api/access/account/telegram/link", { method: "POST", body: { initData: initA }, cookie: userA.cookie });
    check("valid Telegram identity links", response.status === 200 && response.json?.linked?.provider_id === String(ids[0]), response.text);

    response = await request("/api/access/account/telegram/link", { method: "POST", body: { initData: initA }, cookie: userA.cookie });
    check("identical link payload is rejected as replay", response.status === 409 && response.json?.message_key === "TELEGRAM_REPLAY", response.text);

    const reorderedInitA = new URLSearchParams([...new URLSearchParams(initA).entries()].reverse()).toString();
    response = await request("/api/access/account/telegram/link", { method: "POST", body: { initData: reorderedInitA }, cookie: userA.cookie });
    check("reordered equivalent link payload is rejected as replay", response.status === 409 && response.json?.message_key === "TELEGRAM_REPLAY", response.text);

    response = await request("/api/access/account/telegram/link", { method: "POST", body: { initData: initA }, cookie: userB.cookie });
    check("Telegram identity cannot link to a second user", response.status === 409 && response.json?.message_key === "TELEGRAM_ALREADY_LINKED", response.text);

    response = await request("/api/access/account/telegram/link", { method: "POST", body: { initData: signedInitData(ids[1]) }, cookie: userB.cookie });
    check("second user can link a different Telegram identity", response.status === 200, response.text);

    response = await request("/api/access/account/telegram", { method: "DELETE", cookie: userA.cookie });
    check("password-backed account can unlink", response.status === 200 && response.json?.unlinked === true, response.text);

    const nativeInit = signedInitData(ids[2]);
    response = await request("/api/auth/telegram", { method: "POST", body: { initData: nativeInit } });
    check("valid Telegram login creates a session", response.status === 200 && response.json?.user?.email === null && !!response.session, response.text);
    const nativeUserId = response.json?.user?.id;
    const nativeCookie = response.cookie;
    if (nativeUserId) users.push({ id: nativeUserId });

    const concurrentInit = signedInitData(ids[4]);
    const concurrent = await Promise.all([
        request("/api/auth/telegram", { method: "POST", body: { initData: concurrentInit } }),
        request("/api/auth/telegram", { method: "POST", body: { initData: concurrentInit } }),
    ]);
    const concurrentIds = concurrent.map((item) => item.json?.user?.id).filter(Boolean);
    check("concurrent first Telegram logins create one account and reject replay", concurrent.filter((item) => item.status === 200).length === 1 && concurrent.filter((item) => item.status === 409 && item.json?.message_key === "TELEGRAM_REPLAY").length === 1 && new Set(concurrentIds).size === 1, JSON.stringify(concurrent.map((item) => ({ status: item.status, id: item.json?.user?.id, text: item.text }))));
    if (concurrentIds[0]) users.push({ id: concurrentIds[0] });
    const identityCount = await db.query("SELECT COUNT(*)::int AS n FROM linked_identities WHERE provider='telegram' AND provider_id=$1", [String(ids[4])]);
    check("concurrent first Telegram login stores one identity", identityCount.rows[0]?.n === 1, JSON.stringify(identityCount.rows[0]));

    response = await request("/api/auth/telegram", { method: "POST", body: { initData: signedInitData(ids[2]) } });
    check("existing Telegram identity signs in again", response.status === 200 && response.json?.user?.id === nativeUserId && !!response.session, response.text);

    response = await request("/api/auth/telegram", { method: "POST", body: { initData: nativeInit } });
    check("consumed Telegram login payload is rejected as replay", response.status === 409 && response.json?.message_key === "TELEGRAM_REPLAY", response.text);

    response = await request("/api/access/account/telegram", { method: "DELETE", cookie: nativeCookie });
    check("Telegram-only account cannot unlink its last login method", response.status === 409 && response.json?.message_key === "TELEGRAM_LOGIN_METHOD_REQUIRED", response.text);

    response = await request("/api/auth/telegram", { method: "POST", body: { initData: signedInitData(ids[3], { tamperHash: true }) } });
    check("tampered Telegram hash is rejected", response.status === 401 && response.json?.message_key === "TELEGRAM_INVALID", response.text);

    response = await request("/api/auth/telegram", { method: "POST", body: { initData: signedInitData(ids[3], { authDate: Math.floor(Date.now() / 1000) - 90000 }) } });
    check("expired Telegram auth_date is rejected", response.status === 401 && response.json?.message_key === "TELEGRAM_EXPIRED", response.text);

    const native = await db.query("SELECT email,password_hash FROM users WHERE id=$1", [nativeUserId]);
    check("Telegram-native account stores no email or password", native.rowCount === 1 && native.rows[0].email === null && native.rows[0].password_hash === null, JSON.stringify(native.rows[0]));
} finally {
    for (const user of users) {
        await db.query("DELETE FROM sessions WHERE user_id=$1", [user.id]);
        await db.query("DELETE FROM users WHERE id=$1", [user.id]);
    }
    await db.query("DELETE FROM telegram_init_replays WHERE telegram_id=ANY($1::text[])", [ids.map(String)]);
    for (const [key, value] of Object.entries(previous)) {
        if (value === null) await db.query("DELETE FROM options WHERE name=$1", [key]);
        else await db.query("UPDATE options SET value=$1 WHERE name=$2", [value, key]);
    }
    await db.end();
}

console.log(results.join("\n"));
const failed = results.filter((line) => line.startsWith("FAIL")).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
