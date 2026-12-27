import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function LegacyCommerceSmsArchivePage() {
    redirect("/studio/sms/archive");
}
