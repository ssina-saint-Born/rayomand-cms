import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { postLoginDestination } from "@/lib/access/post-login-redirect";

export const dynamic = "force-dynamic";

// A caller with a genuinely valid session must never be trapped on the
// sign-in form: the API would answer the identifier step with the
// "already signed in" rejection, which used to dead-end as an error banner.
// The destination is the fixed dashboard route — never a request-supplied
// value — so this cannot become an open redirect.
export default async function SignInLayout({ children }: { children: ReactNode }) {
    if (await currentUser())
        redirect(postLoginDestination());
    return children;
}
