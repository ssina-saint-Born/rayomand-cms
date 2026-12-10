import { NextResponse } from "next/server";
import { getActiveFrontend } from "@/lib/theme/store"
import { listInstalledFrontends } from "@/lib/theme/install";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/public/frontend
//   -> { "slug": "my-frontend" | "", "entry": "index.html" | null }
// Read by the edge middleware to rewrite the public site onto an installed
// front-end. Public and cacheable: it names a directory that is already
// public, and nothing else.
export async function GET() {
    const slug = await getActiveFrontend();
    if (!slug) {
        return NextResponse.json({ slug: "", entry: null }, { headers: { "Cache-Control": "public, max-age=60" } });
    }
    const installed = await listInstalledFrontends();
    const found = installed.find((item) => item.slug === slug);
    if (!found) {
        // The stored slug no longer exists on disk, so the built-in site serves
        // and the operator is not left with a site that points at nothing.
        return NextResponse.json({ slug: "", entry: null }, { headers: { "Cache-Control": "public, max-age=60" } });
    }
    return NextResponse.json({ slug, entry: found.entry }, { headers: { "Cache-Control": "public, max-age=60" } });
}