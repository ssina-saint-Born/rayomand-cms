import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { emitStaffNotification } from "../notifications";
import { getDb } from "../db";

// Zero-downtime auto-update control plane. This module never runs the swap
// itself: it polls GitHub, keeps an atomically written state file, and hands an
// update to scripts/blue-green-update.sh (fixed, validated arguments only).
// Preferred hand-off is a request file consumed by the root oneshot unit that
// rayomand-update.path starts, so this non-root process never escalates; the
// direct spawn is only a fallback for hand-run installs. Every failure path
// degrades to a state-file message; nothing here may throw into a request or
// crash the process.

const DATA_DIR = path.join(process.cwd(), "data");
const STATE_FILE = path.join(process.cwd(), "data", "system-update-state.json");
const LOCK_FILE = path.join(process.cwd(), "data", "system-update.lock");
const REQUEST_FILE = path.join(process.cwd(), "data", "system-update-request.json");
// Written by scripts/blue-green-update.sh into the shared data directory; the
// app only ever reads it, so a broken file can never affect a swap.
const HISTORY_FILE = path.join(process.cwd(), "data", "system-update-history.json");
// Mirrors the retention knobs in scripts/blue-green-update.sh; surfaced in the
// API so the dashboard can explain what will be pruned without guessing.
export const RETENTION_POLICY = { maxPrevious: 3, maxAgeDays: 60 } as const;
// Same allowlist the shell script enforces, so an id is rejected here rather
// than reaching systemd as something unexpected.
const RELEASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const UPDATE_SCRIPT = path.join(process.cwd(), "scripts", "blue-green-update.sh");
// Installed by install.sh and scripts/auto-install.sh next to rayomand.service.
// Its presence is what tells this module that a decoupled root trigger exists.
const UPDATE_TRIGGER_UNIT = "/etc/systemd/system/rayomand-update.path";
const APP_UNIT = "/etc/systemd/system/rayomand.service";
// Branch tracked when the repository publishes no release. Also the value used
// as the clone ref, because `git clone --branch` cannot take a bare commit SHA.
const DEFAULT_BRANCH = "main";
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
    // Always a cloneable ref (a tag or a branch name), never a bare commit SHA:
    // `git clone --branch` rejects SHAs. The exact upstream commit is kept
    // separately for display and for "has main moved?" comparisons.
    latestRef: string | null;
    latestSha: string | null;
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

// One entry per release the updater has installed or rolled back to. Written by
// scripts/blue-green-update.sh; `status` is "active" | "previous" | "rolled_back"
// | "failed", but is typed as string so an unknown value from a future release
// degrades to a label instead of breaking the reader.
export interface UpdateHistoryEntry {
    id: string;
    version: string;
    ref: string | null;
    sha: string | null;
    path: string;
    installedAt: string | null;
    schemaVersionBefore: number | null;
    schemaVersionAfter: number | null;
    dbBackupPath: string | null;
    status: string;
    sizeBytes: number;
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
        latestSha: null,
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
            latestSha: str(raw.latestSha),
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

const MOBILE_RELEASE_TAG_RE = /^(?:mobile|installer)-/i;
const MOBILE_RELEASE_TITLE_RE = /mobile|installer/i;
const INSTALLER_ASSET_RE = /(?:\.apk(?:\.sha256)?|\.aab|\.sha256)$/i;

// Only a published, non-prerelease release that is not a mobile/installer
// artifact may drive a CMS update. Mobile releases are published on the same
// repository (tag `mobile-*`, title containing "installer"/"mobile", or APK/AAB
// assets only) and must never be mistaken for a CMS version.
export function isCmsRelease(release: any): boolean {
    if (!release || typeof release !== "object")
        return false;
    if (release.draft === true || release.prerelease === true)
        return false;
    const tag = String(release.tag_name || "").trim();
    if (!tag || MOBILE_RELEASE_TAG_RE.test(tag))
        return false;
    if (MOBILE_RELEASE_TITLE_RE.test(String(release.name || "")))
        return false;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    if (assets.length > 0 && assets.every((asset: any) => INSTALLER_ASSET_RE.test(String(asset?.name || "").trim())))
        return false;
    return true;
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
        let latestSha: string | null = null;
        let releaseNotesUrl: string | null = null;

        const releases = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
            headers: githubHeaders(), cache: "no-store", signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        });
        if (releases.ok) {
            const json = await releases.json() as any;
            const list = Array.isArray(json) ? json : [];
            const release = list.find((entry: any) => isCmsRelease(entry));
            const tag = String(release?.tag_name || "").trim();
            if (tag) {
                latestRef = tag;
                latestVersion = tag.replace(/^v/i, "");
                releaseNotesUrl = String(release?.html_url || "").trim() || null;
            }
        }
        else if (releases.status !== 404) {
            throw new Error(`GitHub releases lookup failed (HTTP ${releases.status}).`);
        }

        if (!latestRef) {
            // No published release: track the tip of the default branch. The ref
            // stays the branch name because `git clone --branch` cannot take a
            // bare SHA; the commit is recorded separately for display and for the
            // "has upstream moved?" comparison.
            const commit = await fetch(`https://api.github.com/repos/${REPO}/commits/${DEFAULT_BRANCH}`, {
                headers: githubHeaders(), cache: "no-store", signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
            });
            if (!commit.ok)
                throw new Error(`GitHub commit lookup failed (HTTP ${commit.status}).`);
            const json = await commit.json() as any;
            const sha = String(json?.sha || "").trim();
            if (!sha)
                throw new Error(`GitHub returned no commit SHA for ${DEFAULT_BRANCH}.`);
            latestSha = sha.slice(0, 12);
            latestRef = DEFAULT_BRANCH;
            latestVersion = latestSha;
        }

        // A pre-release suffix (1.2.0-beta.1) still parses as a version; anything
        // else is not interpretable and must not be reported as an update.
        const semver = latestVersion !== null && /^\d+(\.\d+)*(-[0-9A-Za-z.-]+)?$/.test(latestVersion) ? latestVersion : null;
        let updateAvailable: boolean;
        if (semver !== null)
            updateAvailable = compareSemver(semver, before.currentVersion) > 0;
        else if (latestSha !== null)
            updateAvailable = Boolean(currentRef) && latestSha !== currentRef;
        else
            updateAvailable = false;

        // Dedupe/notify on the exact commit when tracking a branch, else the tag.
        const notifyKey = latestSha ?? latestRef;

        const next = await writeState({
            currentVersion: before.currentVersion,
            currentRef,
            latestVersion,
            latestRef,
            latestSha,
            releaseNotesUrl,
            updateAvailable,
            lastCheckedAt: nowIso(),
            lastError: null,
            notifiedRef: updateAvailable && notifyKey !== before.notifiedRef ? notifyKey : before.notifiedRef,
        });

        if (updateAvailable && notifyKey && notifyKey !== before.notifiedRef) {
            // One notification per distinct upstream ref, deduplicated by key.
            await emitStaffNotification({
                kind: "system.update_available",
                level: "info",
                title: "Rayomand CMS update available",
                body: `Version ${latestVersion} is available (currently ${before.currentVersion}). Review it on the Studio dashboard.`,
                url: "/studio",
                dedupeKey: `system-update:${notifyKey}`,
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
 * The port the running instance actually listens on. The unit's Environment=PORT=
 * is authoritative (it is what systemd hands to serve.ts); the process
 * environment and .env are fallbacks, then the documented default. Handing the
 * updater the wrong port would make it health-check a port nothing serves.
 */
function resolveActivePort(): number {
    try {
        const unit = readFileSync(APP_UNIT, "utf8");
        const match = /^Environment="?PORT=([0-9]+)"?$/m.exec(unit);
        const fromUnit = match ? Number.parseInt(match[1], 10) : NaN;
        if (Number.isInteger(fromUnit) && fromUnit >= 1 && fromUnit <= 65535)
            return fromUnit;
    }
    catch { /* no unit file to read: fall through to the environment */ }
    const raw = Number(process.env.WEB_PORT || process.env.PORT || "");
    if (Number.isInteger(raw) && raw >= 1 && raw <= 65535)
        return raw;
    return 3131;
}

/** True when install.sh / scripts/auto-install.sh installed the decoupled trigger. */
function triggerUnitInstalled(): boolean {
    try {
        return existsSync(UPDATE_TRIGGER_UNIT);
    }
    catch {
        return false;
    }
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
        : DEFAULT_BRANCH;
    const appDir = process.cwd();
    // The script rewrites these paths into a systemd unit and therefore requires
    // space-free absolute paths; refuse here instead of failing mid-swap.
    if (!/^\/[A-Za-z0-9\/._-]+$/.test(appDir))
        return { ok: false, message: "The install directory contains characters the updater cannot write into the service unit." };

    const activePort = resolveActivePort();
    const standby = standbyPort();
    if (standby === activePort)
        return { ok: false, message: `The standby port (${standby}) must differ from the active port (${activePort}).` };

    await writeState({ status: "running", startedAt: nowIso(), scheduledFor: null, lastError: null });

    if (triggerUnitInstalled()) {
        // Decoupled trigger: rayomand-update.path watches this file and starts the
        // root oneshot service, so the swap runs outside this sandbox. The web
        // process needs no sudo, and no sudoers rule is created for it.
        const request = {
            repo: REPO,
            ref,
            activePort,
            standbyPort: standby,
            appDir,
            requestedAt: nowIso(),
            reason: trigger,
        };
        try {
            mkdirSync(DATA_DIR, { recursive: true });
            const tmp = path.join(DATA_DIR, `system-update-request-${process.pid}-${Date.now()}.tmp`);
            writeFileSync(tmp, JSON.stringify(request, null, 2), "utf8");
            renameSync(tmp, REQUEST_FILE);
        }
        catch (error) {
            const message = `Could not write the update request: ${(error as Error).message}`;
            await writeState({ status: "failed", lastResult: { at: nowIso(), ok: false, message } });
            return { ok: false, message: "Could not write the update request." };
        }
        return { ok: true, message: trigger === "scheduled" ? "Scheduled update started." : "Update started." };
    }

    // Fallback for hand-run installs with no trigger unit: spawn directly. This
    // process is unprivileged and sandboxed, so the swap may still fail on
    // privileges; the state file records why.
    const child = spawn("bash", [
        UPDATE_SCRIPT,
        "--repo", REPO,
        "--ref", ref,
        "--app-dir", appDir,
        "--state-file", STATE_FILE,
        "--lock-file", LOCK_FILE,
        "--standby-port", String(standby),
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

/**
 * Read the release history, newest first. Fail-closed like readState(): a
 * missing, corrupt or unexpected file yields an empty list rather than throwing,
 * because the dashboard must still render when history cannot be read.
 */
export async function readHistory(): Promise<UpdateHistoryEntry[]> {
    try {
        const raw = JSON.parse(readFileSync(HISTORY_FILE, "utf8"));
        if (!Array.isArray(raw))
            return [];
        const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
        const num = (v: unknown): number | null => {
            const n = typeof v === "number" ? v : Number(v);
            return Number.isFinite(n) ? n : null;
        };
        const iso = (v: unknown): string | null => {
            const s = str(v);
            return s && Number.isFinite(Date.parse(s)) ? s : null;
        };
        return raw
            .filter((e: any) => e && typeof e === "object" && str(e.id))
            .map((e: any): UpdateHistoryEntry => ({
                id: String(e.id),
                version: str(e.version) || "unknown",
                ref: str(e.ref),
                sha: str(e.sha),
                path: str(e.path) || "",
                installedAt: iso(e.installedAt),
                schemaVersionBefore: num(e.schemaVersionBefore),
                schemaVersionAfter: num(e.schemaVersionAfter),
                dbBackupPath: str(e.dbBackupPath),
                status: str(e.status) || "unknown",
                sizeBytes: num(e.sizeBytes) ?? 0,
            }))
            .sort((a, b) => (Date.parse(b.installedAt || "") || 0) - (Date.parse(a.installedAt || "") || 0));
    }
    catch {
        return [];
    }
}

/**
 * The schema version the live database is on, or null when it cannot be
 * determined. Read-only — this never migrates anything itself, and a missing or
 * unreachable database must not break the status endpoint.
 */
export async function currentSchemaVersion(): Promise<number | null> {
    try {
        const row = await getDb().one("SELECT max(version) AS v FROM schema_migrations");
        const v = Number(row?.v);
        return Number.isFinite(v) ? v : null;
    }
    catch {
        return null;
    }
}

/** The directory the service is serving from right now, per the unit file. */
function unitWorkingDir(): string | null {
    try {
        const unit = readFileSync(APP_UNIT, "utf8");
        const match = /^WorkingDirectory=(.+)$/m.exec(unit);
        return match ? match[1].trim() : null;
    }
    catch {
        return null;
    }
}

/**
 * Roll the site back to an already-installed release. Same privilege model as
 * startUpdate: hand a request to the root trigger unit when it is installed,
 * otherwise spawn the script directly. Nothing user-supplied reaches a shell.
 */
export async function startRollback(targetReleaseId: string): Promise<{ ok: boolean; message: string }> {
    const id = String(targetReleaseId || "").trim();
    if (!RELEASE_ID_RE.test(id))
        return { ok: false, message: "Enter a valid release id." };

    const history = await readHistory();
    const entry = history.find((e) => e.id === id);
    if (!entry)
        return { ok: false, message: "That release is not in the update history." };
    if (entry.status === "failed")
        return { ok: false, message: "That release is marked failed and cannot be rolled back to." };

    const state = await readState();
    if (state.status === "running" && !runningIsStale(state))
        return { ok: false, message: "An update or rollback is already running." };

    // Compare against what the service is actually serving, not the history's
    // "active" flag, which can be stale after a crash mid-swap.
    const serving = unitWorkingDir();
    if (serving && path.basename(serving) === id)
        return { ok: false, message: "That release is already the one being served." };

    if (!existsSync(UPDATE_SCRIPT))
        return { ok: false, message: "The update script is missing; this installation is not the managed bare-metal layout." };

    const appDir = process.cwd();
    if (!/^\/[A-Za-z0-9\/._-]+$/.test(appDir))
        return { ok: false, message: "The install directory contains characters the updater cannot write into the service unit." };

    const activePort = resolveActivePort();
    const standby = standbyPort();
    if (standby === activePort)
        return { ok: false, message: `The standby port (${standby}) must differ from the active port (${activePort}).` };

    await writeState({ status: "running", startedAt: nowIso(), scheduledFor: null, lastError: null });

    if (triggerUnitInstalled()) {
        const request = {
            action: "rollback",
            targetReleaseId: id,
            activePort,
            standbyPort: standby,
            appDir,
            requestedAt: nowIso(),
            reason: "manual",
        };
        try {
            mkdirSync(DATA_DIR, { recursive: true });
            const tmp = path.join(DATA_DIR, `system-update-request-${process.pid}-${Date.now()}.tmp`);
            writeFileSync(tmp, JSON.stringify(request, null, 2), "utf8");
            renameSync(tmp, REQUEST_FILE);
        }
        catch (error) {
            const message = `Could not write the rollback request: ${(error as Error).message}`;
            await writeState({ status: "failed", lastResult: { at: nowIso(), ok: false, message } });
            return { ok: false, message: "Could not write the rollback request." };
        }
        return { ok: true, message: `Rollback to ${id} started.` };
    }

    const child = spawn("bash", [
        UPDATE_SCRIPT,
        "--app-dir", appDir,
        "--state-file", STATE_FILE,
        "--lock-file", LOCK_FILE,
        "--standby-port", String(standby),
        "--rollback-to", id,
    ], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, UPDATE_TRIGGER: "manual" },
    });
    child.on("error", (error) => {
        void writeState({ status: "failed", lastResult: { at: nowIso(), ok: false, message: error.message || "Could not start the rollback script." } });
    });
    child.unref();
    return { ok: true, message: `Rollback to ${id} started.` };
}

async function runDueSchedule(): Promise<void> {
    const state = await readState();
    if (state.status !== "scheduled" || !state.scheduledFor)
        return;
    const at = Date.parse(state.scheduledFor);
    if (!Number.isFinite(at) || at > Date.now())
        return;
    const result = await startUpdate("scheduled");
    if (result.ok)
        return;
    // Never leave a past-due schedule standing: the 60-second tick would retry
    // forever and the banner would keep offering a time that has already passed.
    await writeState({
        status: "failed",
        scheduledFor: null,
        lastError: result.message,
        lastResult: { at: nowIso(), ok: false, message: result.message },
    });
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