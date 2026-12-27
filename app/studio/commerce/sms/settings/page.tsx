import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function LegacyCommerceSmsSettingsPage() {
    redirect("/studio/sms/templates");
}
