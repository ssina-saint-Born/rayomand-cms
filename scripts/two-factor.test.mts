/**
 * Second factor for administrative accounts (Priority 8): a code proves
 * possession, a wrong code does not, replay inside a window is refused, and a
 * recovery code works once.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
if (!process.env.DATABASE_URL) {
  const line = fs.readFileSync(".env", "utf8").split(/\r?\n/).find((item) => item.startsWith("DATABASE_URL="));
  if (line) process.env.DATABASE_URL = line.slice("DATABASE_URL=".length);
}
process.env.TWO_FACTOR_KEY = "unit-test-key-not-for-production";
import { getDb } from "../lib/db";
import {
  TWO_FACTOR_MIGRATIONS,
  currentTotpCode,
  disableTotp,
  enableTotp,
  enrollTotpSecret,
  generateTotpSecret,
  requiresSecondFactor,
  twoFactorStatus,
  verifySecondFactor,
} from "../lib/security/two-factor";

const db = getDb();
const migrated = await db.many("SELECT version FROM schema_migrations WHERE version=$1", TWO_FACTOR_MIGRATIONS[0].version);
assert.equal(migrated.length, 1, "migration 50 must have run");

const username = `tfa_${Date.now().toString(36)}`;
const userId = Number((await db.one(
  `INSERT INTO users (username,email,password_hash,display_name,role,created_at) VALUES ($1,$2,'unused','2FA probe','admin',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')) RETURNING id`,
  username, `${username}@example.test`,
))!.id);

assert.equal(requiresSecondFactor("admin"), true, "admins need a second factor");
assert.equal(requiresSecondFactor("subscriber"), false, "ordinary members do not");

const secret = generateTotpSecret();
assert.match(secret, /^[A-Z2-7]{20,}$/, "a base32 secret is minted");
const uri = await enrollTotpSecret(userId, secret, "Rayomand CMS", username);
assert.ok(uri.startsWith("otpauth://totp/"), "the enrollment uri is an authenticator-app uri");
assert.ok(uri.includes("Rayomand%20CMS") || uri.includes("Rayomand"), "the issuer is carried");

let status = await twoFactorStatus(userId);
assert.equal(status.enabled, false, "an unconfirmed enrollment is not active yet");

// A wrong code cannot turn the factor on.
await assert.rejects(() => enableTotp(userId, "000000"), /not valid/, "a wrong code cannot activate the factor");
status = await twoFactorStatus(userId);
assert.equal(status.enabled, false, "still inactive after a wrong code");

const { recoveryCodes } = await enableTotp(userId, currentTotpCode(secret));
status = await twoFactorStatus(userId);
assert.equal(status.enabled, true, "a correct code activates the factor");
assert.equal(status.recoveryCodesLeft, recoveryCodes.length, "recovery codes are stored");
assert.ok(recoveryCodes.every((code) => /^[0-9A-F]{4}(-[0-9A-F]{2,4})*$/.test(code)), "recovery codes are short and readable");

assert.equal(await verifySecondFactor(userId, currentTotpCode(secret)), true, "a current code verifies");
assert.equal(await verifySecondFactor(userId, "000000"), false, "a wrong code is refused");

// Replay inside the same step must not be accepted twice.
const replay = currentTotpCode(secret);
assert.equal(await verifySecondFactor(userId, replay), false, "a code already used in this window is refused");

// A recovery code works exactly once.
const code = recoveryCodes[0];
assert.equal(await verifySecondFactor(userId, code), true, "a recovery code verifies");
assert.equal(await verifySecondFactor(userId, code), false, "a recovery code cannot be reused");
assert.equal((await twoFactorStatus(userId)).recoveryCodesLeft, recoveryCodes.length - 1, "the used recovery code is retired");

await disableTotp(userId);
status = await twoFactorStatus(userId);
assert.equal(status.enabled, false, "disabling removes the factor");

await db.execute("DELETE FROM users WHERE id=$1", userId);
console.log("PASS two-factor: enrollment, live code, replay refusal, recovery codes");