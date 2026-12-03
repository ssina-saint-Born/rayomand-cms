/**
 * RS256 verification for access tokens (Priority 5): signing, algorithm
 * enforcement, tamper rejection, and rotation without breaking old tokens.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
if (!process.env.DATABASE_URL) {
  const line = fs.readFileSync(".env", "utf8").split(/\r?\n/).find((item) => item.startsWith("DATABASE_URL="));
  if (line) process.env.DATABASE_URL = line.slice("DATABASE_URL=".length);
}
import "./../lib/db";
import { signJwt, verifyJwt, getSigningKey, ACCESS_KEY_MIGRATIONS } from "../lib/access/jwt-keys";
import { jwtEncode, jwtDecode, jwtEncodeLegacy } from "../lib/access/jwt";
import { getDb } from "../lib/db";

await getDb().many("SELECT version FROM schema_migrations WHERE version=$1", ACCESS_KEY_MIGRATIONS[0].version).then((rows) => {
  assert.equal(rows.length, 1, "migration 48 must have run");
});

function segments(token: string) { return token.split("."); }
function b64urlDecode(value: string): string {
  let s = value.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Buffer.from(s, "base64").toString("utf8");
}

const token = await signJwt({ otp_id: 12, otp_type: "login" }, 60);
const [headerB64, payloadB64, signatureB64] = segments(token);
const header = JSON.parse(b64urlDecode(headerB64));
assert.equal(header.alg, "RS256", "header declares RS256");
assert.equal(typeof header.kid, "string", "header names the key");
const verified = await verifyJwt(token);
assert.equal(verified.otp_id, 12, "payload round-trips");

const unsigned = `${headerB64}.${payloadB64}.`;
await assert.rejects(() => verifyJwt(unsigned), /Invalid signature|Unsupported/, "empty signature rejected");

const tampered = JSON.parse(b64urlDecode(payloadB64));
tampered.otp_id = 99;
let forgedPayload = Buffer.from(JSON.stringify(tampered), "utf8").toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
await assert.rejects(() => verifyJwt(`${headerB64}.${forgedPayload}.${signatureB64}`), /Invalid signature/, "payload swap rejected");

// `alg: none` must never be trusted.
const noneHeader = Buffer.from(JSON.stringify({ typ: "JWT", alg: "none", kid: header.kid }), "utf8").toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
await assert.rejects(() => verifyJwt(`${noneHeader}.${payloadB64}.${signatureB64}`), /Unsupported/, "alg none rejected");

// A token naming a key this table does not hold is refused, even when the
// signature itself is well formed.
const orphanKid = `knotknown${"x".repeat(10)}`;
const orphanHeader = Buffer.from(JSON.stringify({ typ: "JWT", alg: "RS256", kid: orphanKid }), "utf8").toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
await assert.rejects(() => verifyJwt(`${orphanHeader}.${payloadB64}.${signatureB64}`), /Unknown signing key/, "unknown key id rejected");

// Legacy HS256 tokens are still accepted so a switch never locks out a live login.
const legacy = jwtEncodeLegacy({ user_id: 7 }, 600);
const legacyPayload = await jwtDecode(legacy);
assert.equal(legacyPayload.user_id, 7, "legacy token still verifies");
const legacyTampered = jwtEncodeLegacy({ user_id: 8 }, 600);
await assert.rejects(() => jwtDecode(`${legacyTampered.split(".")[0]}.x.${legacyTampered.split(".")[2]}`), /Invalid signature/, "tampered legacy rejected");

// Rotation: an aged key is retired, the new one signs, old tokens keep verifying.
const first = await getSigningKey();
const beforeRotation = await signJwt({ issued_by: first.kid }, 3600);
assert.equal(JSON.parse(b64urlDecode(beforeRotation.split(".")[0])).kid, first.kid, "signed with first key");
await getDb().execute(`UPDATE access_signing_keys SET created_at=$1 WHERE kid=$2`, new Date(Date.now() - 400 * 86400000).toISOString(), first.kid);
const second = await getSigningKey();
assert.notEqual(first.kid, second.kid, "rotation mints a new key");
const rotatedPayload = await verifyJwt(beforeRotation);
assert.equal(rotatedPayload.issued_by, first.kid, "retired key still verifies inside grace");
const fresh = await jwtEncode({ fresh: true }, 60);
assert.equal(JSON.parse(b64urlDecode(fresh.split(".")[0])).kid, second.kid, "new tokens use the new key");
assert.equal((await jwtDecode(fresh)).fresh, true, "new token verifies");

console.log("PASS rs256 sign/verify, algorithm enforcement, tamper and rotation checks");