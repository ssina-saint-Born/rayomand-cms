"use client";
import { useI18n } from "@/components/LanguageProvider";

import Link from "next/link";

// Tab strip for the single standalone SMS Center. Every SMS capability lives
// under /studio/sms/* with exactly one authoritative provider configuration.
const TABS = [
    { id: "provider", href: "/studio/sms/provider", label: "Provider" },
    { id: "hub", href: "/studio/sms/hub", label: "Hub & OTP" },
    { id: "send", href: "/studio/sms/send", label: "Send" },
    { id: "archive", href: "/studio/sms/archive", label: "Archive" },
    { id: "contacts", href: "/studio/sms/contacts", label: "Contacts" },
    { id: "templates", href: "/studio/sms/templates", label: "Events & Templates" },
];

export function SmsPlatformHeader({ tab }: {
    tab: string;
}) {
    const { t: tr } = useI18n();
    return (<div className="ry-tab-strip mb-4" aria-label={tr("SMS Center sections")}>
      {TABS.map((t) => (<Link key={t.id} href={t.href} className="ry-tab" aria-current={tab === t.id ? "page" : undefined} style={tab === t.id ? { borderColor: "#656080", color: "#656080" } : undefined}>
          {tr(t.label)}
        </Link>))}
    </div>);
}
