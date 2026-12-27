import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function LegacyCommerceSmsContactsPage() {
    redirect("/studio/sms/contacts");
}
