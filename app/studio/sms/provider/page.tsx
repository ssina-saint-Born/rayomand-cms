import { redirect } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import { getTranslator } from "@/lib/i18n-server";
import { SmsPlatformHeader } from "@/components/admin/sms/SmsPlatformHeader";
import SmsProviderSettings from "@/components/admin/sms/SmsProviderSettings";

export const dynamic = "force-dynamic";

// Administrator-only, same boundary as /studio/updates: the sidebar hides the
// link for lower roles, but the route is the real boundary and a non-admin
// who navigates here directly gets an explicit localized denial.
export default async function SmsProviderPage() {
    const tr = getTranslator();
    const user = await currentUser();
    if (!user)
        redirect("/auth/sign-in");
    if (!hasRole(user, "administrator"))
        return (<div>
            <SmsPlatformHeader tab="provider"/>
            <h1 className="text-[23px] text-rm-dark mb-5">{tr("SMS Platform")}</h1>
            <p className="text-sm text-rm-muted">{tr("You do not have access to this page.")}</p>
        </div>);
    return (<div>
      <SmsPlatformHeader tab="provider"/>
      <SmsProviderSettings />
    </div>);
}