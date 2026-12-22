"use client";
import { useI18n } from "@/components/LanguageProvider";

import Link from "next/link";

// Tab strip for the unified SMS platform pages. Mirrors SmsHeader.tsx so the
// new /studio/sms/* screens feel identical to the Commerce SMS screens, with
// a cross-link back to the legacy Commerce SMS settings.
const TABS = [
    { id: "provider", href: "/studio/sms/provider", label: "Unified SMS Provider" },
    { id: "hub", href: "/studio/sms/hub", label: "SMS Hub" },
    { id: "commerce", href: "/studio/commerce/sms/settings", label: "Commerce SMS" },
];

export function SmsPlatformHeader({ tab }: {
    tab: string;
}) {
    const { t: tr } = useI18n();
    return (<div className="ry-tab-strip mb-4" aria-label={tr("SMS Platform sections")}>
      {TABS.map((t) => (<Link key={t.id} href={t.href} className="ry-tab" aria-current={tab === t.id ? "page" : undefined} style={tab === t.id ? { borderColor: "#656080", color: "#656080" } : undefined}>
          {tr(t.label)}
        </Link>))}
    </div>);
}