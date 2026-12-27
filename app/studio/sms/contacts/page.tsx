import { redirect } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import { getTranslator } from "@/lib/i18n-server";
import { SmsPlatformHeader } from "@/components/admin/sms/SmsPlatformHeader";
import ShopSmsContacts from "@/components/shop/admin/ShopSmsContacts";

export const dynamic = "force-dynamic";

export default async function SmsCenterContactsPage() {
    const tr = getTranslator();
    const user = await currentUser();
    if (!user)
        redirect("/auth/sign-in");
    if (!hasRole(user, "editor"))
        return (<div>
            <SmsPlatformHeader tab="contacts"/>
            <h1 className="text-[23px] text-rm-dark mb-5">{tr("SMS Center")}</h1>
            <p className="text-sm text-rm-muted">{tr("You do not have access to this page.")}</p>
        </div>);
    return (<div>
      <SmsPlatformHeader tab="contacts"/>
      <ShopSmsContacts />
    </div>);
}
