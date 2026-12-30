import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getDb } from "./db";
import { hashPassword, verifyPassword } from "./password";

const WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 8;

function passwordSecret(): string {
  const secret = (process.env.MAIL_SESSION_SECRET || process.env.DATABASE_URL || "").trim();
  if (!secret) {
    throw new Error("Post password secret is not configured: set MAIL_SESSION_SECRET or DATABASE_URL.");
  }
  return secret;
}

export const SQL_NOT_PASSWORD_PROTECTED_POST = "NOT EXISTS (SELECT 1 FROM post_password_protection pp WHERE pp.post_id = p.id AND pp.password_version > 0 AND pp.password_hash IS NOT NULL AND pp.password_hash <> '')";

export interface ContentPasswordState {
  protected: boolean;
  unlocked: boolean;
  version: number;
  clientHash: string;
}

function clientHash(ip: string, userAgent: string): string {
  const secret = passwordSecret();
  return createHmac("sha256", secret).update(`${ip}|${userAgent}`).digest("hex");
}

export function contentPasswordCookie(version: number): string {
  return `ry_unlock_${version}`;
}

function cookieValue(version: number): string {
  const secret = passwordSecret();
  return createHmac("sha256", secret).update(`content:${version}`).digest("hex");
}

function cookieMatches(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== "string") return false;
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export async function isContentProtected(postId: number): Promise<boolean> {
  const row = await getDb().one("SELECT 1 FROM post_password_protection WHERE post_id=$1", postId);
  return !!row;
}

export async function getProtectedPostIds(postIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(postIds.map((id) => Number(id)).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return new Set<number>();
  const rows = await getDb().many(
    "SELECT post_id FROM post_password_protection WHERE post_id = ANY($1::int[]) AND password_version > 0 AND password_hash IS NOT NULL AND password_hash <> ''",
    ids,
  );
  return new Set<number>((rows as Array<{ post_id: number | string }>).map((row) => Number(row.post_id)));
}

export async function getContentPasswordState(postId: number, req?: Request): Promise<ContentPasswordState> {
  const row = await getDb().one("SELECT password_hash,password_version FROM post_password_protection WHERE post_id=$1", postId);
  const version = Number(row?.password_version || 0);
  if (!version || !row?.password_hash) return { protected: false, unlocked: true, version, clientHash: "" };
  const ip = req?.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req?.headers.get("x-real-ip") || "local";
  const agent = req?.headers.get("user-agent") || "";
  const hash = clientHash(ip, agent);
  const jar = cookies();
  const unlocked = cookieMatches(jar.get(contentPasswordCookie(version))?.value, cookieValue(version));
  return { protected: true, unlocked, version, clientHash: hash };
}

export async function setContentPassword(postId: number, password: string): Promise<void> {
  const current = await getDb().one("SELECT password_version FROM post_password_protection WHERE post_id=$1", postId);
  const version = Number(current?.password_version || 0) + 1;
  await getDb().execute(
    `INSERT INTO post_password_protection (post_id,password_hash,password_version,updated_at) VALUES ($1,$2,$3,now()::text)
     ON CONFLICT (post_id) DO UPDATE SET password_hash=EXCLUDED.password_hash,password_version=EXCLUDED.password_version,updated_at=EXCLUDED.updated_at`,
    postId, hashPassword(password), version,
  );
}

export async function clearContentPassword(postId: number): Promise<void> {
  await getDb().execute("DELETE FROM post_password_protection WHERE post_id=$1", postId);
}

export async function unlockContentPassword(postId: number, password: string, state: ContentPasswordState): Promise<boolean> {
  if (!state.protected) return true;
  const windowStart = new Date(Date.now() - WINDOW_MS).toISOString();
  await getDb().execute("DELETE FROM post_password_attempts WHERE window_started_at<$1", windowStart);
  const attempt = await getDb().one(
    "SELECT attempts FROM post_password_attempts WHERE post_id=$1 AND client_hash=$2",
    postId, state.clientHash,
  );
  if (Number(attempt?.attempts || 0) >= MAX_ATTEMPTS) return false;
  const row = await getDb().one("SELECT password_hash FROM post_password_protection WHERE post_id=$1", postId);
  const valid = !!row?.password_hash && verifyPassword(password, row.password_hash);
  if (valid) {
    await getDb().execute("DELETE FROM post_password_attempts WHERE post_id=$1 AND client_hash=$2", postId, state.clientHash);
    return true;
  }
  await getDb().execute(
    `INSERT INTO post_password_attempts (post_id,client_hash,window_started_at,attempts,updated_at)
     VALUES ($1,$2,now()::text,1,now()::text)
     ON CONFLICT (post_id,client_hash) DO UPDATE SET attempts=post_password_attempts.attempts+1,updated_at=EXCLUDED.updated_at`,
    postId, state.clientHash,
  );
  return false;
}

export function grantContentUnlock(version: number): void {
  cookies().set(contentPasswordCookie(version), cookieValue(version), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}
