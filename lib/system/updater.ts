import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { emitStaffNotification } from "../notifications";

// Zero-downtime auto-update control plane. This module never runs the swap
// itself: it polls GitHub, keeps an atomically written state file, and spawns
// scripts/blue-green-update.sh (fixed, validated arguments only) when an
// update is triggered. Every failure path degrades to a state-file message;
// nothing here may throw into a request or crash the process.

const DATA_DIR = path.join(process.cwd(), "data");
const STATE_FILE = path.join(process.cwd(), "data", "system-update-state.json");
const LOCK_FILE = path.join(process.cwd(), "data", "system-update.lock");
const UPDATE_SCRIPT = path.join(process.cwd(), "scripts", "blue-green-update.sh");
const REPO = (process.env.UPDATE_REPO || "ssina-saint-Born/rayomand-cms").trim();
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || "").trim();

const CHECK_INTERVAL_MS = 30 * 60_000;
const SCHEDULE_TICK_MS = 60_000;
const BOOT_CHECK_DELAY_MS = 30_000;
const GITHUB_TIMEOUT_MS = 10_000;
const RUNNING_STALE_MS = 2 * 60 * 60_000;
const VALID_STATUSES = ["idle", "running", "scheduled", "success", "failed"] as const;

export type UpdateStatus = (typeof VALID_STATUSES)[number];

export interface UpdateState {
    currentVersion: string;
    currentRef: string | null;
    latestVersion: string | null;
    latestRef: string | null;
    releaseNotesUrl: string | null;
    updateAvailable: boolean;
    lastCheckedAt: string | null;
    lastError: string | null;
    status: UpdateStatus;
    startedAt: string | null;
    scheduledFor: string | null;
    // The ref already announced to staff, so the 30-minute poll never re-notifies.
    notifiedRef: string | null;
    lastResult: { at: string; ok: boolean; message: string } | null;
}

function nowIso(): string {
    return new Date().toISOString();
}

function defaultState(): UpdateState {
    let currentVersion = "unknown";
    try {
        const pkg = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
        currentVersion = String(pkg?.version || "unknown");
    }
    catch { /* unreadable package.json: stay on "unknown" */ }
    return {
        currentVersion,
        currentRef: null,
        latestVersion: null,
        latestRef: null,
        releaseNotesUrl: null,
        updateAvailable: false,
        lastCheckedAt: null,
        lastError: null,
        status: "idle",
        startedAt: null,
        scheduledFor: null,
        notifiedRef: null,
        lastResult: null,
    };
}

// Strict, fail-closed reader: any corrupt or unexpected value falls back to the
// default instead of propagating garbage into the UI or the scheduler.
export async function readState(): Promise<UpdateState> {
    const base = defaultState();
    try {
        const raw = JSON.parse(readFileSync(STATE_FILE, "utf8"));
        if (!raw || typeof raw !== "object")
            return base;
        const str = (v: unknown): string | null => typeof v === "string" && v.trim() ? v : null;
        const iso = (v: unknown): string | null => {
            const s = str(v);
            return s && Number.isFinite(Date.parse(s)) ? s : null;
        };
        const status = (VALID_STATUSES as readonly string[]).includes(String(raw.status))
            ? (raw.status as UpdateStatus)
            : "idle";
        const scheduledFor = iso(raw.scheduledFor);
        const result = raw.lastResult && typeof raw.lastResult === "object" ? raw.lastResult : null;
        return {
            currentVersion: str(raw.currentVersion) || base.currentVersion,
            currentRef: str(raw.currentRef),
            latestVersion: str(raw.latestVersion),
            latestRef: str(raw.latestRef),
            releaseNotesUrl: str(raw.releaseNotesUrl),
            updateAvailable: raw.updateAvailable === true,
            lastCheckedAt: iso(raw.lastCheckedAt),
            lastError: str(raw.lastError),
            // A schedule without a valid future timestamp is not schedulable.
            status: status === "scheduled" && !scheduledFor ? "idle" : status,
            startedAt: iso(raw.startedAt),
            scheduledFor,
            notifiedRef: str(raw.notifiedRef),
            lastResult: result && str(result.message) && iso(result.at)
                ? { at: String(result.at), ok: result.ok === true, message: String(result.message) }
                : null,
        };
    }
    catch {
        return base;
    }
}

// Atomic write: serialize to a temp file in the same directory, then rename.
export async function writeState(patch: Partial<UpdateState>): Promise<UpdateState> {
    const current = await readState();
    const next: UpdateState = { ...current };
    for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined)
            (next as unknown as Record<string, unknown>)[key] = value;
    }
    mkdirSync(DATA_DIR, { recursive: true });
    const tmp = path.join(DATA_DIR, `system-update-state-${process.pid}-${Date.now()}.tmp`);
    writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    renameSync(tmp, STATE_FILE);
    return next;
}

function compareSemver(a: string, b: string): number {
    const pa = a.split(".").map((part) => Number.parseInt(part, 10));
    const pb = b.split(".").map((part) => Number.parseInt(part, 10));
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const va = Number.isFinite(pa[i]) ? pa[i] : 0;
        const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
        if (va > vb) return 1;
        if (va < vb) return -1;
    }
    return 0;
}

async function getLocalRef(): Promise<string | null> {
    return new Promise((resolve) => {
        execFile("git", ["rev-parse", "HEAD"], { cwd: process.cwd(), timeout: 5000 }, (_error, stdout) => {
            resolve(_error ? null : String(stdout).trim().slice(0, 12) || null);
        });
    });
}

function githubHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": "rayomand-cms-updater",
    };
    if (GITHUB_TOKEN)
        headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
    return headers;
}

/** Poll GitHub for a newer release tag (or main tip) and refresh the state. */
export async function checkNow(): Promise<UpdateState> {
    const before = await readState();
    const currentRef = before.currentRef ?? await getLocalRef();
    try {
        if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(REPO))
            throw new Error("UPDATE_REPO is not a valid owner/repository reference.");

        let latestVersion: string | null = null;
        let latestRef: string | null = null;
        let releaseNotesUrl: string | null = null;

        const release = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
            headers: githubHeaders(), cache: "no-store", signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        });
        if (release.ok) {
            const json = await release.json() as any;
            const tag = String(json?.tag_name || "").trim();
            if (tag) {
                latestRef = tag;
                latestVersion = tag.replace(/^v/i, "");
                releaseNotesUrl = String(json?.html_url || "").trim() || null;
            }
        }
        else if (release.status !== 404) {
            throw new Error(`GitHub releases lookup failed (HTTP ${release.status}).`);
        }

        if (!latestRef) {
            // No published release: track the tip of main instead.
            const commit = await fetch(`https://api.github.com/repos/${REPO}/commits/main`, {
                headers: githubHeaders(), cache: "no-store", signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
            });
            if (!commit.ok)
                throw new Error(`GitHub commit lookup failed (HTTP ${commit.status}).`);
            const json = await commit.json() as any;
            const sha = String(json?.sha || "").trim();
            if (!sha)
                throw new Error("GitHub returned no commit SHA for main.");
            latestRef = sha.slice(0, 12);
            latestVersion = latestRef;
        }

        const semver = latestVersion !== null && /^\d+(\.\d+)*$/.test(latestVersion) ? latestVersion : null;
        const updateAvailable = semver !== null
            ? compareSemver(semver, before.currentVersion) > 0
            : Boolean(currentRef) && latestRef !== currentRef;

        const next = await writeState({
            currentVersion: before.currentVersion,
            currentRef,
            latestVersion,
            latestRef,
            releaseNotesUrl,
            updateAvailable,
            lastCheckedAt: nowIso(),
            lastError: null,
            notifiedRef: updateAvailable && latestRef !== before.notifiedRef ? latestRef : before.notifiedRef,
        });

        if (updateAvailable && latestRef && latestRef !== before.notifiedRef) {
            // One notification per distinct upstream ref, deduplicated by key.
            await emitStaffNotification({
                kind: "system.update_available",
                level: "info",
                title: "Rayomand CMS update available",
                body: `Version ${latestVersion} is available (currently ${before.currentVersion}). Review it on the Studio dashboard.`,
                url: "/studio",
                dedupeKey: `system-update:${latestRef}`,
            }).catch(() => undefined);
        }
        return next;
    }
    catch (error) {
        return writeState({ lastCheckedAt: nowIso(), lastError: (error as Error).message || "Update check failed." });
    }
}

export function runningIsStale(state: UpdateState): boolean {
    if (!state.startedAt)
        return true;
    const started = Date.parse(state.startedAt);
    return Number.isFinite(started) && Date.now() - started > RUNNING_STALE_MS;
}

function standbyPort(): number {
    const raw = Number(process.env.UPDATE_STANDBY_PORT || 3132);
    return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : 3132;
}

/**
 * Launch the blue-green swap. Arguments are fixed and validated here; nothing
 * user-supplied ever reaches a shell. Returns { ok:false } with a clear reason
 * when the layout or a guard says no, without touching any files.
 */
export async function startUpdate(trigger: "manual" | "scheduled"): Promise<{ ok: boolean; message: string }> {
    const state = await readState();
    if (state.status === "running" && !runningIsStale(state))
        return { ok: false, message: "An update is already running." };
    if (!existsSync(UPDATE_SCRIPT))
        return { ok: false, message: "The update script is missing; this installation is not the managed bare-metal layout." };
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(REPO))
        return { ok: false, message: "UPDATE_REPO is not a valid owner/repository reference." };

    const ref = state.latestRef && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(state.latestRef)
        ? state.latestRef
        : "main";

    await writeState({ status: "running", startedAt: nowIso(), scheduledFor: null, lastError: null });
    const child = spawn("bash", [
        UPDATE_SCRIPT,
        "--repo", REPO,
        "--ref", ref,
        "--app-dir", process.cwd(),
        "--state-file", STATE_FILE,
        "--lock-file", LOCK_FILE,
        "--standby-port", String(standbyPort()),
    ], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, UPDATE_TRIGGER: trigger },
    });
    child.on("error", (error) => {
        void writeState({ status: "failed", lastResult: { at: nowIso(), ok: false, message: error.message || "Could not start the update script." } });
    });
    child.unref();
    return { ok: true, message: trigger === "scheduled" ? "Scheduled update started." : "Update started." };
}

export async function scheduleUpdate(scheduledForIso: string): Promise<UpdateState> {
    return writeState({ status: "scheduled", scheduledFor: scheduledForIso });
}

export async function cancelSchedule(): Promise<UpdateState> {
    const state = await readState();
    if (state.status !== "scheduled")
        return state;
    return writeState({ status: "idle", scheduledFor: null });
}

async function runDueSchedule(): Promise<void> {
    const state = await readState();
    if (state.status !== "scheduled" || !state.scheduledFor)
        return;
    const at = Date.parse(state.scheduledFor);
    if (!Number.isFinite(at) || at > Date.now())
        return;
    await startUpdate("scheduled");
}

/**
 * Singleton scheduler. The globalThis guard means hot reloads, repeated route
 * loads or a second startUpdateScheduler() call never spawn duplicate timers.
 */
export function startUpdateScheduler(): void {
    const holder = globalThis as unknown as { __rayomandUpdateScheduler?: { check: unknown; tick: unknown } };
    if (holder.__rayomandUpdateScheduler)
        return;
    const check = setInterval(() => { void checkNow().catch(() => undefined); }, CHECK_INTERVAL_MS);
    const tick = setInterval(() => { void runDueSchedule().catch(() => undefined); }, SCHEDULE_TICK_MS);
    const unref = (timer: unknown) => {
        const t = timer as { unref?: () => void } | undefined;
        t?.unref?.();
    };
    unref(check);
    unref(tick);
    holder.__rayomandUpdateScheduler = { check, tick };
    // First check shortly after boot, off the request path.
    const boot = setTimeout(() => { void checkNow().catch(() => undefined); }, BOOT_CHECK_DELAY_MS);
    unref(boot);
}