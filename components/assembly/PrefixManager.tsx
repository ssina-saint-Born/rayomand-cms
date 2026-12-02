"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { api } from "@/lib/client";
import { Card, EmptyState, Notice, Spinner } from "@/components/admin/ui";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";
import type { AssemblyPrefix } from "@/lib/assembly/prefixes";

const LABEL_MAX = 80;
const SLUG_MAX = 100;
const ORDER_MAX = 1_000_000;

interface PrefixForum {
  id: number;
  title: string;
  slug: string;
  status: string;
}

interface PrefixDraft {
  forumId: number | null;
  label: string;
  slug: string;
  color: string;
  sortOrder: number;
  active: boolean;
  required: boolean;
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error || "Something went wrong.");
}

function blankDraft(): PrefixDraft {
  return { forumId: null, label: "", slug: "", color: "#64748b", sortOrder: 0, active: true, required: false };
}

function slugifyLabel(value: string) {
  return value.trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, "");
}

function badgeStyle(color: string): CSSProperties | undefined {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return undefined;
  const value = Number.parseInt(color.slice(1), 16);
  const red = value >> 16;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  const lightness = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return { backgroundColor: color, borderColor: color, color: lightness > 0.62 ? "#111827" : "#ffffff" };
}

export default function PrefixManager() {
  const { t: tr } = useAssemblyI18n();
  const [prefixes, setPrefixes] = useState<AssemblyPrefix[]>([]);
  const [forums, setForums] = useState<PrefixForum[]>([]);
  const [scope, setScope] = useState("all");
  const [draft, setDraft] = useState<PrefixDraft>(blankDraft);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [slugEdited, setSlugEdited] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const data = await api<{ prefixes: AssemblyPrefix[]; forums: PrefixForum[] }>(
        "/api/assembly/prefixes?manage=1",
        signal ? { signal } : undefined,
      );
      if (!signal?.aborted) {
        setPrefixes(Array.isArray(data.prefixes) ? data.prefixes : []);
        setForums(Array.isArray(data.forums) ? data.forums : []);
      }
    } catch (reason) {
      if (!signal?.aborted) setError(errorMessage(reason));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey]);

  const visible = useMemo(() => prefixes.filter((prefix) => {
    if (scope === "all") return true;
    if (scope === "global") return prefix.forumId === null;
    return prefix.forumId === Number(scope);
  }), [prefixes, scope]);

  const forumName = useCallback((forumId: number | null) => {
    if (forumId === null) return tr("Global");
    return forums.find((forum) => forum.id === forumId)?.title || tr(`Forum #${forumId}`);
  }, [forums, tr]);

  const resetDraft = () => {
    setDraft(blankDraft());
    setEditingId(null);
    setSlugEdited(false);
  };

  const edit = (prefix: AssemblyPrefix) => {
    setEditingId(prefix.id);
    setSlugEdited(true);
    setDraft({
      forumId: prefix.forumId,
      label: prefix.label,
      slug: prefix.slug,
      color: prefix.color || "#64748b",
      sortOrder: prefix.sortOrder,
      active: prefix.active,
      required: prefix.required,
    });
    setScope(prefix.forumId === null ? "global" : String(prefix.forumId));
    setMessage("");
    setError("");
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const label = draft.label.trim();
    const slug = draft.slug.trim();
    if (!label || !slug || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const payload = { ...draft, label, slug };
      await api("/api/assembly/prefixes", {
        method: "POST",
        body: JSON.stringify({ action: editingId ? "update" : "create", id: editingId || undefined, ...payload }),
      });
      setMessage(editingId ? tr("Prefix updated") : tr("Prefix created"));
      resetDraft();
      setRefreshKey((current) => current + 1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (prefix: AssemblyPrefix) => {
    if (busy || !confirm(tr("Delete prefix “{0}”? Existing discussions keep their label.", { "0": prefix.label }))) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/api/assembly/prefixes", { method: "POST", body: JSON.stringify({ action: "delete", id: prefix.id }) });
      if (editingId === prefix.id) resetDraft();
      setMessage(tr("Prefix deleted"));
      setRefreshKey((current) => current + 1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const move = async (prefix: AssemblyPrefix, direction: -1 | 1) => {
    if (busy) return;
    const scoped = prefixes.filter((item) => item.forumId === prefix.forumId);
    const index = scoped.findIndex((item) => item.id === prefix.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= scoped.length) return;
    const ids = scoped.map((item) => item.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/api/assembly/prefixes", {
        method: "POST",
        body: JSON.stringify({ action: "reorder", forumId: prefix.forumId, ids }),
      });
      setMessage(tr("Prefix order saved"));
      setRefreshKey((current) => current + 1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return <div data-testid="assembly-prefix-manager">
    {error ? <Notice type="error">{error}</Notice> : null}
    {message ? <Notice type="success">{message}</Notice> : null}
    <Card title={editingId ? tr("Edit prefix") : tr("Create prefix")}>
      <form onSubmit={save} className="grid gap-3">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <label>{tr("Scope")}
            <select className="ry-input" data-testid="assembly-prefix-scope" value={draft.forumId === null ? "global" : String(draft.forumId)} disabled={busy} onChange={(event) => setDraft({ ...draft, forumId: event.target.value === "global" ? null : Number(event.target.value) })}>
              <option value="global">{tr("Global (all forums)")}</option>
              {forums.map((forum) => <option key={forum.id} value={forum.id}>{forum.title}{forum.status === "active" ? "" : ` (${tr(forum.status)})`}</option>)}
            </select>
          </label>
          <label>{tr("Label")}
            <input className="ry-input" data-testid="assembly-prefix-label" value={draft.label} maxLength={LABEL_MAX} required disabled={busy} onChange={(event) => {
              const label = event.target.value;
              setDraft({ ...draft, label, slug: slugEdited ? draft.slug : slugifyLabel(label) });
            }} />
          </label>
          <label>{tr("Slug")}
            <input className="ry-input" data-testid="assembly-prefix-slug" value={draft.slug} maxLength={SLUG_MAX} required disabled={busy} onChange={(event) => { setSlugEdited(true); setDraft({ ...draft, slug: event.target.value }); }} placeholder={tr("lowercase-letters-and-hyphens")} />
          </label>
          <label>{tr("Color")}
            <span className="flex items-center gap-2">
              <input className="ry-input" type="color" data-testid="assembly-prefix-color" value={draft.color} disabled={busy} onChange={(event) => setDraft({ ...draft, color: event.target.value })} />
              <code>{draft.color}</code>
            </span>
          </label>
          <label>{tr("Order")}
            <input className="ry-input" type="number" min={0} max={ORDER_MAX} step={10} data-testid="assembly-prefix-order" value={draft.sortOrder} disabled={busy} onChange={(event) => setDraft({ ...draft, sortOrder: Number(event.target.value) })} />
          </label>
        </div>
        <div className="flex gap-4 flex-wrap">
          <label className="flex items-center gap-2"><input type="checkbox" data-testid="assembly-prefix-active" checked={draft.active} disabled={busy} onChange={(event) => setDraft({ ...draft, active: event.target.checked })} />{tr("Active")}</label>
          <label className="flex items-center gap-2"><input type="checkbox" data-testid="assembly-prefix-required" checked={draft.required} disabled={busy} onChange={(event) => setDraft({ ...draft, required: event.target.checked })} />{tr("Required")}</label>
        </div>
        <p className="text-xs text-rm-muted">{tr("Global prefixes are available in every forum. Inactive prefixes remain here but cannot be selected for new topics.")}</p>
        <div className="flex gap-2">
          <button type="submit" className="rm-btn primary" data-testid="assembly-prefix-save" disabled={busy || !draft.label.trim() || !draft.slug.trim()}>{tr(editingId ? "Update prefix" : "Create prefix")}</button>
          {editingId ? <button type="button" className="rm-btn" disabled={busy} onClick={resetDraft}>{tr("Cancel")}</button> : null}
        </div>
      </form>
    </Card>
    <Card title={tr("Topic prefixes")} className="mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <label className="flex-1">{tr("Scope")}
          <select className="ry-input" data-testid="assembly-prefix-filter" value={scope} disabled={busy} onChange={(event) => setScope(event.target.value)}>
            <option value="all">{tr("All scopes")}</option>
            <option value="global">{tr("Global (all forums)")}</option>
            {forums.map((forum) => <option key={forum.id} value={forum.id}>{forum.title}{forum.status === "active" ? "" : ` (${tr(forum.status)})`}</option>)}
          </select>
        </label>
        <span className="text-sm text-rm-muted">{tr("Showing")} {visible.length} {tr("of")} {prefixes.length}</span>
      </div>
      {loading ? <Spinner /> : visible.length ? <div className="overflow-x-auto"><table className="rm-table">
        <thead><tr><th>{tr("Order")}</th><th>{tr("Prefix")}</th><th>{tr("Scope")}</th><th>{tr("Status")}</th><th>{tr("Required")}</th><th>{tr("Actions")}</th></tr></thead>
        <tbody>{visible.map((prefix) => {
          const scoped = prefixes.filter((item) => item.forumId === prefix.forumId);
          const index = scoped.findIndex((item) => item.id === prefix.id);
          return <tr key={prefix.id} data-testid={`assembly-prefix-${prefix.id}`}>
            <td>{prefix.sortOrder}</td>
            <td><span className="ry-assembly-tag" style={badgeStyle(prefix.color)}>{prefix.label}</span><div className="text-xs text-rm-muted"><code>{prefix.slug}</code></div></td>
            <td>{forumName(prefix.forumId)}</td>
            <td>{prefix.active ? tr("Active") : tr("Inactive")}</td>
            <td>{prefix.required ? tr("Yes") : tr("No")}</td>
            <td><div className="flex gap-2 flex-wrap">
              <button type="button" className="rm-btn small" data-testid={`assembly-prefix-edit-${prefix.id}`} disabled={busy} onClick={() => edit(prefix)}>{tr("Edit")}</button>
              <button type="button" className="rm-btn small" aria-label={`${tr("Move up")}: ${prefix.label}`} disabled={busy || index <= 0} onClick={() => void move(prefix, -1)}>{tr("Move up")}</button>
              <button type="button" className="rm-btn small" aria-label={`${tr("Move down")}: ${prefix.label}`} disabled={busy || index < 0 || index >= scoped.length - 1} onClick={() => void move(prefix, 1)}>{tr("Move down")}</button>
              <button type="button" className="rm-btn small" data-testid={`assembly-prefix-delete-${prefix.id}`} disabled={busy} onClick={() => void remove(prefix)}>{tr("Delete")}</button>
            </div></td>
          </tr>;
        })}</tbody>
      </table></div> : <EmptyState>{tr(prefixes.length ? "No prefixes exist in this scope." : "No topic prefixes have been created.")}</EmptyState>}
      {error && !loading ? <button type="button" className="rm-btn mt-3" onClick={() => setRefreshKey((current) => current + 1)}>{tr("Retry")}</button> : null}
    </Card>
  </div>;
}
