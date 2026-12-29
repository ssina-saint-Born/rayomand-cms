"use client";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/components/LanguageProvider";
import { api } from "@/lib/client";

interface HistoryEntry {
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

interface UpdateState {
    currentVersion: string;
    latestVersion: string | null;
    latestRef: string | null;
    latestSha?: string | null;
    releaseNotesUrl: string | null;
    updateAvailable: boolean;
    lastError: string | null;
    status: "idle" | "running" | "scheduled" | "success" | "failed";
    startedAt: string | null;
    scheduledFor: string | null;
    lastResult: { at: string; ok: boolean; message: string } | null;
}

interface UpdateResponse {
    state: UpdateState;
    updateRunning: boolean;
    updateScheduled: boolean;
    updateAvailable: boolean;
    history: HistoryEntry[];
    currentSchemaVersion: number | null;
    retentionPolicy: { maxPrevious: number; maxAgeDays: number };
}

const STATUS_LABEL: Record<string, string> = {
    active: "Active",
    previous: "Previous",
    rolled_back: "Rolled back",
    failed: "Failed",
};

function formatSize(bytes: number): string {
    if (!bytes)
        return "—";
    if (bytes >= 1073741824)
        return `${(bytes / 1073741824).toFixed(1)} GB`;
    if (bytes >= 1048576)
        return `${(bytes / 1048576).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function statusTone(status: string): string {
    if (status === "active")
        return "rm-badge rm-badge-green";
    if (status === "failed" || status === "rolled_back")
        return "rm-badge rm-badge-red";
    return "rm-badge";
}

// Update history, retention and one-click rollback. Admin-only by construction:
// the page that mounts this is server-gated and every call goes to an
// administrator-only route that inherits the global CSRF and rate limiting.
export default function UpdateHistoryClient() {
    const { t: tr } = useI18n();
    const [data, setData] = useState<UpdateResponse | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showSchedule, setShowSchedule] = useState(false);
    const [scheduleAt, setScheduleAt] = useState("");

    const load = useCallback(async () => {
        try {
            const next = await api<UpdateResponse>("/api/system/update");
            setData(next);
            setError(null);
        }
        catch {
            // A 403/500 here means "nothing to show"; stay silent rather than
            // replacing a rendered page with an error.
        }
    }, []);

    useEffect(() => {
        void load();
        // Poll gently: faster while a swap is in flight, calm otherwise.
        const timer = setInterval(() => { void load(); }, data?.state.status === "running" ? 15_000 : 60_000);
        return () => clearInterval(timer);
    }, [load, data?.state.status]);

    async function act(action: () => Promise<unknown>) {
        setBusy(true);
        setError(null);
        try {
            await action();
            await load();
        }
        catch (e: any) {
            setError(e?.message || "Request failed.");
        }
        setBusy(false);
    }

    if (!data)
        return null;

    const { state, history, currentSchemaVersion, retentionPolicy } = data;
    const running = state.status === "running";
    const scheduled = state.status === "scheduled" && Boolean(state.scheduledFor);
    const serving = history.find((e) => e.status === "active") || null;

    const updateNow = () => {
        if (!window.confirm(tr("Run the update now? The site stays online during the switch.")))
            return;
        void act(() => api("/api/system/update", { method: "PUT", body: JSON.stringify({ action: "update_now" }) }));
    };

    const schedule = () => {
        const at = scheduleAt ? Date.parse(scheduleAt) : NaN;
        if (!Number.isFinite(at) || at <= Date.now()) {
            setError(tr("Enter a valid future date and time."));
            return;
        }
        setShowSchedule(false);
        void act(() => api("/api/system/update", { method: "PUT", body: JSON.stringify({ action: "schedule", scheduled_for: new Date(at).toISOString() }) }));
    };

    const cancel = () => void act(() => api("/api/system/update", { method: "DELETE" }));
    const checkAgain = () => void act(() => api("/api/system/update", { method: "POST", body: JSON.stringify({ action: "check" }) }));

    const rollback = (entry: HistoryEntry) => {
        const recorded = entry.schemaVersionAfter;
        // Migrations are forward-only, so an older release meeting a newer
        // database is the dangerous case. Say so plainly before asking.
        if (currentSchemaVersion !== null && recorded !== null && currentSchemaVersion !== recorded) {
            const warned = window.confirm(tr("Rolling back to {version} runs code written for database schema {recorded}, but this database is on schema {live}. Migrations are forward-only: the older release cannot undo them, and it will NOT overwrite your live data with the database snapshot. Continue?",
                { version: entry.version, recorded: String(recorded), live: String(currentSchemaVersion) }));
            if (!warned)
                return;
        }
        else if (!window.confirm(tr("Roll the site back to {version}?", { version: entry.version }))) {
            return;
        }
        void act(() => api("/api/system/update", { method: "PUT", body: JSON.stringify({ action: "rollback", target_release_id: entry.id }) }));
    };

    return (<div className="space-y-5">
        <section>
            <p className="ry-eyebrow">{tr("System")}</p>
            <h1 className="text-[23px] text-rm-dark mb-1">{tr("Update history")}</h1>
            <p className="text-sm text-rm-muted">{tr("Installed releases, the database schema each one ran against, and one-click rollback to a previous release.")}</p>
        </section>

        <div className="rm-admin-card p-4">
            <div className="flex flex-wrap items-center gap-3">
                <span className={`shrink-0 ${running ? "rm-badge rm-badge-green" : state.status === "failed" ? "rm-badge rm-badge-red" : state.updateAvailable ? "rm-badge" : "rm-badge rm-badge-green"}`}>
                    {running ? tr("Updating…") : scheduled ? tr("Update scheduled") : state.status === "failed" ? tr("Update failed") : state.updateAvailable ? tr("Update available") : tr("Up to date")}
                </span>
                <p className="text-sm flex-1 min-w-0 overflow-wrap break-words">
                    {running
                        ? tr("The blue-green update is running; the site stays online.")
                        : scheduled && state.scheduledFor
                            ? <>{tr("Update scheduled")} · <span dir="ltr">{new Date(state.scheduledFor).toLocaleString()}</span></>
                            : state.updateAvailable
                                ? tr("A new version of Rayomand CMS ({version}) can be installed without downtime.", { version: state.latestVersion || state.latestRef || "?" })
                                : tr("This installation is on the newest version the update service knows about.")}
                </p>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:shrink-0">
                    {state.updateAvailable && !running && !scheduled ? (
                        <>
                            <button className="rm-btn rm-btn-primary whitespace-nowrap" onClick={updateNow} disabled={busy}>{busy ? tr("Updating…") : tr("Update now")}</button>
                            <button className="rm-btn rm-btn-secondary whitespace-nowrap" onClick={() => setShowSchedule(!showSchedule)} disabled={busy}>{tr("Schedule update")}</button>
                        </>
                    ) : null}
                    {scheduled ? (
                        <button className="rm-btn rm-btn-secondary whitespace-nowrap" onClick={cancel} disabled={busy}>{tr("Cancel schedule")}</button>
                    ) : null}
                    <button className="rm-btn rm-btn-ghost whitespace-nowrap" onClick={checkAgain} disabled={busy || running}>{tr("Check again")}</button>
                </div>
            </div>

            {showSchedule && !running ? (
                <div className="flex flex-wrap items-end gap-2 mt-3 pt-3 border-t border-rm-border/60">
                    <label className="text-sm flex-1 min-w-52">
                        <span className="block text-xs text-rm-muted mb-1">{tr("Schedule for")}</span>
                        <input type="datetime-local" className="rm-input" dir="ltr" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)}/>
                    </label>
                    <button className="rm-btn rm-btn-primary" onClick={schedule} disabled={busy}>{tr("Schedule update")}</button>
                </div>
            ) : null}

            <p className="text-xs text-rm-muted mt-2 flex flex-wrap gap-x-4 gap-y-1">
                <span>{tr("Installed version")}: <span dir="ltr">{state.currentVersion}</span></span>
                {state.latestVersion ? <span>{tr("Latest version")}: <span dir="ltr">{state.latestVersion}</span></span> : null}
                <span>{tr("Database schema")}: <span dir="ltr">{currentSchemaVersion === null ? tr("unknown") : String(currentSchemaVersion)}</span></span>
                <span>{tr("Release retention")}: {tr("{0} previous releases, {1} days", { "0": String(retentionPolicy?.maxPrevious ?? 3), "1": String(retentionPolicy?.maxAgeDays ?? 60) })}</span>
                {state.releaseNotesUrl ? <a className="text-rm-blue hover:underline" href={state.releaseNotesUrl} target="_blank" rel="noreferrer">{tr("Release notes")}</a> : null}
            </p>
            {state.lastResult && !state.lastResult.ok ? (
                <p className="text-xs text-rm-dark mt-1">{tr("Last error")}: {state.lastResult.message}</p>
            ) : null}
            {error ? <p className="text-xs text-rm-dark mt-2" dir="ltr">{error}</p> : null}
        </div>

        <div className="rm-admin-card p-5 overflow-x-auto">
            <h3 className="font-semibold text-sm mb-3">{tr("Installed releases")}</h3>
            {history.length === 0 ? (
                <p className="text-sm text-rm-muted">{tr("No releases recorded yet. The history starts filling in with the first update this installer performs.")}</p>
            ) : (
                <table className="w-full text-sm min-w-[640px]">
                    <thead>
                        <tr className="text-xs text-rm-muted text-left">
                            <th className="py-2 pe-3">{tr("Version")}</th>
                            <th className="py-2 pe-3">{tr("Ref / commit")}</th>
                            <th className="py-2 pe-3">{tr("Installed")}</th>
                            <th className="py-2 pe-3">{tr("Schema")}</th>
                            <th className="py-2 pe-3">{tr("Size")}</th>
                            <th className="py-2 pe-3">{tr("Database backup")}</th>
                            <th className="py-2 pe-3">{tr("Status")}</th>
                            <th className="py-2"></th>
                        </tr>
                    </thead>
                    <tbody>
                        {history.map((entry) => {
                            const isActive = serving?.id === entry.id;
                            const canRollback = !isActive && entry.status !== "failed" && !running;
                            return (<tr key={entry.id}>
                                <td className="py-2 pe-3 font-medium" dir="ltr">{entry.version}</td>
                                <td className="py-2 pe-3 text-rm-muted" dir="ltr">{entry.ref || "—"}{entry.sha ? ` · ${entry.sha}` : ""}</td>
                                <td className="py-2 pe-3 text-rm-muted whitespace-nowrap">{entry.installedAt ? new Date(entry.installedAt).toLocaleString() : "—"}</td>
                                <td className="py-2 pe-3 text-rm-muted whitespace-nowrap" dir="ltr">
                                    {entry.schemaVersionAfter === null ? "—" : `${entry.schemaVersionBefore ?? "?"}→${entry.schemaVersionAfter}`}
                                </td>
                                <td className="py-2 pe-3 text-rm-muted whitespace-nowrap">{formatSize(entry.sizeBytes)}</td>
                                <td className="py-2 pe-3 text-rm-muted">
                                    {entry.dbBackupPath
                                        ? <span className="rm-badge rm-badge-green">{tr("Available")}</span>
                                        : <span className="rm-badge">{tr("None")}</span>}
                                </td>
                                <td className="py-2 pe-3 whitespace-nowrap">
                                    <span className={statusTone(entry.status)}>{tr(STATUS_LABEL[entry.status] || entry.status)}</span>
                                </td>
                                <td className="py-2 text-right">
                                    {canRollback ? (
                                        <button className="rm-btn rm-btn-secondary whitespace-nowrap" onClick={() => rollback(entry)} disabled={busy}>{tr("Roll back to this version")}</button>
                                    ) : isActive ? (
                                        <span className="text-xs text-rm-muted">{tr("Serving now")}</span>
                                    ) : null}
                                </td>
                            </tr>);
                        })}
                    </tbody>
                </table>
            )}
            <p className="text-xs text-rm-muted mt-3">
                {tr("Rolling back never restores the database. Migrations are forward-only, so an older release runs against the current schema; a pre-update snapshot stays on disk for an operator to apply deliberately.")}
            </p>
        </div>

        <p className="text-xs text-rm-muted">
            {tr("Emergency rollback over SSH: sudo bash scripts/rollback-release.sh --list, then --to <release id>.")}
        </p>
    </div>);
}