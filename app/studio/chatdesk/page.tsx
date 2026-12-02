import { Suspense } from "react";
import ChatDeskStudio from "@/components/chatdesk/ChatDeskStudio";

export const dynamic = "force-dynamic";

export default function ChatDeskStudioPage() {
  return <Suspense fallback={null}><ChatDeskStudio /></Suspense>;
}
