import { ok, fail, readBody, auth } from "@/lib/api";
import { getActiveFrontend, setActiveFrontend, clearActiveFrontend } from "@/lib/theme/store";
import { listInstalledFrontends } from "@/lib/theme/install";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Which prebuilt front-end serves the public site, and the ones available to
// switch to. Only an administrator may change this: it decides what every
// visitor sees.
export async function GET() {
    const { res } = await auth("administrator");
    if (res)
        return res;
    return ok({
        active: await getActiveFrontend(),
        installed: await listInstalledFrontends(),
    });
}

/**
 * POST { "slug": "my-frontend" } to make an installed package the public site.
 * POST { "slug": "" } to hand the public site back to the built-in one.
 */
export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res)
        return res;
    const body = await readBody(req);
    const slug = String(body.slug || "").trim().toLowerCase();

    if (!slug) {
        await clearActiveFrontend();
        return ok({ active: "", message: "The built-in public site is serving again." });
    }
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(slug))
        return fail("That is not a valid front-end name.");

    const installed = await listInstalledFrontends();
    if (!installed.some((item) => item.slug === slug))
        return fail("That front-end is not installed. Upload its package first.", 404);

    await setActiveFrontend(slug);
    return ok({ active: slug, message: `Front-end "${slug}" is now serving your site.` });
}

/** Alias for POST with an empty slug, so a client can delete in one call. */
export async function DELETE() {
    const { res } = await auth("administrator");
    if (res)
        return res;
    await clearActiveFrontend();
    return ok({ active: "", message: "The built-in public site is serving again." });
}