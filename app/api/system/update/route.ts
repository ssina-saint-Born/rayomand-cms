import { auth, fail, ok, readBody } from "@/lib/api";
import { cancelSchedule, checkNow, readState, runningIsStale, scheduleUpdate, startUpdate } from "@/lib/system/updater";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Admin-only control surface for the zero-downtime updater. CSRF and rate
// limiting are inherited from the global /api/ middleware; every mutation
// validates its input strictly and fails closed.

async function requireAdmin(): Promise<Response | null> {
    const { res } = await auth("administrator");
    return res || null;
}

export async function GET() {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    // The update scheduler lives in exactly one process: the parent
    // scripts/serve.ts. This route must not lazily boot a second one, or the
    // spawned `next start` child would double-poll GitHub and double-fire
    // scheduled updates.
    const state = await readState();
    return ok({
        state,
        updateRunning: state.status === "running",
        updateScheduled: state.status === "scheduled",
        updateAvailable: state.updateAvailable,
    });
}

export async function POST(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    if (String(body.action || "") !== "check")
        return fail("Unknown action.");
    // Scheduler is owned by scripts/serve.ts (see GET); no lazy boot here.
    const state = await checkNow();
    return ok({ state });
}

export async function PUT(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    const action = String(body.action || "");
    const state = await readState();

    if (action === "update_now") {
        const result = await startUpdate("manual");
        if (!result.ok)
            return fail(result.message, 409);
        return ok({ state: await readState() });
    }

    if (action === "schedule") {
        // Use the same staleness check as startUpdate so a stale "running"
        // state (crashed mid-update) does not permanently block scheduling.
        if (state.status === "running" && !runningIsStale(state))
            return fail("An update is already running.", 409);
        const raw = String(body.scheduled_for ?? "").trim();
        const at = Date.parse(raw);
        if (!raw || !Number.isFinite(at))
            return fail("Enter a valid date and time.", 400);
        if (at <= Date.now())
            return fail("The scheduled time must be in the future.", 400);
        const next = await scheduleUpdate(new Date(at).toISOString());
        return ok({ state: next });
    }

    if (action === "cancel_schedule") {
        const next = await cancelSchedule();
        return ok({ state: next });
    }

    return fail("Unknown action.");
}

export async function DELETE() {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const state = await cancelSchedule();
    return ok({ state });
}