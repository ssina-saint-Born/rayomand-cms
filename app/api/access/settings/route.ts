import { readBody } from "@/lib/api";
import { auth } from "@/lib/api";
import { accessOk, accessFail } from "@/lib/access/api";
import { getAccessSection, setAccessSection, ACCESS_SECTIONS } from "@/lib/access/settings";
import { getGatewayOptions, setGatewayOption } from "@/lib/access/gateways";
import { Identifier } from "@/lib/access/identifier";
import { sendTestSms, sendTestEmail, sendTestBale } from "@/lib/access/channels";
import { maskPhone } from "@/lib/sms/phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GATEWAYS = ["logger", "kavenegar", "maxsms", "melipayamak", "iranpayamak", "panelchi", "pwsms", "smsir-new", "smsir", "unified"];
const TEST_CHANNELS = ["sms", "email", "call", "bale"];

export async function GET() {
    const { res } = await auth("administrator");
    if (res)
        return res;

    const sections: Record<string, any> = {};
    for (const s of ACCESS_SECTIONS)
        sections[s] = await getAccessSection(s);

    const gateways: Record<string, any> = {};
    for (const g of GATEWAYS)
        gateways[g] = await getGatewayOptions(g);

    return accessOk(null, { sections, gateways });
}

export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res)
        return res;

    const body = await readBody(req);
    const sections = body.sections || {};
    const gateways = body.gateways || {};

    const saved: Record<string, any> = {};
    for (const s of ACCESS_SECTIONS) {
        if (!(s in sections))
            continue;
        const patch = sections[s] || {};
        saved[s] = await setAccessSection(s, patch);
    }

    // Persist gateway credentials per gateway section.
    for (const g of GATEWAYS) {
        if (!(g in gateways))
            continue;
        await setGatewayOption(g, gateways[g] || {});
    }

    // Mirror the general registration options into the core options table.
    if (sections.general) {
        const { setOption } = await import("@/lib/options");
        if ("core_users_can_register" in sections.general)
            await setOption("users_can_register", sections.general.core_users_can_register ? "1" : "0");
        if ("core_default_role" in sections.general)
            await setOption("default_role", String(sections.general.core_default_role || "subscriber"));
    }

    return accessOk("تنظیمات با موفقیت ذخیره شد.", { saved });
}

export async function PUT(req: Request) {
    const { res } = await auth("administrator");
    if (res)
        return res;

    const body = await readBody(req);
    const action = String(body.action || "");

    if (action === "test_sms") {
        const identifier = new Identifier(String(body.identifier ?? ""));
        if (!identifier.isMobile())
            return accessFail("تلفن همراه معتبر نمی‌باشد.");
        try {
            // Step 2B — a fixed connectivity test message; no OTP code is
            // generated and nothing sensitive is echoed back to the browser.
            await sendTestSms(identifier.getValue());
            return accessOk(`پیامک آزمایشی به ${maskPhone(identifier.getValue())} ارسال شد.`);
        }
        catch (e) {
            return accessFail((e as Error).message);
        }
    }

    if (action === "test_channel") {
        const identifier = new Identifier(String(body.identifier ?? ""));
        const channel = String(body.channel || "sms");
        if (!TEST_CHANNELS.includes(channel))
            return accessFail("کانال معتبر نمی‌باشد.");
        if (channel === "call")
            return accessFail("تست کانال تماس صوتی پشتیبانی نمی‌شود؛ تماس صوتی فقط برای ارسال کد ورود استفاده می‌شود.");
        if (channel === "email") {
            if (!identifier.isEmail())
                return accessFail("ایمیل معتبر نمی‌باشد.");
        }
        else if (!identifier.isMobile()) {
            return accessFail("تلفن همراه معتبر نمی‌باشد.");
        }
        try {
            // Non-auth connectivity tests only: no OTP code is generated,
            // stored or echoed for any channel.
            if (channel === "sms")
                await sendTestSms(identifier.getValue());
            else if (channel === "email")
                await sendTestEmail(identifier.getValue());
            else
                await sendTestBale(identifier.getValue());
            return accessOk(`پیام آزمایشی از طریق ${channel} ارسال شد.`);
        }
        catch (e) {
            return accessFail((e as Error).message);
        }
    }

    return accessFail("درخواست نامعتبر است.");
}
