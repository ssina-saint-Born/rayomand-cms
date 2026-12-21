import { auth, fail, ok, readBody } from "@/lib/api";
import { cancelSchedule, checkNow, currentSchemaVersion, readHistory, readState, RETENTION_POLICY, runningIsStale, scheduleUpdate, startRollback, startUpdate } from "@/lib/system/updater";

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
    // Additive fields: the original four keys keep their exact meaning so the
    // existing banner keeps working unchanged.
    const history = await readHistory();
    return ok({
        state,
        updateRunning: state.status === "running",
        updateScheduled: state.status === "scheduled",
        updateAvailable: state.updateAvailable,
        history,
        currentSchemaVersion: await currentSchemaVersion(),
        retentionPolicy: RETENTION_POLICY,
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

    if (action === "rollback") {
        // Validate the id and its presence in history here so the caller gets a
        // 400 for bad input and a 409 only for a genuine conflict.
        const raw = String(body.target_release_id ?? "").trim();
        if (!raw || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw))
            return fail("Enter a valid release id.", 400);
        const history = await readHistory();
        if (!history.some((e) => e.id === raw))
            return fail("That release is not in the update history.", 400);
        const result = await startRollback(raw);
        if (!result.ok)
            return fail(result.message, 409);
        return ok({ state: await readState() });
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