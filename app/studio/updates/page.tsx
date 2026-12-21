import { redirect } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import { getTranslator } from "@/lib/i18n-server";
import UpdateHistoryClient from "@/components/admin/UpdateHistoryClient";

export const dynamic = "force-dynamic";

// Admin-only. The sidebar hides the link for lower roles, but the route is the
// real boundary: a non-admin who navigates here directly gets an explicit
// denial rather than the update controls.
export default async function UpdateHistoryPage() {
    const tr = getTranslator();
    const user = await currentUser();
    if (!user)
        redirect("/auth/sign-in");
    if (!hasRole(user, "administrator"))
        return (<div>
            <h1 className="text-[23px] text-rm-dark mb-5">{tr("Workspace updates")}</h1>
            <p className="text-sm text-rm-muted">{tr("You do not have access to this page.")}</p>
        </div>);
    return <UpdateHistoryClient />;
}