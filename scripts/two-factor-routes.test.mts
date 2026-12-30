import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const nativeRequire = createRequire(import.meta.url);
const UNAVAILABLE_MESSAGE = "Two-factor authentication is unavailable because the server is not configured.";
const PERSIAN_UNAVAILABLE_MESSAGE = "تنظیمات امنیتی سرور برای ورود دومرحله‌ای کامل نیست.";
const RECOVERY_CODE = "ABCD-EF12";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

function loadModule(path: string, mocks: Record<string, unknown>): any {
  const filename = fileURLToPath(new URL(path, import.meta.url));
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
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    if (id.startsWith("node:")) return nativeRequire(id);
    throw new Error(`Unmocked import ${id} in ${path}`);
  };
  new Function("require", "module", "exports", "__filename", "__dirname", compiled)(
    localRequire, module, module.exports, filename, dirname(filename),
  );
  return module.exports;
}

// Load the real two-factor module with only its dependencies stubbed, so the
// routes are tested against the actual exported error class and message.
function loadTwoFactorExports(): any {
  const db = {
    async one() { throw new Error("db.one must not run"); },
    async execute() { throw new Error("db.execute must not run"); },
  };
  return loadModule("../lib/security/two-factor.ts", {
    "../db": { getDb: () => db, now: () => "2026-01-01T00:00:00.000Z" },
    "../sms/phone": { maskPhone: (value: string) => `masked:${value}`, parsePhone: (value: string) => ({ ok: true, e164: value }) },
    "../sms/hub-config": { loadSmsHubConfig: async () => ({ enabled: true, purposes: { two_factor: { enabled: true } }, defaultCountryCode: "US" }) },
    "../sms/config": { loadSmsProviderConfig: async () => ({ defaultCountryCode: "US" }) },
    "../sms/hub": {
      issueInternalSms2faChallenge: async () => ({ ok: true, challengeToken: "challenge", maskedPhone: "masked", expiresInSeconds: 60 }),
      verifyInternalSms2faChallenge: async () => ({ ok: false, code: "unused" }),
    },
  });
}

const twoFactor = loadTwoFactorExports();
const TwoFactorConfigError = twoFactor.TwoFactorConfigError;
const TWO_FACTOR_UNAVAILABLE_MESSAGE = twoFactor.TWO_FACTOR_UNAVAILABLE_MESSAGE;

function configError(): Error {
  return new TwoFactorConfigError("TWO_FACTOR_KEY must be set to at least 32 bytes. Generate one with: openssl rand -hex 32");
}

function apiMocks() {
  return {
    ok: (data: any, status = 200) => Response.json(data, { status }),
    fail: (message: string, status = 400) => Response.json({ error: message, message_key: message, code: status }, { status }),
    readBody: async (req: Request) => {
      try { return await req.json(); } catch { return {}; }
    },
  };
}

function accessApiMocks() {
  return {
    accessOk: (message: string | null = null, data: Record<string, any> = {}, extra: Record<string, any> = {}) =>
      Response.json({ success: true, message, data: { ...data, ...extra } }, { status: 200 }),
    accessFail: (message: string, data: Record<string, any> = {}, status = 400) =>
      Response.json({ success: false, message, message_key: message, data }, { status }),
    guardAnonymous: async () => null,
  };
}

function jsonRequest(path: string, method: string, body?: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function twoFactorMocks(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ACTIVE_FACTOR_CONFLICT_MESSAGE: twoFactor.ACTIVE_FACTOR_CONFLICT_MESSAGE,
    TwoFactorConfigError,
    TWO_FACTOR_UNAVAILABLE_MESSAGE,
    disableTwoFactor: async () => {},
    enableSmsTwoFactor: async () => ({ recoveryCodes: ["CODE-0000"] }),
    enableTotp: async () => ({ recoveryCodes: ["CODE-0000"] }),
    enrollSmsTwoFactor: async () => ({ ok: true, challengeToken: "challenge", maskedPhone: "masked", expiresInSeconds: 60 }),
    enrollTotpSecret: async () => "otpauth://totp/test",
    generateTotpSecret: () => "JBSWY3DPEHPK3PXP",
    getSmsTwoFactorPhone: async () => "+15551234567",
    requiresSecondFactor: () => true,
    twoFactorStatus: async () => ({ enabled: false, method: "totp", hasPasskeys: false, recoveryCodesLeft: 0, enrolledAt: null }),
    verifySecondFactor: async () => true,
    ...overrides,
  };
}

async function captureConsoleError<T>(run: (logs: string[]) => Promise<T>): Promise<T> {
  const original = console.error;
  const logs: string[] = [];
  console.error = (...args: unknown[]) => { logs.push(args.map((arg) => String(arg)).join(" ")); };
  try {
    return await run(logs);
  } finally {
    console.error = original;
  }
}

async function expectSafe503(response: Response, message: string, logs: string[]): Promise<any> {
  assert.equal(response.status, 503);
  const body = await response.json();
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes("TWO_FACTOR_KEY"), false);
  assert.equal(serialized.includes("SESSION_SECRET"), false);
  assert.equal(serialized.includes("openssl"), false);
  assert.equal(body.error ?? body.message, message);
  assert.equal(body.message_key, message);
  assert.ok(logs.length > 0, "configuration error must be logged server-side");
  return body;
}

function loadSecurity2faRoute(overrides: Record<string, unknown> = {}) {
  const audits: any[] = [];
  const user = { id: 7, username: "admin", role: "administrator" };
  const route = loadModule("../app/api/security/2fa/route.ts", {
    "@/lib/api": apiMocks(),
    "@/lib/auth": { currentUser: async () => user },
    "@/lib/db": { getDb: () => ({ one: async () => ({ password_hash: "scrypt$hash" }) }) },
    "@/lib/options": { getSettings: async () => ({ site_title: "Test" }) },
    "@/lib/password": { verifyPassword: () => true },
    "@/lib/access/messages": { hasPasswordMarker: () => true },
    "@/lib/access/users": { getMobile: async () => "+15551234567" },
    "@/lib/access/ip": {
      getClientDeviceToken: async () => null,
      getClientIp: async () => "127.0.0.1",
      hashClientToken: async () => "hash",
    },
    "@/lib/security/audit-log": { recordRequestAudit: async (...args: any[]) => { audits.push(args); } },
    "@/lib/security/two-factor": twoFactorMocks(overrides),
  });
  return { route, audits };
}

test("two-factor exports the config error and client-safe unavailable message", () => {
  assert.equal(typeof TwoFactorConfigError, "function");
  assert.equal(TWO_FACTOR_UNAVAILABLE_MESSAGE, UNAVAILABLE_MESSAGE);
  const error = configError();
  assert.equal(error instanceof TwoFactorConfigError, true);
  assert.equal(error.name, "TwoFactorConfigError");
});

test("security 2fa route returns safe 503 for config errors on GET, POST and PUT", async () => {
  await captureConsoleError(async (logs) => {
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ twoFactorStatus: async () => { throw configError(); } });
      await expectSafe503(await route.GET(), UNAVAILABLE_MESSAGE, logs);
    }
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ twoFactorStatus: async () => { throw configError(); } });
      const res = await route.POST(jsonRequest("/api/security/2fa", "POST", { action: "enroll", method: "sms", phone: "+15551234567" }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    }
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ enrollSmsTwoFactor: async () => { throw configError(); } });
      const res = await route.POST(jsonRequest("/api/security/2fa", "POST", { action: "enroll", method: "sms", phone: "+15551234567" }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    }
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ twoFactorStatus: async () => { throw configError(); } });
      const res = await route.POST(jsonRequest("/api/security/2fa", "POST", { action: "enroll", method: "totp" }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    }
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ enrollTotpSecret: async () => { throw configError(); } });
      const res = await route.POST(jsonRequest("/api/security/2fa", "POST", { action: "enroll", method: "totp" }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    }
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ enableTotp: async () => { throw configError(); } });
      const res = await route.PUT(jsonRequest("/api/security/2fa", "PUT", { code: "123456", method: "totp" }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    }
    {
      logs.length = 0;
      const { route } = loadSecurity2faRoute({ enableSmsTwoFactor: async () => { throw configError(); } });
      const res = await route.PUT(jsonRequest("/api/security/2fa", "PUT", { code: "123456", method: "sms", challenge_token: "challenge" }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    }
  });
});

test("security 2fa PUT keeps 400 for non-config errors", async () => {
  const { route } = loadSecurity2faRoute({ enableTotp: async () => { throw new Error("That code is not valid."); } });
  const res = await route.PUT(jsonRequest("/api/security/2fa", "PUT", { code: "000000", method: "totp" }));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "That code is not valid.");
});

function loadLoginRoute(overrides: Record<string, unknown> = {}) {
  const audits: any[] = [];
  const calls = { createSession: 0, setSessionCookie: 0 };
  const user = { id: 3, username: "alice", role: "customer" };
  const route = loadModule("../app/api/auth/login/route.ts", {
    "@/lib/auth": {
      authenticate: async () => user,
      createSession: async () => { calls.createSession += 1; return "session-token"; },
      setSessionCookie: () => { calls.setSessionCookie += 1; },
    },
    "@/lib/api": apiMocks(),
    "@/lib/security/two-factor": twoFactorMocks(overrides),
    "@/lib/sms/hub": {
      issueInternalSms2faChallenge: async () => ({ ok: true, challengeToken: "challenge", maskedPhone: "masked", expiresInSeconds: 60 }),
    },
    "@/lib/access/ip": {
      getClientDeviceToken: async () => null,
      getClientIp: async () => "127.0.0.1",
      hashClientToken: async () => "hash",
    },
    "@/lib/access/number": { toEnglishDigits: (value: string) => value },
    "@/lib/security/audit-log": { recordRequestAudit: async (...args: any[]) => { audits.push(args); } },
  });
  return { route, audits, calls };
}

test("auth login returns safe 503 and audits when 2FA configuration is unavailable", async () => {
  await captureConsoleError(async (logs) => {
    const cases: Array<{ name: string; overrides: Record<string, unknown>; body: Record<string, unknown> }> = [
      { name: "twoFactorStatus", overrides: { twoFactorStatus: async () => { throw configError(); } }, body: {} },
      {
        name: "getSmsTwoFactorPhone",
        overrides: {
          twoFactorStatus: async () => ({ enabled: true, method: "sms" }),
          getSmsTwoFactorPhone: async () => { throw configError(); },
        },
        body: {},
      },
      {
        name: "verifySecondFactor",
        overrides: {
          twoFactorStatus: async () => ({ enabled: true, method: "totp" }),
          verifySecondFactor: async () => { throw configError(); },
        },
        body: { second_factor: "123456" },
      },
    ];

    for (const item of cases) {
      logs.length = 0;
      const { route, audits, calls } = loadLoginRoute(item.overrides);
      const res = await route.POST(jsonRequest("/api/auth/login", "POST", { username: "alice", password: "secret", ...item.body }));
      await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
      assert.equal(calls.createSession, 0, item.name);
      assert.equal(calls.setSessionCookie, 0, item.name);
      const auditText = JSON.stringify(audits);
      assert.match(auditText, /two_factor_misconfigured/, item.name);
      assert.equal(auditText.includes("TWO_FACTOR_KEY"), false, item.name);
      assert.equal(auditText.includes("SESSION_SECRET"), false, item.name);
      assert.equal(auditText.includes("openssl"), false, item.name);
    }
  });
});

test("auth login rethrows non-config errors instead of masking them", async () => {
  const { route, calls } = loadLoginRoute({ twoFactorStatus: async () => { throw new Error("database unavailable"); } });
  await assert.rejects(
    () => route.POST(jsonRequest("/api/auth/login", "POST", { username: "alice", password: "secret" })),
    /database unavailable/,
  );
  assert.equal(calls.createSession, 0);
});

function loadVerifyRoute(overrides: Record<string, unknown> = {}) {
  const audits: any[] = [];
  const calls = { createSession: 0, setSessionCookie: 0, getUser: 0 };
  const expires = new Date(Date.now() + 60_000).toISOString();
  const db = {
    async one(sql: string) {
      if (sql.includes("SELECT challenge,user_id")) {
        return { challenge: "x", user_id: 5, kind: "sms_login:42", expires_at: expires, consumed_at: null };
      }
      if (sql.includes("SELECT * FROM access_otp")) {
        return { scope: "2fa:login", type: "two_factor", user_id: 5, verified_at: null, expires_at: expires, client_hash: null, ip_address: null, attempts: 0 };
      }
      throw new Error(`unexpected db.one SQL: ${sql}`);
    },
    async execute() { return { changes: 1 }; },
  };
  const route = loadModule("../app/api/auth/2fa/verify/route.ts", {
    "@/lib/api": apiMocks(),
    "@/lib/auth": {
      createSession: async () => { calls.createSession += 1; return "session-token"; },
      setSessionCookie: () => { calls.setSessionCookie += 1; },
    },
    "@/lib/db": {
      getDb: () => db,
      now: () => "2026-01-01T00:00:00.000Z",
      withTransaction: async (work: () => Promise<any>) => work(),
    },
    "@/lib/access/users": {
      getUser: async () => { calls.getUser += 1; return { id: 5, username: "alice" }; },
    },
    "@/lib/access/number": { toEnglishDigits: (value: string) => value },
    "@/lib/access/ip": {
      getClientDeviceToken: async () => null,
      getClientIp: async () => "127.0.0.1",
      hashClientToken: async () => "hash",
    },
    "@/lib/security/audit-log": { recordRequestAudit: async (...args: any[]) => { audits.push(args); } },
    "@/lib/security/two-factor": twoFactorMocks(overrides),
    "@/lib/sms/hub": { verifyInternalSms2faChallenge: async () => ({ ok: false, code: "unused" }) },
    "@/lib/sms/hub-config": { loadSmsHubConfig: async () => ({ otp: { maxAttempts: 5 } }) },
  });
  return { route, audits, calls };
}

test("auth 2fa verify returns safe 503 for config errors during recovery verification", async () => {
  await captureConsoleError(async (logs) => {
    const { route, audits, calls } = loadVerifyRoute({ verifySecondFactor: async () => { throw configError(); } });
    const res = await route.POST(jsonRequest("/api/auth/2fa/verify", "POST", { challenge_token: "tok", code: RECOVERY_CODE }));
    await expectSafe503(res, UNAVAILABLE_MESSAGE, logs);
    assert.equal(calls.createSession, 0);
    assert.equal(calls.setSessionCookie, 0);
    assert.equal(calls.getUser, 0);
    const auditText = JSON.stringify(audits);
    assert.match(auditText, /"method":"2fa_recovery"/);
    assert.match(auditText, /two_factor_misconfigured/);
    assert.equal(auditText.includes("TWO_FACTOR_KEY"), false);
    assert.equal(auditText.includes("openssl"), false);
  });
});

test("auth 2fa verify keeps 400 for plain non-config recovery errors", async () => {
  const { route, audits, calls } = loadVerifyRoute({
    verifySecondFactor: async () => { throw new Error("Two-factor authentication is not enabled."); },
  });
  const res = await route.POST(jsonRequest("/api/auth/2fa/verify", "POST", { challenge_token: "tok", code: RECOVERY_CODE }));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "That code is not valid.");
  assert.equal(calls.createSession, 0);
  assert.equal(calls.setSessionCookie, 0);
  assert.match(JSON.stringify(audits), /"reason":"rejected"/);
});

function loadPasswordRoute(overrides: Record<string, unknown> = {}) {
  const audits: any[] = [];
  const calls = { loginUser: 0, setSessionCookie: 0 };
  class Identifier {
    private readonly value: string;
    constructor(value: string) { this.value = value; }
    isValid() { return true; }
    getValue() { return this.value; }
  }
  const route = loadModule("../app/api/access/login/password/route.ts", {
    "@/lib/api": apiMocks(),
    "@/lib/auth": { setSessionCookie: () => { calls.setSessionCookie += 1; } },
    "@/lib/security/audit-log": { recordRequestAudit: async (...args: any[]) => { audits.push(args); } },
    "@/lib/security/two-factor": twoFactorMocks(overrides),
    "@/lib/sms/hub": {
      issueInternalSms2faChallenge: async () => ({ ok: true, challengeToken: "challenge", maskedPhone: "masked", expiresInSeconds: 60 }),
    },
    "@/lib/access/ip": {
      getClientDeviceToken: async () => null,
      getClientIp: async () => "127.0.0.1",
      hashClientToken: async () => "hash",
    },
    "@/lib/access/number": { toEnglishDigits: (value: string) => value },
    "@/lib/access/api": accessApiMocks(),
    "@/lib/access/identifier": { Identifier },
    "@/lib/access/firewall": { isBlocked: async () => false },
    "@/lib/access/users": {
      matchIdentifier: async () => ({ id: 8, username: "bob" }),
      getWithHashById: async () => ({ password_hash: "scrypt$hash" }),
      loginUser: async () => { calls.loginUser += 1; return "access-token"; },
    },
    "@/lib/access/messages": { hasPasswordMarker: () => true },
    "@/lib/password": { verifyPassword: () => true },
  });
  return { route, audits, calls };
}

test("access password login returns safe 503 in accessFail envelope when config is unavailable", async () => {
  await captureConsoleError(async (logs) => {
    const cases: Array<Record<string, unknown>> = [
      { twoFactorStatus: async () => { throw configError(); } },
      {
        twoFactorStatus: async () => ({ enabled: true, method: "totp" }),
        verifySecondFactor: async () => { throw configError(); },
      },
    ];

    for (const overrides of cases) {
      logs.length = 0;
      const { route, audits, calls } = loadPasswordRoute(overrides);
      const res = await route.POST(jsonRequest("/api/access/login/password", "POST", { identifier: "bob@example.com", password: "secret", second_factor: "123456" }));
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.success, false);
      assert.equal(body.message, PERSIAN_UNAVAILABLE_MESSAGE);
      assert.equal(body.message_key, PERSIAN_UNAVAILABLE_MESSAGE);
      const serialized = JSON.stringify(body);
      assert.equal(serialized.includes("TWO_FACTOR_KEY"), false);
      assert.equal(serialized.includes("SESSION_SECRET"), false);
      assert.equal(serialized.includes("openssl"), false);
      assert.ok(logs.length > 0, "configuration error must be logged server-side");
      assert.equal(calls.loginUser, 0);
      assert.equal(calls.setSessionCookie, 0);
      assert.match(JSON.stringify(audits), /two_factor_misconfigured/);
    }
  });
});

function loadMobileRoute(overrides: Record<string, unknown> = {}) {
  const calls = { setUserMobile: 0, updateUserMobileUsername: 0 };
  class Identifier {
    private readonly value: string;
    constructor(value: string) { this.value = value; }
    isMobile() { return true; }
    getValue() { return this.value; }
  }
  const route = loadModule("../app/api/access/account/mobile/route.ts", {
    "@/lib/api": apiMocks(),
    "@/lib/auth": { currentUser: async () => ({ id: 9, username: "carol", role: "customer" }) },
    "@/lib/db": { getDb: () => ({ one: async () => ({ password_hash: "scrypt$hash" }) }) },
    "@/lib/password": { verifyPassword: () => true },
    "@/lib/access/api": accessApiMocks(),
    "@/lib/access/identifier": { Identifier },
    "@/lib/access/firewall": { isBlocked: async () => false },
    "@/lib/access/messages": { hasPasswordMarker: () => false },
    "@/lib/access/users": {
      getByMobile: async () => null,
      setUserMobile: async () => { calls.setUserMobile += 1; },
      getMobile: async () => "+15550000000",
      updateUserMobileUsername: async () => { calls.updateUserMobileUsername += 1; },
    },
    "@/lib/security/two-factor": twoFactorMocks(overrides),
  });
  return { route, calls };
}

test("access mobile route returns safe 503 in accessFail envelope when config is unavailable", async () => {
  await captureConsoleError(async (logs) => {
    const { route, calls } = loadMobileRoute({ twoFactorStatus: async () => { throw configError(); } });
    const res = await route.POST(jsonRequest("/api/access/account/mobile", "POST", { mobile: "+15551234567" }));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.message, PERSIAN_UNAVAILABLE_MESSAGE);
    assert.equal(body.message_key, PERSIAN_UNAVAILABLE_MESSAGE);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("TWO_FACTOR_KEY"), false);
    assert.equal(serialized.includes("SESSION_SECRET"), false);
    assert.equal(serialized.includes("openssl"), false);
    assert.ok(logs.length > 0, "configuration error must be logged server-side");
    assert.equal(calls.setUserMobile, 0);
    assert.equal(calls.updateUserMobileUsername, 0);
  });
});

test("deployment docs describe TWO_FACTOR_KEY and optional CSRF-only SESSION_SECRET", () => {
  for (const path of ["../README.md", "../DEPLOY.md", "../FRONTEND-INTEGRATION.md"]) {
    const text = source(path);
    assert.match(text, /TWO_FACTOR_KEY/, path);
    assert.match(text, /SESSION_SECRET/, path);
    assert.doesNotMatch(text, /exactly three|only these three|only the three/i, path);
    assert.doesNotMatch(text, /دقیقاً سه|فقط سه/, path);
    const sessionLines = text.split(/\r?\n/).filter((line) => line.includes("SESSION_SECRET"));
    assert.ok(sessionLines.some((line) => /optional|اختیاری/i.test(line)), `${path} must describe SESSION_SECRET as optional`);
    assert.ok(sessionLines.some((line) => /CSRF/i.test(line)), `${path} must describe SESSION_SECRET as CSRF-only`);
  }
  const readme = source("../README.md");
  assert.match(readme, /TWO_FACTOR_KEY[\s\S]*openssl rand -hex 32/);
});
