import { Suspense } from "react";
import SocialFeedStudio from "@/components/social-feed/SocialFeedStudio";

export const dynamic = "force-dynamic";

export default function SocialFeedStudioPage() {
  return <Suspense fallback={null}><SocialFeedStudio /></Suspense>;
}
