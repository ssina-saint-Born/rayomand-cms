import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scryptSync, randomBytes } from "node:crypto";

const envText = readFileSync(new URL("../.env", import.meta.url), "utf8");
const line = envText.split(/\r?\n/).find((row) => row.startsWith("DATABASE_URL=")) || "";
const url = line.slice("DATABASE_URL=".length).trim().replace(/^"|"$/g, "");
process.env.DATABASE_URL = url;
const { getDb, now, closeDb } = await import("../lib/db.ts");

const BASE = process.env.LEARNING_BASE || "http://127.0.0.1:3210";
const suffix = Date.now().toString().slice(-8);
const adminName = `lmsadmin-${suffix}`;
const adminPass = `Pass!${suffix}aA`;
const salt = randomBytes(16).toString("hex");
const hash = `${salt}:${scryptSync(adminPass, salt, 64).toString("hex")}`;
const db = getDb();
let cookie = "";
let courseId = 0;

async function call(path: string, opts: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json", Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: "manual",
  });
  for (const c of (res.headers as any).getSetCookie?.() || []) {
    const pair = c.split(";")[0];
    if (pair.startsWith("rm_session=")) cookie = pair;
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text };
}

try {
  await db.execute("INSERT INTO users (username,email,password_hash,display_name,role,created_at) VALUES ($1,$2,$3,$4,'administrator',$5)", adminName, `${adminName}@example.test`, hash, "Learning Admin", now());
  let r = await call("/api/access/login/password", { method: "POST", body: { identifier: adminName, password: adminPass } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.success, true, r.text);
  assert.ok(cookie.startsWith("rm_session="), "session cookie missing");

  r = await call("/api/learning/addons", { method: "POST", body: { action: "save-settings", settings: { enabled: true, enableCertificates: true } } });
  assert.equal(r.status, 200, r.text);

  r = await call("/api/learning/courses", { method: "POST", body: { action: "save-course", title: `HTTP Course ${suffix}`, slug: `http-course-${suffix}`, status: "published", price: 25, passingGrade: 60 } });
  assert.equal(r.status, 201, r.text);
  courseId = Number(r.json.id);

  r = await call("/api/learning/courses", { method: "POST", body: { action: "save-section", courseId, title: "Section", position: 1 } });
  assert.equal(r.status, 200, r.text);
  const sectionId = Number(r.json.id);
  r = await call("/api/learning/courses", { method: "POST", body: { action: "save-lesson", courseId, sectionId, title: "Lesson", slug: `http-lesson-${suffix}`, content: "Body", position: 1 } });
  assert.equal(r.status, 200, r.text);
  const lessonId = Number(r.json.id);

  r = await call(`/api/learning/courses?id=${courseId}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.course.title, `HTTP Course ${suffix}`);
  assert.equal(r.json.curriculum.sections[0].items.length, 1);

  r = await call("/api/learning/courses", { method: "POST", body: { action: "save-course", title: "Unauth", slug: `unauth-${suffix}` } });
  r = await fetch(`${BASE}/api/learning/courses`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save-course", title: "Unauth", slug: `unauth-${suffix}` }) });
  assert.equal(r.status, 401, await r.text());

  r = await call("/studio/learning");
  assert.equal(r.status, 200, r.text);
  assert.ok(r.text.includes("courses"), "studio learning tabs missing");

  r = await call("/learn");
  assert.equal(r.status, 200, r.text);
  assert.ok(r.text.includes("Learning"), "catalog page missing heading");
  r = await call(`/learn/http-course-${suffix}`);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.text.includes("Lesson"), "course page missing lesson");

  console.log("learning HTTP smoke passed");
} finally {
  if (courseId) {
    await call("/api/learning/courses", { method: "POST", body: { action: "delete-course", id: courseId } }).catch(() => undefined);
    await db.execute("DELETE FROM ry_learning_courses WHERE id=$1", courseId).catch(() => undefined);
  }
  await db.execute("DELETE FROM users WHERE username=$1", adminName).catch(() => undefined);
  await closeDb();
}
