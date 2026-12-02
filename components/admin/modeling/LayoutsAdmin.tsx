"use client";

import { useI18n } from "@/components/LanguageProvider";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import type { LayoutDefinition } from "@/lib/modeling/layouts";
import { EmptyState, Notice, PageHeader, Spinner } from "../ui";

export default function LayoutsAdmin() {
  const { t: tr } = useI18n();
  const [items, setItems] = useState<LayoutDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setItems(await api<LayoutDefinition[]>("/api/modeling/layouts")); }
    catch (cause: any) { setError(cause.message); }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function remove(layout: LayoutDefinition) {
    if (!confirm(tr("Delete this layout? Existing references will no longer render."))) return;
    setDeleting(layout.id);
    setError("");
    try {
      await api(`/api/modeling/layouts/${layout.id}`, { method: "DELETE" });
      setItems((current) => current.filter((item) => item.id !== layout.id));
    } catch (cause: any) { setError(cause.message); }
    setDeleting(null);
  }

  return (
    <div>
      <PageHeader title={tr("Layout Builder")} action={<Link className="rm-btn rm-btn-primary" href="/studio/layouts/new">{tr("Create layout")}</Link>}/>
      {error && <Notice type="error">{tr(error)}</Notice>}
      {loading ? <Spinner/> : items.length === 0 ? (
        <EmptyState>{tr("No layouts yet. Create a layout with reusable regions and blocks.")}</EmptyState>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {items.map((layout) => (
            <article key={layout.id} className="rm-admin-card p-4 flex flex-col gap-3">
              <div>
                <h2 className="font-semibold text-rm-dark">{layout.label}</h2>
                <p className="text-xs text-rm-muted break-all" dir="ltr">{layout.machine_name}</p>
              </div>
              {layout.description && <p className="text-sm text-rm-muted">{layout.description}</p>}
              <div className="text-xs text-rm-muted">{tr("{0} regions · {1} blocks", {
                "0": layout.regions.length,
                "1": layout.regions.reduce((total, region) => total + region.blocks.length, 0),
              })}</div>
              <div className="flex flex-wrap gap-1">
                {layout.regions.map((region) => <span key={region.id} className="ry-badge text-[11px]">{region.label}</span>)}
              </div>
              <div className="flex gap-2 pt-1 mt-auto">
                <Link className="rm-btn rm-btn-secondary" href={`/studio/layouts/${layout.id}`}>{tr("Edit")}</Link>
                <button className="rm-btn rm-btn-danger" disabled={deleting === layout.id} onClick={() => void remove(layout)}>{deleting === layout.id ? tr("Deleting…") : tr("Delete")}</button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
