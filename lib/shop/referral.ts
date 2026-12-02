import { getDb, now } from "../db";

// Referral program: every user has a stable code; new sign-ups carrying ?ref=<code>
// are attributed once, in the same transaction as account creation. Codes use a
// Crockford-ish alphabet that avoids 0/O/1/I so they are easy to read aloud.

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newReferralCode(): string {
    let out = "";
    for (let i = 0; i < 8; i++) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    return out;
}

export async function getOrCreateReferralCode(userId: number): Promise<string> {
    const db = getDb();
    const existing = await db.one("SELECT code FROM referral_codes WHERE user_id=$1", userId);
    if (existing) return existing.code;
    // Race-safe: insert a fresh code; on conflict (another request won) re-read.
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = newReferralCode();
        try {
            await db.execute(
                "INSERT INTO referral_codes (code,user_id,created_at) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO NOTHING",
                code, userId, now(),
            );
        }
        catch {
            // Collision on the primary code key; try another.
        }
        const row = await db.one("SELECT code FROM referral_codes WHERE user_id=$1", userId);
        if (row) return row.code;
    }
    throw new Error("Could not allocate a referral code.");
}

export async function getReferralSummary(userId: number): Promise<{ code: string; url: string; attributed_signups: number }> {
    const code = await getOrCreateReferralCode(userId);
    const origin = (process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/+$/, "");
    const signups = Number(((await getDb().one(
        "SELECT COUNT(*)::int AS n FROM referral_attributions WHERE referrer_user_id=$1", userId,
    )) as any)?.n || 0);
    return {
        code,
        url: `${origin}/auth/sign-in?ref=${encodeURIComponent(code)}`,
        attributed_signups: signups,
    };
}

// Called from the register route inside the same transaction that creates the
// user. Unknown, self, or duplicate codes are ignored silently. The caller
// emits the referrer notification after the registration transaction commits.
export async function attributeReferral(code: string, newUserId: number, source = ""): Promise<number | null> {
    const clean = String(code || "").trim();
    if (!clean) return null;
    const db = getDb();
    const owner = await db.one("SELECT user_id FROM referral_codes WHERE code=$1", clean);
    if (!owner) return null;
    const referrerId = Number(owner.user_id);
    if (referrerId === newUserId) return null;
    const inserted = await db.one(
        `INSERT INTO referral_attributions (code,referrer_user_id,referred_user_id,source,created_at)
         SELECT $1,user_id,$2,$3,$4 FROM referral_codes
         WHERE code=$1 AND user_id<>$2
         ON CONFLICT (referred_user_id) DO NOTHING
         RETURNING referrer_user_id`,
        clean, newUserId, source, now(),
    );
    if (!inserted) return null;
    return referrerId;
}

export async function listReferrals(q: { page?: number; perPage?: number } = {}) {
    const db = getDb();
    const total = Number(((await db.one("SELECT COUNT(*)::int AS n FROM referral_attributions")) as any)?.n || 0);
    const perPage = Math.min(Number(q.perPage) || 20, 100);
    const page = Math.max(Number(q.page) || 1, 1);
    const rows = await db.many(
        `SELECT a.*, u.display_name AS referrer_name, u.username AS referrer_username,
                rc.code AS referrer_code
         FROM referral_attributions a
         LEFT JOIN users u ON u.id=a.referrer_user_id
         LEFT JOIN referral_codes rc ON rc.user_id=a.referrer_user_id
         ORDER BY a.id DESC LIMIT $1 OFFSET $2`,
        perPage, (page - 1) * perPage,
    );
    // Leaderboard aggregate.
    const board = await db.many(
        `SELECT a.referrer_user_id AS user_id, u.display_name, u.username, u.created_at AS joined, rc.code,
                COUNT(*)::int AS signups
         FROM referral_attributions a
         LEFT JOIN users u ON u.id=a.referrer_user_id
         LEFT JOIN referral_codes rc ON rc.user_id=a.referrer_user_id
         GROUP BY a.referrer_user_id, u.display_name, u.username, u.created_at, rc.code
         ORDER BY signups DESC, user_id ASC LIMIT 50`,
    );
    return {
        items: rows.map((r: any) => ({
            id: Number(r.id), code: r.code, referrer_user_id: Number(r.referrer_user_id),
            referrer_name: r.referrer_name || r.referrer_username || "", referred_user_id: Number(r.referred_user_id),
            source: r.source, created_at: r.created_at,
        })),
        leaderboard: board.map((b: any) => ({
            user_id: Number(b.user_id), name: b.display_name || b.username || "", code: b.code || "",
            signups: Number(b.signups), joined: b.joined,
        })),
        total, pages: Math.max(1, Math.ceil(total / perPage)),
    };
}
