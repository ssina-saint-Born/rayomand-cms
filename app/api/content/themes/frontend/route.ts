import { ok, fail, readBody, auth } from "@/lib/api";
import { getActiveFrontend, setActiveFrontend, clearActiveFrontend } from "@/lib/theme/store";
import { listInstalledFrontends, deleteInstalledFrontend } from "@/lib/theme/install";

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

/**
 * DELETE with no arguments: hand the public site back to the built-in one
 * (clears `active_frontend` only — the historical behavior, kept 100%
 * backward compatible).
 * DELETE ?slug=<name> (or body { "slug": "<name>" }): also permanently delete
 * an *inactive* installed front-end from disk. The active front-end can never
 * be deleted; switch away from it (or to the built-in site) first.
 */
export async function DELETE(req: Request) {
    const { res } = await auth("administrator");
    if (res)
        return res;

    // Slug may arrive as a query parameter or a JSON body; absent/empty keeps
    // the exact legacy behavior (clear active_frontend, delete nothing).
    const url = new URL(req.url);
    let slug = String(url.searchParams.get("slug") || "").trim().toLowerCase();
    if (!slug) {
        const body = await readBody(req);
        slug = String(body?.slug || "").trim().toLowerCase();
    }

    if (!slug) {
        await clearActiveFrontend();
        return ok({ active: "", message: "The built-in public site is serving again." });
    }
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(slug))
        return fail("That is not a valid front-end name.");

    if ((await getActiveFrontend()) === slug)
        return fail("That front-end is serving the site. Switch to another front-end (or the built-in site) before deleting it.");

    const installed = await listInstalledFrontends();
    if (!installed.some((item) => item.slug === slug))
        return fail("That front-end is not installed. Upload its package first.", 404);

    try {
        await deleteInstalledFrontend(slug);
    }
    catch (e: any) {
        return fail(e?.message || "Could not delete that front-end.");
    }
    return ok({ ok: true, deleted: slug, message: `Front-end "${slug}" was deleted.` });
}