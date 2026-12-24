"use client";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/components/LanguageProvider";
import { api } from "@/lib/client";

interface UpdateState {
    currentVersion: string;
    latestVersion: string | null;
    latestRef: string | null;
    // Exact upstream commit when the update tracks a branch; kept in sync with
    // lib/system/updater.ts so the banner never reads a field the API dropped.
    latestSha?: string | null;
    releaseNotesUrl: string | null;
    updateAvailable: boolean;
    lastError: string | null;
    status: "idle" | "running" | "scheduled" | "success" | "failed";
    scheduledFor: string | null;
    lastResult: { at: string; ok: boolean; message: string } | null;
}

// Studio dashboard banner for the zero-downtime updater. Renders nothing for
// anyone who is not looking at an available update, a running update, a live
// schedule or the most recent failure — the route itself is admin-only, and
// the page that mounts this banner is server-gated to administrators.
export default function UpdateBanner() {
    const { t: tr } = useI18n();
    const [state, setState] = useState<UpdateState | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showSchedule, setShowSchedule] = useState(false);
    const [scheduleAt, setScheduleAt] = useState("");

    const load = useCallback(async () => {
        try {
            const data = await api<{ state: UpdateState }>("/api/system/update");
            setState(data.state || null);
            setError(null);
        }
        catch {
            // 403/500 here means "nothing to show"; stay silent.
            setState(null);
        }
    }, []);

    useEffect(() => {
        void load();
        const timer = setInterval(() => { void load(); }, 60_000);
        return () => clearInterval(timer);
    }, [load]);

    if (!state)
        return null;
    const { status, updateAvailable, scheduledFor, lastError, currentVersion, latestVersion, releaseNotesUrl, lastResult } = state;
    const running = status === "running";
    const scheduled = status === "scheduled" && Boolean(scheduledFor);
    const failed = status === "failed";
    if (!running && !scheduled && !failed && !updateAvailable)
        return null;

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

    return (<div className="rm-admin-card p-4 mb-5 min-w-0 max-w-full" role="status" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3 min-w-0 max-w-full">
        <span className={`rm-badge shrink-0 ${running ? "" : failed ? "rm-badge-red" : "rm-badge-green"}`}>
          {running ? tr("Updating…") : scheduled ? tr("Update scheduled") : failed ? tr("Update failed") : tr("Update available")}
        </span>
        <p className="text-sm flex-1 min-w-0 basis-full sm:basis-0 sm:min-w-0 break-words max-w-full">
          {running
            ? tr("The blue-green update is running; the site stays online.")
            : scheduled && scheduledFor
                ? <>{tr("Update scheduled")} · <span dir="ltr">{new Date(scheduledFor).toLocaleString()}</span></>
                : failed
                    ? (lastResult?.message || lastError || tr("Update failed"))
                    : tr("A new version of Rayomand CMS ({version}) can be installed without downtime.", { version: latestVersion || state.latestRef || "?" })}
        </p>
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          {updateAvailable && !running && !scheduled ? (
            <>
              <button className="rm-btn rm-btn-primary max-w-full" onClick={updateNow} disabled={busy}>{busy ? tr("Updating…") : tr("Update now")}</button>
              <button className="rm-btn rm-btn-secondary max-w-full" onClick={() => setShowSchedule(!showSchedule)} disabled={busy}>{tr("Schedule update")}</button>
            </>
          ) : null}
          {scheduled ? (
            <button className="rm-btn rm-btn-secondary max-w-full" onClick={cancel} disabled={busy}>{tr("Cancel schedule")}</button>
          ) : null}
          <button className="rm-btn rm-btn-ghost max-w-full" onClick={checkAgain} disabled={busy || running}>{tr("Check again")}</button>
        </div>
      </div>

      {showSchedule && !running ? (
        <div className="flex flex-wrap items-end gap-2 mt-3 pt-3 border-t border-rm-border/60 min-w-0 max-w-full">
          <label className="text-sm flex-1 min-w-[180px] max-w-full">
            <span className="block text-xs text-rm-muted mb-1">{tr("Schedule for")}</span>
            <input type="datetime-local" className="rm-input w-full max-w-full" dir="ltr" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)}/>
          </label>
          <button className="rm-btn rm-btn-primary max-w-full" onClick={schedule} disabled={busy}>{tr("Schedule update")}</button>
        </div>
      ) : null}

      <p className="text-xs text-rm-muted mt-2 flex flex-wrap gap-x-4 gap-y-1 min-w-0 max-w-full break-words">
        <span className="max-w-full break-words">{tr("Installed version")}: <span dir="ltr">{currentVersion}</span></span>
        {latestVersion ? <span className="max-w-full break-words">{tr("Latest version")}: <span dir="ltr">{latestVersion}</span></span> : null}
        {releaseNotesUrl ? <a className="text-rm-blue hover:underline max-w-full break-words" href={releaseNotesUrl} target="_blank" rel="noreferrer">{tr("Release notes")}</a> : null}
        {lastResult && !lastResult.ok ? <span className="text-rm-dark max-w-full break-words">{tr("Last error")}: {lastResult.message}</span> : null}
        <a className="text-rm-blue hover:underline max-w-full break-words" href="/studio/updates">{tr("Update history")}</a>
      </p>

      {error ? <p className="text-xs mt-2 text-rm-dark max-w-full break-words" dir="ltr">{error}</p> : null}
    </div>);
}