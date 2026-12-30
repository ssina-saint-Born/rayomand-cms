import assert from "node:assert/strict";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const nativeRequire = createRequire(import.meta.url);
const FIXED_NOW = "2026-01-01T00:00:00.000Z";
const ENV_KEYS = ["TWO_FACTOR_KEY", "SESSION_SECRET"] as const;
type EnvKey = typeof ENV_KEYS[number];

async function withEnv(
  overrides: Partial<Record<EnvKey, string | undefined>>,
  run: () => Promise<void> | void,
): Promise<void> {
  const saved = new Map<EnvKey, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  for (const key of ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      const value = overrides[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    } else {
      delete process.env[key];
    }
  }
  try {
    await run();
  } finally {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function loadModule(db: any): any {
  const filename = fileURLToPath(new URL("../lib/security/two-factor.ts", import.meta.url));
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      fileName: filename,
    },
  }).outputText;
  const module = { exports: {} as any };
  const localRequire = (id: string) => {
    if (id === "../db") return { getDb: () => db, now: () => FIXED_NOW };
    if (id === "../sms/phone") return { maskPhone: (value: string) => `masked:${value}`, parsePhone: (value: string) => ({ ok: true, e164: value }) };
    if (id === "../sms/hub-config") return { loadSmsHubConfig: async () => ({ enabled: true, purposes: { two_factor: { enabled: true } }, defaultCountryCode: "US" }) };
    if (id === "../sms/config") return { loadSmsProviderConfig: async () => ({ defaultCountryCode: "US" }) };
    if (id === "../sms/hub") return {
      issueInternalSms2faChallenge: async () => ({ ok: true, challengeToken: "challenge", maskedPhone: "masked", expiresInSeconds: 60 }),
      verifyInternalSms2faChallenge: async () => ({ ok: false, code: "unused" }),
    };
    if (id.startsWith("node:")) return nativeRequire(id);
    throw new Error(`Unmocked import ${id} in two-factor`);
  };
  new Function("require", "module", "exports", "__filename", "__dirname", compiled)(
    localRequire, module, module.exports, filename, dirname(filename),
  );
  return module.exports;
}

function derive(domain: string, rawKey: string): Buffer {
  return createHmac("sha256", domain).update(rawKey).digest();
}

function recoveryHash(code: string, rawKey: string): string {
  return createHmac("sha256", derive("rayomand-2fa-recovery-v1", rawKey)).update(code).digest("hex");
}

function sealEnvelope(plaintext: string, rawKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive("rayomand-2fa-seal-v1", rawKey), iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
}

function verifyDb(payload: string, recoveryHashes = "[]", changes = 1): any {
  return {
    async one() {
      return {
        secret_enc: payload,
        recovery_hashes: recoveryHashes,
        enabled_at: FIXED_NOW,
        last_used_at: null,
        method: "totp",
      };
    },
    async execute() {
      return { changes };
    },
  };
}

test("missing or empty TWO_FACTOR_KEY throws TwoFactorConfigError even with SESSION_SECRET", async () => {
  const db = {
    async one() { throw new Error("db.one should not run"); },
    async execute() { throw new Error("db.execute should not run"); },
  };
  const mod = loadModule(db);
  for (const env of [
    { TWO_FACTOR_KEY: undefined, SESSION_SECRET: "s".repeat(64) },
    { TWO_FACTOR_KEY: "", SESSION_SECRET: "s".repeat(64) },
    { TWO_FACTOR_KEY: "   ", SESSION_SECRET: "s".repeat(64) },
  ] as const) {
    await withEnv(env, async () => {
      await assert.rejects(
        () => mod.enrollTotpSecret(1, "JBSWY3DPEHPK3PXP", "Issuer", "user"),
        (error: unknown) => {
          assert.equal((error as Error).name, "TwoFactorConfigError");
          assert.match((error as Error).message, /TWO_FACTOR_KEY must be set to at least 32 bytes/);
          return true;
        },
      );
    });
  }
});

test("TWO_FACTOR_KEY shorter than 32 bytes throws TwoFactorConfigError", async () => {
  const db = {
    async one() { throw new Error("db.one should not run"); },
    async execute() { throw new Error("db.execute should not run"); },
  };
  const mod = loadModule(db);
  await withEnv({ TWO_FACTOR_KEY: "x".repeat(31), SESSION_SECRET: "s".repeat(64) }, async () => {
    await assert.rejects(
      () => mod.enrollTotpSecret(1, "JBSWY3DPEHPK3PXP", "Issuer", "user"),
      (error: unknown) => {
        assert.equal((error as Error).name, "TwoFactorConfigError");
        assert.match((error as Error).message, /at least 32 bytes/);
        return true;
      },
    );
  });
});

test("enrollTotpSecret emits a versioned v1 envelope and enable/verify succeed with the same key", async () => {
  const key = "a".repeat(64);
  let storedSecretEnc = "";
  const executeCalls: Array<{ sql: string; params: any[] }> = [];
  const db = {
    async one(sql: string) {
      if (sql.includes("SELECT secret_enc FROM two_factor_secrets")) return { secret_enc: storedSecretEnc };
      return {
        secret_enc: storedSecretEnc,
        recovery_hashes: "[]",
        enabled_at: FIXED_NOW,
        last_used_at: null,
        method: "totp",
      };
    },
    async execute(sql: string, ...params: any[]) {
      executeCalls.push({ sql, params });
      if (sql.startsWith("INSERT INTO two_factor_secrets")) {
        storedSecretEnc = String(params[1]);
        return { changes: 1 };
      }
      void executeCalls;
      return { changes: 1 };
    },
  };
  const mod = loadModule(db);
  await withEnv({ TWO_FACTOR_KEY: key }, async () => {
    const secret = mod.generateTotpSecret();
    const uri = await mod.enrollTotpSecret(7, secret, "Issuer", "user");
    assert.ok(uri.startsWith("otpauth://totp/"));
    assert.match(storedSecretEnc, /^v1\./);
    const parts = storedSecretEnc.split(".");
    assert.equal(parts.length, 4);
    assert.equal(parts[0], "v1");
    assert.equal(Buffer.from(parts[1], "base64url").length, 12);
    assert.equal(Buffer.from(parts[2], "base64url").length, 16);
    assert.ok(Buffer.from(parts[3], "base64url").length > 0);

    const enabled = await mod.enableTotp(7, mod.currentTotpCode(secret));
    assert.ok(enabled.recoveryCodes.length > 0);
    assert.equal(await mod.verifySecondFactor(7, mod.currentTotpCode(secret)), true);
  });
});

test("unseal rejects non-v1 envelopes, tampered ciphertext, truncated tags, and a different key", async () => {
  const keyA = "a".repeat(64);
  const keyB = "b".repeat(64);
  const sealed = sealEnvelope("JBSWY3DPEHPK3PXP", keyA);
  const parts = sealed.split(".");
  const tamperedBody = Buffer.from(parts[3], "base64url");
  tamperedBody[0] ^= 0xff;
  const tampered = [parts[0], parts[1], parts[2], tamperedBody.toString("base64url")].join(".");
  const truncatedTag = [
    parts[0],
    parts[1],
    Buffer.from(parts[2], "base64url").subarray(0, 8).toString("base64url"),
    parts[3],
  ].join(".");
  const nonV1 = sealed.replace(/^v1\./, "v2.");

  const cases: Array<{ label: string; key: string; payload: string; pattern?: RegExp }> = [
    { label: "non-v1", key: keyA, payload: nonV1, pattern: /Malformed or unsupported secret envelope/ },
    { label: "tampered", key: keyA, payload: tampered },
    { label: "truncated tag", key: keyA, payload: truncatedTag, pattern: /Malformed secret/ },
    { label: "different key", key: keyB, payload: sealed },
  ];

  for (const item of cases) {
    const mod = loadModule(verifyDb(item.payload));
    await withEnv({ TWO_FACTOR_KEY: item.key }, async () => {
      await assert.rejects(
        () => mod.verifySecondFactor(1, "123456"),
        (error: unknown) => {
          assert.notEqual((error as Error).name, "TwoFactorConfigError", item.label);
          if (item.pattern) assert.match((error as Error).message, item.pattern, item.label);
          return true;
        },
      );
    });
  }
});

test("SMS status rethrows missing-key config errors but ignores tampered or wrong-key ciphertext", async () => {
  const keyA = "a".repeat(64);
  const keyB = "b".repeat(64);
  let sealedSms = "";
  const enrollDb = {
    async one() { return undefined; },
    async execute(sql: string, ...params: any[]) {
      if (sql.startsWith("INSERT INTO two_factor_secrets")) {
        sealedSms = String(params[1]);
        return { changes: 1 };
      }
      return { changes: 1 };
    },
  };
  const enrollMod = loadModule(enrollDb);
  await withEnv({ TWO_FACTOR_KEY: keyA }, async () => {
    const result = await enrollMod.enrollSmsTwoFactor(9, "+15551234567");
    assert.equal(result.ok, true);
  });
  assert.match(sealedSms, /^v1\./);

  const smsStatusDb = (payload: string): any => ({
    async one(sql: string) {
      if (sql.includes("COUNT(*)")) return { c: 0 };
      return {
        secret_enc: payload,
        recovery_hashes: "[]",
        enabled_at: FIXED_NOW,
        method: "sms",
      };
    },
    async execute() { return { changes: 1 }; },
  });

  const missingKeyMod = loadModule(smsStatusDb(sealedSms));
  await withEnv({ TWO_FACTOR_KEY: undefined, SESSION_SECRET: "s".repeat(64) }, async () => {
    await assert.rejects(
      () => missingKeyMod.twoFactorStatus(9),
      (error: unknown) => {
        assert.equal((error as Error).name, "TwoFactorConfigError");
        return true;
      },
    );
  });

  const parts = sealedSms.split(".");
  const tamperedBody = Buffer.from(parts[3], "base64url");
  tamperedBody[0] ^= 0xff;
  const tampered = [parts[0], parts[1], parts[2], tamperedBody.toString("base64url")].join(".");

  for (const item of [
    { label: "tampered ciphertext", key: keyA, payload: tampered },
    { label: "wrong key", key: keyB, payload: sealedSms },
  ]) {
    const statusMod = loadModule(smsStatusDb(item.payload));
    await withEnv({ TWO_FACTOR_KEY: item.key }, async () => {
      const status = await statusMod.twoFactorStatus(9);
      assert.equal(status.enabled, true, item.label);
      assert.equal(status.method, "sms", item.label);
      assert.equal(Object.hasOwn(status, "maskedPhone"), false, item.label);
    });
  }
});

test("new recovery codes carry 64 bits and their hashes are keyed by TWO_FACTOR_KEY", async () => {
  const keyA = "a".repeat(64);
  const keyB = "b".repeat(64);
  const code = "JBSWY3DPEHPK3PXP";
  let capturedHashes: string[] = [];
  const db = {
    async one() { return { secret_enc: sealEnvelope(code, keyA) }; },
    async execute(sql: string, ...params: any[]) {
      if (sql.startsWith("UPDATE two_factor_secrets SET enabled_at")) {
        capturedHashes = JSON.parse(String(params[1])) as string[];
      }
      return { changes: 1 };
    },
  };
  const mod = loadModule(db);
  await withEnv({ TWO_FACTOR_KEY: keyA }, async () => {
    const codes = mod.newRecoveryCodes(16);
    assert.equal(codes.length, 16);
    for (const value of codes) {
      assert.match(value, /^[0-9A-F]{4}(-[0-9A-F]{2,4})*$/);
      assert.match(value, /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    }

    const { recoveryCodes } = await mod.enableTotp(7, mod.currentTotpCode(code));
    assert.deepEqual(capturedHashes, recoveryCodes.map((value: string) => recoveryHash(value, keyA)));
    const underKeyB = recoveryCodes.map((value: string) => recoveryHash(value, keyB));
    assert.notDeepEqual(capturedHashes, underKeyB);
    const legacyStatic = recoveryCodes.map((value: string) => createHmac("sha256", "rayomand-recovery").update(value).digest("hex"));
    assert.notDeepEqual(capturedHashes, legacyStatic);
  });
});

test("verifySecondFactor returns false when atomic conditional consumption reports zero changes", async () => {
  const key = "a".repeat(64);
  const recoveryCode = "ABCD-EF01-2345-6789";
  const originalHashes = JSON.stringify([recoveryHash(recoveryCode, key)]);
  let recoverySql = "";
  let recoveryParams: any[] = [];
  const recoveryDb = {
    async one() {
      return {
        secret_enc: "unused",
        recovery_hashes: originalHashes,
        enabled_at: FIXED_NOW,
        last_used_at: null,
        method: "totp",
      };
    },
    async execute(sql: string, ...params: any[]) {
      recoverySql = sql;
      recoveryParams = params;
      return { changes: 0 };
    },
  };
  const recoveryMod = loadModule(recoveryDb);
  await withEnv({ TWO_FACTOR_KEY: key }, async () => {
    assert.equal(await recoveryMod.verifySecondFactor(1, recoveryCode), false);
  });
  assert.match(recoverySql, /AND recovery_hashes=\$4/);
  assert.equal(recoveryParams[3], originalHashes);

  let totpSql = "";
  const totpDb = {
    async one() {
      return {
        secret_enc: sealEnvelope("JBSWY3DPEHPK3PXP", key),
        recovery_hashes: "[]",
        enabled_at: FIXED_NOW,
        last_used_at: null,
        method: "totp",
      };
    },
    async execute(sql: string) {
      totpSql = sql;
      return { changes: 0 };
    },
  };
  const totpMod = loadModule(totpDb);
  await withEnv({ TWO_FACTOR_KEY: key }, async () => {
    const code = totpMod.currentTotpCode("JBSWY3DPEHPK3PXP");
    assert.equal(await totpMod.verifySecondFactor(1, code), false);
  });
  assert.match(totpSql, /last_used_at IS NOT DISTINCT FROM \$3::text/);
});

test("two-factor source has constant-time recovery comparison with no legacy literal or SESSION_SECRET fallback", () => {
  const source = readFileSync(new URL("../lib/security/two-factor.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /indexOf\(/);
  assert.doesNotMatch(source, /stored\.indexOf/);
  assert.doesNotMatch(source, /rayomand-recovery/);
  assert.doesNotMatch(source, /SESSION_SECRET/);
  assert.match(source, /timingSafeEqual\(digestBuf, candidate\)/);
});
