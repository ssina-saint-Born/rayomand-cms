import { redirect } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import { getTranslator } from "@/lib/i18n-server";
import { SmsPlatformHeader } from "@/components/admin/sms/SmsPlatformHeader";
import ShopSmsSend from "@/components/shop/admin/ShopSmsSend";

export const dynamic = "force-dynamic";

export default async function SmsCenterSendPage() {
    const tr = getTranslator();
    const user = await currentUser();
    if (!user)
        redirect("/auth/sign-in");
    if (!hasRole(user, "editor"))
        return (<div>
            <SmsPlatformHeader tab="send"/>
            <h1 className="text-[23px] text-rm-dark mb-5">{tr("SMS Center")}</h1>
            <p className="text-sm text-rm-muted">{tr("You do not have access to this page.")}</p>
        </div>);
    return (<div>
      <SmsPlatformHeader tab="send"/>
      <ShopSmsSend />
    </div>);
}
