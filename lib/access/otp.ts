import { randomInt } from "node:crypto";
import { getDb, now, withTransaction } from "../db";
import { getClientDeviceToken, getClientIp, hashClientToken } from "./ip";
import { jwtDecode, jwtEncode } from "./jwt";
import { hashPassword, verifyPassword } from "../password";
import { Identifier } from "./identifier";
import { Mobile } from "./mobile";
import { block as firewallBlock } from "./firewall";
import { sendOtp } from "./channels";
import { getOrCreateByMobile, getUser, updateUserMobileUsername } from "./users";
import { getAccessOption } from "./settings";

export const OTP_TYPE_LOGIN = "login";
export const OTP_TYPE_REGISTER = "register";
export const OTP_TYPE_FORGET = "forget";
const OTP_TYPES = [OTP_TYPE_LOGIN, OTP_TYPE_REGISTER, OTP_TYPE_FORGET];

export interface OtpRow {
    id: number;
    user_id: number | null;
    identifier: string;
    code: string;
    ip_address: string | null;
    attempts: number;
    type: string;
    channels: string;
    expires_at: string;
    verified_at: string | null;
    created_at: string;
    client_hash: string;
    scope: string;
}

function minutesFromNow(min: number): string {
    return new Date(Date.now() + min * 60000).toISOString();
}

function successfulChannels(value: string): string[] {
    try {
        const parsed = JSON.parse(value || "{}");
        return Object.entries(parsed).filter(([, sent]) => sent === true).map(([channel]) => channel);
    } catch {
        return [];
    }
}

export async function generateCode(): Promise<number> {
    // Step 2B — clamp strictly to 6..8 digits (floor and ceiling), matching
    // the hub OTP bounds and the 6..8 verification regexes.
    const raw = Number(await getAccessOption("advanced.code_length", 6));
    const len = Math.min(8, Math.max(6, Number.isFinite(raw) ? Math.trunc(raw) : 6));
    const min = Number("1" + "0".repeat(len - 1));
    const max = Number("9".repeat(len));
    return randomInt(min, max + 1);
}

export async function createOtp(identifier: Identifier, channels: string[], type: string, userId: number | null): Promise<[string, string[], boolean]> {
    if (!OTP_TYPES.includes(type)) throw new Error("Invalid OTP scope.");
    const ip = await getClientIp();
    const device = await getClientDeviceToken();
    const clientHash = device ? await hashClientToken(device) : "";
    if (!clientHash) throw new Error("دستگاه شما قابل شناسایی نیست.");
    const db = getDb();
    const identifierValue = identifier.getValue();

    const reservation = await withTransaction(async () => {
        await db.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `otp:identifier:${identifierValue}`);
        await db.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `otp:client:${clientHash}`);
        const current = await db.one(
            "SELECT * FROM access_otp WHERE identifier=$1 AND client_hash=$2 AND scope=$3 AND expires_at>$4 ORDER BY id DESC LIMIT 1",
            identifierValue, clientHash, type, now(),
        ) as OtpRow | undefined;
        if (current) {
            if (current.verified_at) {
                const ttl = Math.max(0, Math.floor((new Date(current.expires_at).getTime() - Date.now()) / 1000));
                return { error: `برای دریافت کد تایید ${ttl} ثانیه دیگر تلاش کنید.` };
            }
            const ttl = Math.max(1, Math.floor((new Date(current.expires_at).getTime() - Date.now()) / 1000));
            return { jwt: await jwtEncode({ otp_id: current.id, otp_type: type }, ttl), sent: successfulChannels(current.channels), created: false };
        }

        const hourAgo = new Date(Date.now() - 3600000).toISOString();
        const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
        const ipHourly = Number((await db.one(
            "SELECT COUNT(*) c FROM access_otp WHERE ip_address=$1 AND COALESCE(NULLIF(created_at,''),expires_at)>=$2",
            ip, hourAgo,
        )).c);
        if (ipHourly >= 8) return { error: "آدرس آی.پی شما مسدود شده است.", block: 60, blockTarget: ip || "" };

        const ipWeekly = Number((await db.one(
            "SELECT COUNT(*) c FROM access_otp WHERE ip_address=$1 AND COALESCE(NULLIF(created_at,''),expires_at)>=$2 AND verified_at IS NULL",
            ip, weekAgo,
        )).c);
        if (ipWeekly >= 12) return { error: "آدرس آی.پی شما مسدود شده است.", block: 24 * 60, blockTarget: ip || "" };

        const idHourly = Number((await db.one(
            "SELECT COUNT(*) c FROM access_otp WHERE identifier=$1 AND COALESCE(NULLIF(created_at,''),expires_at)>=$2",
            identifierValue, hourAgo,
        )).c);
        if (idHourly >= 5) return { error: "ایمیل یا تلفن همراه مسدود شده است.", block: 60, blockTarget: identifierValue };

        const code = await generateCode();
        const channelsObj: Record<string, boolean> = {};
        for (const channel of channels) channelsObj[channel] = false;
        const inserted = await db.execute(
            `INSERT INTO access_otp
                (user_id,identifier,code,ip_address,attempts,type,channels,expires_at,verified_at,created_at,client_hash,scope)
             VALUES ($1,$2,$3,$4,0,$5,$6,$7,NULL,$8,$9,$5) RETURNING id`,
            userId, identifierValue, hashPassword(String(code)), ip, type, JSON.stringify(channelsObj), minutesFromNow(3), now(), clientHash,
        );
        return { id: Number(inserted.id), code, channels: channelsObj, created: true };
    });

    if (reservation.error) {
        if (reservation.block) await firewallBlock(reservation.blockTarget || "", reservation.block);
        throw new Error(reservation.error);
    }
    if (!reservation.created) return [reservation.jwt!, reservation.sent!, false];

    const otpId = reservation.id!;
    try {
        const result = await sendOtp(otpId, identifierValue, reservation.code!, reservation.channels!);
        await db.execute("UPDATE access_otp SET channels=$1 WHERE id=$2", JSON.stringify(result.updated), otpId);
        return [await jwtEncode({ otp_id: otpId, otp_type: type }), result.sent, true];
    } catch (error) {
        await db.execute("DELETE FROM access_otp WHERE id=$1", otpId);
        throw error;
    }
}

export async function verifyOtp(jwt: string, code: string, expectedTypes: string[] = [OTP_TYPE_LOGIN, OTP_TYPE_REGISTER]): Promise<number> {
    let payload: Record<string, any>;
    try {
        payload = await jwtDecode(jwt);
    } catch {
        throw new Error("کد تایید معتبر نمی‌باشد.");
    }
    const otpId = Number(payload.otp_id);
    if (!Number.isSafeInteger(otpId) || otpId <= 0 || typeof payload.otp_type !== "string" || !expectedTypes.includes(payload.otp_type))
        throw new Error("کد تایید معتبر نمی‌باشد.");

    const ip = await getClientIp();
    const device = await getClientDeviceToken();
    const clientHash = device ? await hashClientToken(device) : "";
    const result = await withTransaction(async () => {
        const db = getDb();
        const otp = (await db.one("SELECT * FROM access_otp WHERE id=$1 FOR UPDATE", otpId)) as OtpRow | undefined;
        if (!otp || otp.scope !== payload.otp_type || otp.type !== payload.otp_type || otp.client_hash !== clientHash)
            return { error: "کد تایید معتبر نمی‌باشد." };
        if (new Date(otp.expires_at).getTime() < Date.now() || otp.verified_at || otp.attempts >= 5)
            return { error: "کد تایید معتبر نمی‌باشد." };
        if (otp.ip_address && otp.ip_address !== ip)
            return { error: "شما به این کد دسترسی ندارید." };
        if (!verifyPassword(String(code), otp.code)) {
            await db.execute("UPDATE access_otp SET attempts=attempts+1 WHERE id=$1", otp.id);
            return { error: "کد تایید معتبر نمی‌باشد." };
        }
        await db.execute("UPDATE access_otp SET verified_at=$1 WHERE id=$2", now(), otp.id);
        const identifier = new Identifier(otp.identifier);
        const userId = await getOrCreateByMobile(otp.identifier, otp.user_id);
        if (identifier.isMobile() && userId) {
            const user = await getUser(userId);
            const target = new Mobile(otp.identifier).getSanitizedUsername();
            if (user && user.username !== target) await updateUserMobileUsername(userId, target);
        }
        return { userId };
    });
    if (result.error) throw new Error(result.error);
    return result.userId!;
}

export async function findCurrentOtp(identifierValue: string, type: string): Promise<OtpRow | null> {
    const device = await getClientDeviceToken();
    if (!device) return null;
    const clientHash = await hashClientToken(device);
    const row = await getDb().one(
        "SELECT * FROM access_otp WHERE identifier=$1 AND client_hash=$2 AND scope=$3 AND expires_at>$4 ORDER BY id DESC LIMIT 1",
        identifierValue, clientHash, type, now(),
    );
    return (row as OtpRow) || null;
}
