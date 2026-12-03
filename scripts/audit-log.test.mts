/**
 * Security audit logging (Priority 7): events land in the log, secrets never
 * do, and a broken audit write cannot break the operation it records.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
if (!process.env.DATABASE_URL) {
  const line = fs.readFileSync(".env", "utf8").split(/\r?\n/).find((item) => item.startsWith("DATABASE_URL="));
  if (line) process.env.DATABASE_URL = line.slice("DATABASE_URL=".length);
}
import { getDb } from "../lib/db";
import { recordSecurityEvent, listSecurityEvents, AUDIT_MIGRATIONS } from "../lib/security/audit-log";
import { setOption } from "../lib/options";

const db = getDb();
const rows = await db.many("SELECT version FROM schema_migrations WHERE version=$1", AUDIT_MIGRATIONS[0].version);
assert.equal(rows.length, 1, "migration 49 must have run");

const marker = `probe_${Date.now().toString(36)}`;

await recordSecurityEvent({
  event: "login.failed",
  ok: false,
  actorUsername: "probe",
  targetType: "user",
  targetId: 42,
  ip: "203.0.113.9",
  userAgent: "probe-agent",
  detail: { method: "password", reason: "wrong password", password: "hunter2", api_key: "sk-live-1", nested: { token: "abc" } },
});

const found = (await listSecurityEvents(50)).find((row) => String(row.target_id) === "42" && row.event === "login.failed");
assert.ok(found, "the failed login is recorded");
assert.equal(found.ok, 0, "a failed attempt is marked not-ok");
assert.equal(found.ip, "203.0.113.9", "the caller address is recorded");
assert.equal(found.event, "login.failed");

// Credentials must never reach the log, even nested.
assert.ok(!found.detail.includes("hunter2"), "password value is not stored");
assert.ok(!found.detail.includes("sk-live-1"), "api key value is not stored");
assert.ok(!found.detail.includes('"abc"'), "nested token value is not stored");
assert.ok(found.detail.includes("[redacted]"), "redacted fields are marked");
assert.ok(found.detail.includes("wrong password"), "the reason is preserved");

// Settings writes are audited through the shared option funnel.
await setOption(`probe_${marker}`, "value");
const settingRow = (await listSecurityEvents(50)).find((row) => row.target_id === `probe_${marker}` && row.event === "settings.changed");
assert.ok(settingRow, "a settings change is recorded");

// A failing audit write must never surface as a failure of the audited call.
const circular: Record<string, any> = { name: "loop" };
circular.self = circular;
await assert.doesNotReject(() => recordSecurityEvent({
  event: "settings.changed",
  targetType: "option",
  targetId: `probe_${marker}`,
  detail: circular,
}), "an unserialisable payload does not throw");
await assert.doesNotReject(() => recordSecurityEvent({
  event: "record.deleted",
  targetType: "media",
  targetId: Number.NaN,
  detail: undefined,
}), "an odd payload does not throw");
const stillThere = (await getDb().one("SELECT value FROM options WHERE name=$1", `probe_${marker}`)) as { value: string } | undefined;
assert.equal(stillThere?.value, "value", "the setting survived");

await db.execute("DELETE FROM options WHERE name=$1", `probe_${marker}`);
await db.execute("DELETE FROM security_audit_log WHERE target_type='user' AND target_id='42'");
await db.execute("DELETE FROM security_audit_log WHERE target_type='option' AND target_id=$1", `probe_${marker}`);
console.log("PASS audit logging: events recorded, credentials redacted, writes never broken");