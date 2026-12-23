import { ok, fail, auth, readBody } from "@/lib/api";
import { getSmsSettings, setSmsSettings, toPublicSmsSettings, buyerStatusOptions, adminStatusOptions, SHORTCODE_GROUPS, EVENT_TYPES, SmsSettingsValidationError, SmsSettingsEncryptionError } from "@/lib/shop/sms";
import { gatewayOptions } from "@/lib/shop/sms-gateways-registry";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
    const { res } = (await auth("editor"));
    if (res)
        return res;
    try {
        return ok({
            settings: toPublicSmsSettings(await getSmsSettings()),
            gateways: gatewayOptions(),
            buyerStatuses: buyerStatusOptions(),
            adminStatuses: adminStatusOptions(),
            shortcodes: SHORTCODE_GROUPS,
            events: EVENT_TYPES,
        });
    }
    catch {
        return fail("Could not load SMS settings.", 500);
    }
}
export async function POST(req: Request) {
    const { res } = (await auth("editor"));
    if (res)
        return res;
    try {
        const saved = await setSmsSettings(await readBody(req));
        return ok({ settings: toPublicSmsSettings(saved) });
    }
    catch (e: any) {
        if (e instanceof SmsSettingsValidationError)
            return fail(e.message, 400);
        if (e instanceof SmsSettingsEncryptionError)
            return fail(e.message, 500);
        return fail("Could not save SMS settings.", 500);
    }
}
