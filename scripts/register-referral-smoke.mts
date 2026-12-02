import pg from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import { attributeReferral } from "../lib/shop/referral";

const env = Object.fromEntries(
    fs.readFileSync(".env", "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
    }),
);
const base = process.env.ACCESS_BASE || "http://localhost:3000";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL || env.DATABASE_URL });
await db.connect();

const results: string[] = [];
const userIds: number[] = [];
const stamp = Date.now();
const password = "Referral!Smoke123";
function check(name: string, condition: boolean, detail = "") {
    results.push(`${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : ` — ${detail}`}`);
}
function passwordHash() {
    const salt = crypto.randomBytes(16).toString("hex");
    return `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}
async function request(body: Record<string, unknown>) {
    const response = await fetch(`${base}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { }
    return { status: response.status, json, text };
}
async function createUser(username: string, email: string | null) {
    const result = await db.query(
        "INSERT INTO users (username,email,password_hash,display_name,role,created_at) VALUES ($1,$2,$3,$4,'subscriber',$5) RETURNING id",
        [username, email, email ? passwordHash() : null, username, new Date().toISOString()],
    );
    const id = Number(result.rows[0].id);
    userIds.push(id);
    return id;
}

let previousRegistration: string | null = null;
try {
    const previous = await db.query("SELECT value FROM options WHERE name='users_can_register'");
    previousRegistration = previous.rows[0]?.value ?? null;
    await db.query(
        "INSERT INTO options (name,value) VALUES ('users_can_register','1') ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value",
    );

    const referrerId = await createUser(`ref_smoke_${stamp}`, `ref_smoke_${stamp}@example.test`);
    const code = `R${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
    await db.query("INSERT INTO referral_codes (code,user_id,created_at) VALUES ($1,$2,$3)", [code, referrerId, new Date().toISOString()]);

    const valid = await request({ username: `referred_${stamp}`, email: `Referred_${stamp}@Example.test`, password, ref: code });
    check("referral registration creates a session", valid.status === 201 && !!valid.json?.id, valid.text);
    const referredId = Number(valid.json?.id || 0);
    if (referredId) userIds.push(referredId);
    const stored = await db.query("SELECT email FROM users WHERE id=$1", [referredId]);
    check("registration normalizes email", stored.rows[0]?.email === `referred_${stamp}@example.test`, JSON.stringify(stored.rows[0]));
    const attribution = await db.query("SELECT referrer_user_id FROM referral_attributions WHERE referred_user_id=$1", [referredId]);
    check("valid referral is attributed once", attribution.rowCount === 1 && Number(attribution.rows[0].referrer_user_id) === referrerId, JSON.stringify(attribution.rows));
    const notification = await db.query("SELECT kind,dedupe_key FROM notifications WHERE user_id=$1 AND kind='referral.signup'", [referrerId]);
    check("referrer receives one signup notification", notification.rowCount === 1 && notification.rows[0].dedupe_key === `referral.signup:${referredId}`, JSON.stringify(notification.rows));

    const duplicateEmail = await request({ username: `duplicate_${stamp}`, email: `REFERRED_${stamp}@example.test`, password });
    check("duplicate email is rejected", duplicateEmail.status === 409 && duplicateEmail.json?.message_key === "Email already exists", duplicateEmail.text);

    const invalidUsername = await request({ username: "!", email: `invalid_${stamp}@example.test`, password });
    check("invalid username is rejected", invalidUsername.status === 400 && invalidUsername.json?.message_key === "Username must contain 3–64 letters, numbers, dots, dashes or underscores.", invalidUsername.text);

    const unknown = await request({ username: `unknown_${stamp}`, email: `unknown_${stamp}@example.test`, password, ref: "UNKNOWN1" });
    check("unknown referral does not block registration", unknown.status === 201, unknown.text);
    const unknownId = Number(unknown.json?.id || 0);
    if (unknownId) userIds.push(unknownId);
    const unknownAttribution = await db.query("SELECT id FROM referral_attributions WHERE referred_user_id=$1", [unknownId]);
    check("unknown referral creates no attribution", unknownAttribution.rowCount === 0, JSON.stringify(unknownAttribution.rows));

    const selfId = await createUser(`self_ref_${stamp}`, `self_ref_${stamp}@example.test`);
    const selfCode = `S${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
    await db.query("INSERT INTO referral_codes (code,user_id,created_at) VALUES ($1,$2,$3)", [selfCode, selfId, new Date().toISOString()]);
    await attributeReferral(selfCode, selfId, "test");
    const selfAttribution = await db.query("SELECT id FROM referral_attributions WHERE referred_user_id=$1", [selfId]);
    check("self-referral is ignored", selfAttribution.rowCount === 0, JSON.stringify(selfAttribution.rows));

    await attributeReferral(code, referredId, "test");
    const repeatedAttribution = await db.query("SELECT id FROM referral_attributions WHERE referred_user_id=$1", [referredId]);
    const repeatedNotification = await db.query("SELECT id FROM notifications WHERE user_id=$1 AND kind='referral.signup'", [referrerId]);
    check("duplicate attribution and notification are suppressed", repeatedAttribution.rowCount === 1 && repeatedNotification.rowCount === 1, JSON.stringify({ attributions: repeatedAttribution.rows, notifications: repeatedNotification.rows }));

    const raceUsername = `race_ref_${stamp}`;
    const raceEmail = `race_ref_${stamp}@example.test`;
    const raced = await Promise.all([
        request({ username: raceUsername, email: raceEmail, password, ref: code }),
        request({ username: raceUsername, email: raceEmail, password, ref: code }),
    ]);
    const raceUsers = await db.query("SELECT id FROM users WHERE lower(email)=lower($1)", [raceEmail]);
    check("concurrent duplicate registration creates one account", raced.filter((item) => item.status === 201).length === 1 && raced.filter((item) => item.status === 409).length === 1 && raceUsers.rowCount === 1, JSON.stringify(raced.map((item) => ({ status: item.status, text: item.text }))));
    if (raceUsers.rows[0]?.id) userIds.push(Number(raceUsers.rows[0].id));

    await db.query("UPDATE options SET value='0' WHERE name='users_can_register'");
    const disabled = await request({ username: `disabled_${stamp}`, email: `disabled_${stamp}@example.test`, password });
    check("disabled registration is rejected", disabled.status === 403 && disabled.json?.message_key === "Registration is disabled", disabled.text);
} finally {
    if (userIds.length) {
        await db.query("DELETE FROM notifications WHERE user_id=ANY($1) OR dedupe_key=ANY($2)", [userIds, userIds.map((id) => `referral.signup:${id}`)]);
        await db.query("DELETE FROM referral_attributions WHERE referrer_user_id=ANY($1) OR referred_user_id=ANY($1)", [userIds]);
        await db.query("DELETE FROM referral_codes WHERE user_id=ANY($1)", [userIds]);
        await db.query("DELETE FROM sessions WHERE user_id=ANY($1)", [userIds]);
        await db.query("DELETE FROM users WHERE id=ANY($1)", [userIds]);
    }
    if (previousRegistration === null) await db.query("DELETE FROM options WHERE name='users_can_register'");
    else await db.query("UPDATE options SET value=$1 WHERE name='users_can_register'", [previousRegistration]);
    await db.end();
}

console.log(results.join("\n"));
const failed = results.filter((line) => line.startsWith("FAIL")).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
