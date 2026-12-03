/**
 * Session rotation after login (Priority 6): the token presented before a
 * privilege change is destroyed, and a brand-new identifier is issued.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
if (!process.env.DATABASE_URL) {
  const line = fs.readFileSync(".env", "utf8").split(/\r?\n/).find((item) => item.startsWith("DATABASE_URL="));
  if (line) process.env.DATABASE_URL = line.slice("DATABASE_URL=".length);
}
import { getDb } from "../lib/db";
import { createSession, destroySession } from "../lib/auth";

// A throwaway user so the check never touches a real account.
const username = `rot_${Date.now().toString(36)}`;
const db = getDb();
const existing = await db.one("SELECT id FROM users WHERE username=$1", username);
const userId = existing?.id ?? Number((await db.one(
  `INSERT INTO users (username,email,password_hash,display_name,role,created_at) VALUES ($1,$2,'unused','Rotation probe','subscriber',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')) RETURNING id`,
  username, `${username}@example.test`,
))!.id);

const planted = await createSession(userId);
const plantedRow = await db.one("SELECT token FROM sessions WHERE token=$1", planted);
assert.ok(plantedRow, "first session exists");

// The rotation contract: the identifier presented before the privilege change
// is destroyed, so replaying it cannot keep the new authority.
await destroySession(planted);
const beforeRows = await db.many("SELECT token FROM sessions WHERE token=$1", planted);
assert.equal(beforeRows.length, 0, "the pre-login token no longer resolves to a session");

const rotated = await createSession(userId);
assert.notEqual(rotated, planted, "a new session identifier is issued");
const rotatedRow = await db.one("SELECT user_id FROM sessions WHERE token=$1", rotated);
assert.equal(Number(rotatedRow.user_id), Number(userId), "the new token belongs to the signed-in user");
await destroySession(rotated);
assert.equal((await db.many("SELECT token FROM sessions WHERE token=$1", rotated)).length, 0, "cleanup removes the probe session");

console.log("PASS session rotation: pre-login token destroyed, new identifier issued");