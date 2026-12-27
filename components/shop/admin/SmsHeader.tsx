"use client";
import { SmsPlatformHeader } from "@/components/admin/sms/SmsPlatformHeader";

const LEGACY_TAB_MAP: Record<string, string> = {
    settings: "templates",
    send: "send",
    archive: "archive",
    contacts: "contacts",
};

/** Legacy Commerce SMS header now renders the unified SMS Center tab bar. */
export function SmsHeader({ tab }: {
    tab: string;
}) {
    return <SmsPlatformHeader tab={LEGACY_TAB_MAP[tab] || tab}/>;
}
