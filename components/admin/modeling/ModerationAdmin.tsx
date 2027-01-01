"use client";
import { useI18n } from "@/components/LanguageProvider";
import { apiFetch } from "@/lib/client";
import { useEffect, useState, useCallback } from "react";
import { blocksToPlainText, RenderBlocks } from "@/lib/blocks";
import type { Block } from "@/lib/types";
import type { LayoutDefinition } from "@/lib/modeling/layouts";

interface PendingItem { entityTable: string; entityId: number; title: string; state: string; contentTypeId: number | null; }
interface Transition { id: number; label: string; to_state: string; allowed: boolean; reason?: string; }
interface WorkingRevision { id: number; title: string; content: Block[]; excerpt: string; snapshot: Record<string, unknown>; }
interface Detail {
  currentState: string;
  publishedState: boolean;
  liveTitle: string;
  liveContent: Block[];
  liveExcerpt: string;
  workingRevision: WorkingRevision | null;
  validTransitions: Transition[];
}

export default function ModerationAdmin() {
  const { t: tr } = useI18n();
  const [items, setItems] = useState<PendingItem[]>([]);
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [layouts, setLayouts] = useState<LayoutDefinition[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const [pendingResponse, layoutsResponse] = await Promise.all([
        fetch("/api/modeling/moderation/pending"),
        fetch("/api/modeling/layouts").catch(() => null),
      ]);
      const data = await pendingResponse.json();
      if (!pendingResponse.ok) {
        setError(data?.error || tr("Could not load pending moderation items."));
        return;
      }
      setItems(data.items || data);
      if (layoutsResponse?.ok) setLayouts(await layoutsResponse.json());
    }
    catch {
      setError(tr("Could not load pending moderation items."));
    }
  }, [tr]);
  useEffect(() => { load(); }, [load]);

  async function viewDetail(item: PendingItem) {
    const key = `${item.entityTable}-${item.entityId}`;
    setError("");
    try {
      const r = await fetch(`/api/modeling/moderation/${item.entityTable}/${item.entityId}`);
      const data = await r.json();
      if (!r.ok) { setError(data.error || tr("Could not load moderation detail")); return; }
      setDetails((current) => ({ ...current, [key]: data }));
    }
    catch {
      setError(tr("Could not load moderation detail"));
    }
  }

  async function apply(item: PendingItem, transition: Transition) {
    const key = `${item.entityTable}-${item.entityId}`;
    setBusy(`${key}-${transition.id}`);
    setError("");
    try {
      const r = await apiFetch(`/api/modeling/moderation/${item.entityTable}/${item.entityId}/transition`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          transition_id: transition.id,
          ...(details[key]?.workingRevision ? { revision_id: details[key].workingRevision!.id } : {}),
        }),
      });
      const data = await r.json();
      if (!r.ok) { setError(data.error || tr("Transition failed")); return; }
      await load();
      const refreshed = await fetch(`/api/modeling/moderation/${item.entityTable}/${item.entityId}`);
      if (refreshed.ok) {
        const detail = await refreshed.json();
        setDetails((current) => ({ ...current, [key]: detail }));
      }
    }
    catch {
      setError(tr("Transition failed"));
    }
    finally {
      setBusy("");
    }
  }

  return (
    <div className="p-6 max-w-5xl">
      <h1 className="text-xl font-bold mb-4">{tr("Moderation Inbox")}</h1>
      {error && <div className="text-red-600 mb-4" role="alert">{error}</div>}
      {items.length === 0 ? (
        <p className="text-gray-500">{tr("No pending moderation items.")}</p>
      ) : (
        <ul className="space-y-3">
          {items.map((it) => {
            const key = `${it.entityTable}-${it.entityId}`;
            const detail = details[key];
            const working = detail?.workingRevision;
            const changedFields = detail && working ? [
              detail.liveTitle !== working.title ? tr("Title") : "",
              (JSON.stringify(detail.liveContent) !== JSON.stringify(working.content)
                || blocksToPlainText(detail.liveContent, layouts) !== blocksToPlainText(working.content, layouts)) ? tr("Content") : "",
              detail.liveExcerpt !== working.excerpt ? tr("Excerpt") : "",
            ].filter(Boolean) : [];
            return (
              <li key={key} className="border rounded p-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{it.title}</div>
                    <div className="text-sm text-gray-500">{it.entityTable} #{it.entityId} · {tr("Current state")}: {it.state}</div>
                  </div>
                  <button className="bg-blue-600 text-white rounded px-3 py-1 text-sm shrink-0" onClick={() => viewDetail(it)}>{tr("View")}</button>
                </div>
                {detail && (
                  <div className="mt-3 border-t pt-3 space-y-3">
                    <p className="text-sm text-gray-600">
                      {tr("Published state")}: {detail.publishedState ? tr("Published") : tr("Not published")}
                    </p>
                    {changedFields.length > 0 && (
                      <p className="text-xs text-rm-muted">
                        {tr("Changed fields")}: {changedFields.join(", ")}
                      </p>
                    )}
                    <div className="grid gap-3 md:grid-cols-2">
                      <section className="rounded border border-rm-border p-3 bg-rm-gray">
                        <h3 className="text-xs font-semibold text-rm-muted mb-2">{tr("Live preview")}</h3>
                        <h4 className="font-semibold text-rm-dark mb-2">{detail.liveTitle || tr("(untitled)")}</h4>
                        {detail.liveContent.length > 0
                          ? <RenderBlocks blocks={detail.liveContent} layouts={layouts}/>
                          : <p className="text-sm text-rm-muted">{tr("No content.")}</p>}
                        {detail.liveExcerpt && <p className="mt-2 text-sm text-rm-muted whitespace-pre-line">{detail.liveExcerpt}</p>}
                      </section>
                      <section className="rounded border border-rm-blue p-3">
                        <h3 className="text-xs font-semibold text-rm-blue mb-2">
                          {working ? `${tr("Working preview")} · #${working.id}` : tr("Working preview")}
                        </h3>
                        {working ? <>
                          <h4 className="font-semibold text-rm-dark mb-2">{working.title || tr("(untitled)")}</h4>
                          {working.content.length > 0
                            ? <RenderBlocks blocks={working.content} layouts={layouts}/>
                            : <p className="text-sm text-rm-muted">{tr("No content.")}</p>}
                          {working.excerpt && <p className="mt-2 text-sm text-rm-muted whitespace-pre-line">{working.excerpt}</p>}
                        </> : <p className="text-sm text-rm-muted">{tr("No working revision is available.")}</p>}
                      </section>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {detail.validTransitions.map((transition) => (
                        <button
                          key={transition.id}
                          className="rm-btn rm-btn-secondary rm-btn-sm"
                          disabled={!transition.allowed || Boolean(busy) || (it.entityTable === "posts" && !working)}
                          title={transition.reason}
                          onClick={() => apply(it, transition)}
                        >
                          {busy === `${key}-${transition.id}` ? tr("Working…") : tr(transition.label)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
