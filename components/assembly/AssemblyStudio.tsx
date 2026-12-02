"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";
import AssemblyPhraseProvider, { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";
import PhraseManager from "@/components/assembly/PhraseManager";
import PrefixManager from "@/components/assembly/PrefixManager";
import SettingsTransfer from "@/components/assembly/SettingsTransfer";
import {
  ASSEMBLY_ACCESS_LEVELS,
  ASSEMBLY_GROUP_CANS,
  ASSEMBLY_SETTINGS_DEFAULTS,
  type AssemblySettings,
} from "@/lib/assembly/types";

type Dict = Record<string, any>;
type Translate = (label: string) => string;
type Tab = "overview" | "forums" | "moderation" | "reports" | "prefixes" | "members" | "groups" | "email" | "phrases" | "transfer" | "settings";
type ModerationStatus = "pending" | "spam";
type ReportStatus = "open" | "resolved" | "all";
type ReportItemType = "" | "topic" | "post";
type EmailStatus = "pending" | "failed" | "sent";
type MutationRunner = (path: string, body: unknown, success: string | ((result: Dict) => string)) => Promise<boolean>;

const REPORT_PAGE_SIZE = 20;
const REPORT_REASON_LABELS: Record<string, string> = {
  spam: "Spam",
  harassment: "Harassment",
  inappropriate: "Inappropriate content",
  off_topic: "Off topic",
  misinformation: "Misinformation",
  copyright: "Copyright concern",
  other: "Other",
};

interface ModerationData {
  topics: Dict[];
  posts: Dict[];
}

interface MemberData {
  items: Dict[];
  total: number;
}

interface EmailData {
  stats: { pending: number; sent: number; failed: number };
  items: Dict[];
}

interface ReportData {
  items: Dict[];
  total: number;
}

interface MemberFilters {
  query: string;
  groupId: string;
  status: string;
}

const BUILT_IN_GROUPS: Dict[] = [
  { id: 1, name: "administrators", access: "full" },
  { id: 2, name: "moderators", access: "moderator" },
  { id: 3, name: "members", access: "standard" },
  { id: 4, name: "guests", access: "read" },
  { id: 5, name: "customers", access: "standard" },
];

const TABS: Array<[Tab, string]> = [
  ["overview", "Overview"],
  ["forums", "Forums"],
  ["moderation", "Moderation"],
  ["reports", "Reports"],
  ["prefixes", "Topic prefixes"],
  ["members", "Members"],
  ["groups", "Groups"],
  ["email", "Email"],
  ["phrases", "Phrases"],
  ["transfer", "Transfer"],
  ["settings", "Settings"],
];

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error || "Something went wrong.");
}

function plainText(value: unknown) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function formatDate(value: unknown) {
  if (!value) return "—";
  const numeric = typeof value === "number" ? value : Number(value);
  const date = new Date(Number.isFinite(numeric) && numeric > 0 ? (numeric < 1_000_000_000_000 ? numeric * 1000 : numeric) : String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
}

function humanize(key: string) {
  return key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`).replace(/^./, (letter) => letter.toUpperCase());
}

function allGroups(groups: unknown): Dict[] {
  const merged = new Map<number, Dict>();
  for (const group of BUILT_IN_GROUPS) merged.set(Number(group.id), group);
  if (Array.isArray(groups)) {
    for (const group of groups) {
      const id = Number(group?.id);
      if (id > 0) merged.set(id, { ...group, id });
    }
  }
  return [...merged.values()].sort((a, b) => Number(a.id) - Number(b.id));
}

function parseCans(value: unknown): Dict {
  if (typeof value === "string") {
    try { return parseCans(JSON.parse(value)); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
}

function authorName(row: Dict) {
  return plainText(row.display_name || row.username || row.guest_name || (row.user_id ? `Member #${row.user_id}` : "Guest"));
}

function topicHref(topic: Dict) {
  return topic?.slug ? `/assembly/t/${encodeURIComponent(String(topic.slug))}` : "";
}

export default function AssemblyStudio() {
  return <AssemblyPhraseProvider><AssemblyStudioContent /></AssemblyPhraseProvider>;
}

function AssemblyStudioContent() {
  const { t: tr } = useAssemblyI18n();
  const [tab, setTab] = useState<Tab>("overview");
  const [overview, setOverview] = useState<Dict | null>(null);
  const [moderation, setModeration] = useState<ModerationData>({ topics: [], posts: [] });
  const [reports, setReports] = useState<ReportData>({ items: [], total: 0 });
  const [members, setMembers] = useState<MemberData>({ items: [], total: 0 });
  const [email, setEmail] = useState<EmailData>({ stats: { pending: 0, sent: 0, failed: 0 }, items: [] });
  const [moderationStatus, setModerationStatus] = useState<ModerationStatus>("pending");
  const [reportStatus, setReportStatus] = useState<ReportStatus>("open");
  const [reportItemType, setReportItemType] = useState<ReportItemType>("");
  const [reportPage, setReportPage] = useState(0);
  const [emailStatus, setEmailStatus] = useState<EmailStatus>("pending");
  const [memberFilters, setMemberFilters] = useState<MemberFilters>({ query: "", groupId: "", status: "" });
  const [loadingTab, setLoadingTab] = useState<Tab | null>("overview");
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);

  const loadTab = useCallback(async (target: Tab, signal?: AbortSignal) => {
    setError("");
    setLoadingTab(target);
    try {
      if (target === "overview" || target === "forums" || target === "groups" || target === "settings") {
        const data = await api<Dict>("/api/assembly", signal ? { signal } : undefined);
        if (!signal?.aborted) setOverview(data);
      } else if (target === "moderation") {
        const data = await api<ModerationData>(`/api/assembly?view=moderation&status=${moderationStatus}`, signal ? { signal } : undefined);
        if (!signal?.aborted) setModeration({ topics: Array.isArray(data?.topics) ? data.topics : [], posts: Array.isArray(data?.posts) ? data.posts : [] });
      } else if (target === "reports") {
        const params = new URLSearchParams({
          status: reportStatus,
          limit: String(REPORT_PAGE_SIZE),
          offset: String(reportPage * REPORT_PAGE_SIZE),
        });
        if (reportItemType) params.set("itemType", reportItemType);
        const data = await api<ReportData>(`/api/assembly/reports?${params.toString()}`, signal ? { signal } : undefined);
        if (!signal?.aborted) setReports({ items: Array.isArray(data?.items) ? data.items : [], total: Number(data?.total || 0) });
      } else if (target === "members") {
        const params = new URLSearchParams({ view: "manage-members" });
        if (memberFilters.query) params.set("q", memberFilters.query);
        if (memberFilters.groupId) params.set("groupId", memberFilters.groupId);
        if (memberFilters.status) params.set("status", memberFilters.status);
        const data = await api<MemberData & { groups?: Dict[] }>(`/api/assembly/members?${params.toString()}`, signal ? { signal } : undefined);
        const groups = Array.isArray(data.groups)
          ? data.groups
          : await api<Dict[] | { groups?: Dict[] }>("/api/assembly/members?view=groups", signal ? { signal } : undefined).then((result) => Array.isArray(result) ? result : Array.isArray(result.groups) ? result.groups : []);
        if (!signal?.aborted) {
          setMembers({ items: Array.isArray(data?.items) ? data.items : [], total: Number(data?.total || 0) });
          setOverview((current) => ({ ...(current || {}), groups }));
        }
      } else if (target === "email") {
        const data = await api<EmailData>(`/api/assembly?view=email&status=${emailStatus}`, signal ? { signal } : undefined);
        if (!signal?.aborted) setEmail({
          stats: {
            pending: Number(data?.stats?.pending || 0),
            sent: Number(data?.stats?.sent || 0),
            failed: Number(data?.stats?.failed || 0),
          },
          items: Array.isArray(data?.items) ? data.items : [],
        });
      }
    } catch (loadError) {
      if (!signal?.aborted) setError(errorMessage(loadError));
    } finally {
      if (!signal?.aborted) setLoadingTab((current) => current === target ? null : current);
    }
  }, [emailStatus, memberFilters, moderationStatus, reportItemType, reportPage, reportStatus]);

  useEffect(() => {
    const controller = new AbortController();
    void loadTab(tab, controller.signal);
    return () => controller.abort();
  }, [loadTab, refreshKey, tab]);

  const run = useCallback<MutationRunner>(async (path, body, success) => {
    setMessage(null);
    setSaving(true);
    try {
      const result = await api<Dict>(path, { method: "POST", body: JSON.stringify(body) });
      const text = typeof success === "function" ? success(result || {}) : success;
      setMessage({ type: "success", text: tr(text) + (result?.error ? ` · ${result.error}` : "") });
      setRefreshKey((current) => current + 1);
      return true;
    } catch (mutationError) {
      setMessage({ type: "error", text: errorMessage(mutationError) });
      return false;
    } finally {
      setSaving(false);
    }
  }, [tr]);

  const selectTab = (next: Tab) => {
    if (next === tab) return;
    setTab(next);
    setMessage(null);
    setError("");
    setLoadingTab(next);
  };

  const changeModerationStatus = (status: ModerationStatus) => {
    setModerationStatus(status);
    setError("");
    setLoadingTab("moderation");
  };

  const changeReportStatus = (status: ReportStatus) => {
    setReportStatus(status);
    setReportPage(0);
    setError("");
    setLoadingTab("reports");
  };

  const changeReportItemType = (itemType: ReportItemType) => {
    setReportItemType(itemType);
    setReportPage(0);
    setError("");
    setLoadingTab("reports");
  };

  const changeReportPage = (page: number) => {
    setReportPage(Math.max(0, page));
    setError("");
    setLoadingTab("reports");
  };

  const changeEmailStatus = (status: EmailStatus) => {
    setEmailStatus(status);
    setError("");
    setLoadingTab("email");
  };

  const changeMemberFilters = (patch: Partial<MemberFilters>) => {
    setMemberFilters((current) => ({ ...current, ...patch }));
    setError("");
    setLoadingTab("members");
  };

  return (
    <div className="rm-admin-page" data-testid="assembly-studio">
      <PageHeader title="Assembly" action={<a className="rm-btn" href="/assembly" target="_blank" rel="noreferrer">{tr("View community")}</a>} />
      {message && <Notice type={message.type}>{message.text}</Notice>}
      <div className="flex gap-2 flex-wrap my-4" role="tablist">
        {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} data-testid={`assembly-tab-${id}`} className={`rm-btn ${tab === id ? "primary" : ""}`} onClick={() => selectTab(id)}>{tr(label)}</button>)}
      </div>
      <div role="tabpanel">
        {loadingTab === tab ? <Spinner /> : error ? <div>
          <Notice type="error">{error}</Notice>
          <button type="button" className="rm-btn mt-3" onClick={() => setRefreshKey((current) => current + 1)}>{tr("Retry")}</button>
        </div> : tab === "overview" ? (
          overview ? <Overview data={overview} tr={tr} /> : <EmptyState>{tr("No assembly overview available.")}</EmptyState>
        ) : tab === "forums" ? (
          overview ? <ForumManager overview={overview} run={run} tr={tr} busy={saving} /> : <Notice type="warning">{tr("Forum information is unavailable.")}</Notice>
        ) : tab === "moderation" ? (
          <ModerationPanel data={moderation} status={moderationStatus} onStatusChange={changeModerationStatus} run={run} tr={tr} busy={saving} />
        ) : tab === "reports" ? (
          <ReportsPanel data={reports} status={reportStatus} itemType={reportItemType} page={reportPage} pageSize={REPORT_PAGE_SIZE} onStatusChange={changeReportStatus} onItemTypeChange={changeReportItemType} onPageChange={changeReportPage} run={run} tr={tr} busy={saving} />
        ) : tab === "prefixes" ? (
          <PrefixManager />
        ) : tab === "members" ? (
          <MembersPanel data={members} groups={allGroups(overview?.groups)} filters={memberFilters} onFiltersChange={changeMemberFilters} run={run} tr={tr} busy={saving} />
        ) : tab === "groups" ? (
          overview?.settings ? <GroupManager groups={overview.groups || []} run={run} tr={tr} busy={saving} /> : <Notice type="warning">{tr("You cannot manage assembly groups.")}</Notice>
        ) : tab === "email" ? (
          <EmailPanel data={email} status={emailStatus} onStatusChange={changeEmailStatus} run={run} tr={tr} busy={saving} />
        ) : tab === "phrases" ? (
          <PhraseManager />
        ) : tab === "transfer" ? (
          <SettingsTransfer />
        ) : (
          <SettingsPanel settings={overview?.settings} run={run} tr={tr} busy={saving} />
        )}
      </div>
    </div>
  );
}

function Overview({ data, tr }: { data: Dict; tr: Translate }) {
  const stats: Array<[string, string | number]> = [
    ["Forums", data.forums?.length || 0],
    ["Recent topics", data.recentTotal ?? data.recent?.length ?? 0],
    ["Members", data.memberTotal ?? data.members?.length ?? 0],
    ["Tags", data.tags?.length || 0],
    ["Unread notices", data.unread || 0],
    ["Email pending", data.email?.pending ?? "—"],
    ["Email sent", data.email?.sent ?? "—"],
    ["Email failed", data.email?.failed ?? "—"],
  ];
  return <>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {stats.map(([label, value]) => <Card key={label} title={tr(label)}>
        <div className="text-2xl font-semibold text-rm-dark" data-testid={`assembly-stat-${label.toLowerCase().replace(/\s+/g, "-")}`}>{String(value)}</div>
      </Card>)}
    </div>
    <Card title="Recent discussions" className="mt-4">
      {data.recent?.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Title")}</th><th>{tr("Forum")}</th><th>{tr("Status")}</th></tr></thead><tbody>
        {data.recent.map((topic: Dict) => <tr key={topic.id}><td>{topicHref(topic) ? <a href={topicHref(topic)} target="_blank" rel="noreferrer">{topic.title}</a> : topic.title}</td><td>{topic.forum_title || "—"}</td><td>{tr(humanize(String(topic.status || "")))}</td></tr>)}
      </tbody></table></div> : <EmptyState>{tr("No discussions yet.")}</EmptyState>}
    </Card>
  </>;
}

function ForumManager({ overview, run, tr, busy }: { overview: Dict; run: MutationRunner; tr: Translate; busy: boolean }) {
  const forums: Dict[] = Array.isArray(overview.forums) ? overview.forums : [];
  const groups = allGroups(overview.groups);
  const [title, setTitle] = useState("");
  const [parentId, setParentId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");

  const createForum = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    if (await run("/api/assembly", { action: "create-forum", title: title.trim(), parentId: Number(parentId) || 0 }, "Forum created")) {
      setTitle("");
      setParentId("");
    }
  };

  const mergeForums = async () => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    if (!confirm(tr("Merge the source forum into the target forum? This cannot be undone."))) return;
    if (await run("/api/assembly", { action: "merge-forums", sourceId: Number(sourceId), targetId: Number(targetId) }, "Forums merged")) {
      setSourceId("");
      setTargetId("");
    }
  };

  return <>
    <Card title="Create forum">
      <form className="flex gap-2 flex-wrap items-end" onSubmit={createForum}>
        <label className="flex-1">{tr("Title")}<input className="ry-input" value={title} onChange={(event) => setTitle(event.target.value)} required /></label>
        <label>{tr("Parent forum")}<select className="ry-input" value={parentId} onChange={(event) => setParentId(event.target.value)}>
          <option value="">—</option>{forums.map((forum) => <option key={forum.id} value={forum.id}>{forum.title}</option>)}
        </select></label>
        <button type="submit" className="rm-btn primary" disabled={busy || !title.trim()}>{tr("Create forum")}</button>
      </form>
    </Card>
    <Card title="Merge forums" className="mt-4">
      <div className="flex gap-2 flex-wrap items-end">
        <label>{tr("Source forum")}<select className="ry-input" value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
          <option value="">—</option>{forums.map((forum) => <option key={forum.id} value={forum.id}>{forum.title}</option>)}
        </select></label>
        <label>{tr("Target forum")}<select className="ry-input" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
          <option value="">—</option>{forums.map((forum) => <option key={forum.id} value={forum.id}>{forum.title}</option>)}
        </select></label>
        <button type="button" className="rm-btn" disabled={busy || !sourceId || !targetId || sourceId === targetId} onClick={mergeForums}>{tr("Merge forums")}</button>
      </div>
    </Card>
    <Card title="Forum hierarchy and access" className="mt-4">
      {forums.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Title")}</th><th>{tr("Group access")}</th><th>{tr("Topics")}</th><th>{tr("Replies")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {forums.map((forum) => <ForumRow key={forum.id} forum={forum} groups={groups} run={run} tr={tr} busy={busy} />)}
      </tbody></table></div> : <EmptyState>{tr("No forums yet.")}</EmptyState>}
    </Card>
  </>;
}

function ForumRow({ forum, groups, run, tr, busy }: { forum: Dict; groups: Dict[]; run: MutationRunner; tr: Translate; busy: boolean }) {
  const [permissions, setPermissions] = useState<Record<string, string>>({ ...(forum.permissions || {}) });
  useEffect(() => { setPermissions({ ...(forum.permissions || {}) }); }, [forum]);
  const dirty = groups.some((group) => {
    const key = String(group.id);
    return (permissions[key] || group.access || "standard") !== (forum.permissions?.[key] || group.access || "standard");
  });

  const savePermissions = async () => {
    const next = { ...(forum.permissions || {}), ...permissions };
    if (await run("/api/assembly", { action: "update-forum", id: forum.id, permissions: next }, "Forum access saved")) setPermissions(next);
  };

  return <tr data-testid={`assembly-forum-${forum.id}`}>
    <td><span className={forum.parent_id ? "pl-4" : ""}>{forum.title}</span>{forum.status && forum.status !== "active" ? <span className="block text-xs text-rm-muted">{tr(humanize(String(forum.status)))}</span> : null}</td>
    <td><div className="flex flex-col gap-2" style={{ minWidth: 240 }}>
      {groups.map((group) => {
        const key = String(group.id);
        const value = permissions[key] || group.access || "standard";
        return <label key={key} className="flex items-center justify-between gap-3 text-sm">
          <span>{tr(group.name || `Group ${group.id}`)}</span>
          <select className="ry-input" aria-label={`${group.name || `Group ${group.id}`} access for ${forum.title}`} data-testid={`assembly-forum-access-${forum.id}-${group.id}`} value={value} disabled={busy} onChange={(event) => setPermissions((current) => ({ ...current, [key]: event.target.value }))}>
            {ASSEMBLY_ACCESS_LEVELS.map((access) => <option key={access} value={access}>{tr(humanize(access))}</option>)}
          </select>
        </label>;
      })}
    </div></td>
    <td>{forum.topics || 0}</td><td>{forum.posts || 0}</td>
    <td><div className="flex gap-2 flex-wrap">
      <button type="button" className="rm-btn small" data-testid={`assembly-forum-save-${forum.id}`} disabled={busy || !dirty} onClick={savePermissions}>{tr("Save access")}</button>
      <button type="button" className="rm-btn small" disabled={busy} onClick={() => { if (confirm(tr("Delete this forum and its discussions?"))) void run("/api/assembly", { action: "delete-forum", id: forum.id }, "Forum deleted"); }}>{tr("Delete")}</button>
    </div></td>
  </tr>;
}

function ModerationPanel({ data, status, onStatusChange, run, tr, busy }: { data: ModerationData; status: ModerationStatus; onStatusChange: (status: ModerationStatus) => void; run: MutationRunner; tr: Translate; busy: boolean }) {
  const label = status === "pending" ? "Pending" : "Spam";
  return <div data-testid="assembly-moderation-queue">
    <div className="flex gap-2 flex-wrap mb-4">
      {(["pending", "spam"] as ModerationStatus[]).map((value) => <button key={value} type="button" aria-pressed={status === value} data-testid={`assembly-moderation-${value}`} className={`rm-btn ${status === value ? "primary" : ""}`} onClick={() => onStatusChange(value)}>{tr(value === "pending" ? "Pending" : "Spam")}</button>)}
    </div>
    <Card title={`${tr(label)} ${tr("topics")}`}>
      {data.topics.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Title")}</th><th>{tr("Author")}</th><th>{tr("Status")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {data.topics.map((topic) => <tr key={topic.id} data-testid={`assembly-moderation-topic-${topic.id}`}>
          <td>{topicHref(topic) ? <a href={topicHref(topic)} target="_blank" rel="noreferrer">{topic.title}</a> : topic.title}<div className="text-xs text-rm-muted">{formatDate(topic.created_at)}</div></td>
          <td>{authorName(topic)}</td><td>{tr(humanize(String(topic.status || status)))}</td>
          <td><ModerationActions kind="topic" row={topic} run={run} tr={tr} busy={busy} /></td>
        </tr>)}
      </tbody></table></div> : <EmptyState>{tr(`No ${status} topics.`)}</EmptyState>}
    </Card>
    <Card title={`${tr(label)} ${tr("replies")}`} className="mt-4">
      {data.posts.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Reply")}</th><th>{tr("Topic")}</th><th>{tr("Author")}</th><th>{tr("Status")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {data.posts.map((post) => <tr key={post.id} data-testid={`assembly-moderation-post-${post.id}`}>
          <td><div className="max-w-xl">{plainText(post.body).slice(0, 180) || "—"}</div><div className="text-xs text-rm-muted">{formatDate(post.created_at)}</div></td>
          <td>{post.topic_slug ? <a href={`/assembly/t/${encodeURIComponent(String(post.topic_slug))}#post-${post.id}`} target="_blank" rel="noreferrer">{post.topic_title || tr("View reply")}</a> : post.topic_title || "—"}</td>
          <td>{authorName(post)}</td><td>{tr(humanize(String(post.status || status)))}</td>
          <td><ModerationActions kind="post" row={post} run={run} tr={tr} busy={busy} /></td>
        </tr>)}
      </tbody></table></div> : <EmptyState>{tr(`No ${status} replies.`)}</EmptyState>}
    </Card>
  </div>;
}

function ModerationActions({ kind, row, run, tr, busy }: { kind: "topic" | "post"; row: Dict; run: MutationRunner; tr: Translate; busy: boolean }) {
  const action = (value: "approved" | "spam") => run(
    "/api/assembly/topics",
    kind === "topic" ? { action: "topic-flag", id: row.id, flag: "status", value } : { action: "post-status", id: row.id, status: value },
    value === "approved" ? "Approved" : "Marked as spam",
  );
  return <div className="flex gap-2 flex-wrap">
    <button type="button" className="rm-btn small" data-testid={`assembly-${kind}-${row.id}-approve`} disabled={busy || row.status === "approved"} onClick={() => void action("approved")}>{tr("Approve")}</button>
    <button type="button" className="rm-btn small" data-testid={`assembly-${kind}-${row.id}-spam`} disabled={busy || row.status === "spam"} onClick={() => void action("spam")}>{tr("Spam")}</button>
  </div>;
}

function ReportsPanel({ data, status, itemType, page, pageSize, onStatusChange, onItemTypeChange, onPageChange, run, tr, busy }: {
  data: ReportData;
  status: ReportStatus;
  itemType: ReportItemType;
  page: number;
  pageSize: number;
  onStatusChange: (status: ReportStatus) => void;
  onItemTypeChange: (itemType: ReportItemType) => void;
  onPageChange: (page: number) => void;
  run: MutationRunner;
  tr: Translate;
  busy: boolean;
}) {
  const totalPages = Math.max(1, Math.ceil(data.total / pageSize));
  const first = data.total ? page * pageSize + 1 : 0;
  const last = Math.min((page + 1) * pageSize, data.total);

  const resolve = async (report: Dict) => {
    const success = await run("/api/assembly/reports", {
      action: "resolve",
      id: report.id,
      note: String(report.note || "").trim(),
      unapprove: report.unapprove === true,
    }, (result) => result.unapproved ? "Report resolved and item unapproved" : "Report resolved");
    if (success && status === "open" && report.status === "open" && data.items.length === 1 && page > 0) onPageChange(page - 1);
  };

  return <div data-testid="assembly-reports-queue">
    <Card title="Report queue">
      <div className="flex gap-3 flex-wrap items-end justify-between mb-4">
        <div className="flex gap-2 flex-wrap" role="group" aria-label={tr("Report status")}>
          {(["open", "resolved", "all"] as ReportStatus[]).map((value) => <button key={value} type="button" aria-pressed={status === value} data-testid={`assembly-report-status-${value}`} className={`rm-btn ${status === value ? "primary" : ""}`} onClick={() => onStatusChange(value)}>{tr(value === "open" ? "Open" : value === "resolved" ? "Resolved" : "All")}</button>)}
        </div>
        <label>{tr("Item type")}<select className="ry-input" data-testid="assembly-report-item-type" value={itemType} onChange={(event) => onItemTypeChange(event.target.value as ReportItemType)}>
          <option value="">{tr("All items")}</option>
          <option value="topic">{tr("Topics")}</option>
          <option value="post">{tr("Replies")}</option>
        </select></label>
      </div>
      <p className="text-sm text-rm-muted" data-testid="assembly-reports-summary">{tr("Showing")} {first}–{last} {tr("of")} {data.total}</p>
      {data.items.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Reporter")}</th><th>{tr("Item")}</th><th>{tr("Reason")}</th><th>{tr("Details")}</th><th>{tr("Date")}</th><th>{tr("Status")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {data.items.map((report) => <ReportRow key={report.id} report={report} onResolve={resolve} tr={tr} busy={busy} />)}
      </tbody></table></div> : <EmptyState>{tr(status === "all" ? "No reports found." : `No ${status} reports.`)}</EmptyState>}
      <div className="flex gap-2 items-center justify-between flex-wrap mt-4" data-testid="assembly-reports-pagination">
        <span className="text-sm text-rm-muted">{tr("Page")} {page + 1} {tr("of")} {totalPages}</span>
        <div className="flex gap-2">
          <button type="button" className="rm-btn" data-testid="assembly-reports-previous" disabled={busy || page === 0} onClick={() => onPageChange(page - 1)}>{tr("Previous")}</button>
          <button type="button" className="rm-btn" data-testid="assembly-reports-next" disabled={busy || page + 1 >= totalPages} onClick={() => onPageChange(page + 1)}>{tr("Next")}</button>
        </div>
      </div>
    </Card>
  </div>;
}

function ReportRow({ report, onResolve, tr, busy }: { report: Dict; onResolve: (report: Dict) => Promise<void>; tr: Translate; busy: boolean }) {
  const [note, setNote] = useState("");
  const [unapprove, setUnapprove] = useState(false);
  const typeLabel = report.item_type === "topic" ? "Topic" : "Reply";
  const title = plainText(report.item_title) || `${typeLabel} #${report.item_id}`;
  const href = typeof report.item_url === "string" && report.item_url.startsWith("/assembly/") ? report.item_url : "";
  const reporter = plainText(report.reporter_display_name || report.reporter_username || (report.user_id ? `Member #${report.user_id}` : "Unknown reporter"));
  const reporterPath = report.reporter_username ? `/assembly/members/${encodeURIComponent(String(report.reporter_username))}` : "";
  const reason = REPORT_REASON_LABELS[String(report.reason || "")] || humanize(String(report.reason || ""));
  const isOpen = report.status === "open";

  useEffect(() => {
    setNote("");
    setUnapprove(false);
  }, [report.id, report.status]);

  return <tr data-testid={`assembly-report-row-${report.id}`}>
    <td>{reporterPath ? <a href={reporterPath} target="_blank" rel="noreferrer">{reporter}</a> : reporter}</td>
    <td><div className="max-w-xs break-words">{href ? <a href={href} target="_blank" rel="noreferrer">{title}</a> : title}</div><div className="text-xs text-rm-muted">{tr(typeLabel)} #{report.item_id}</div></td>
    <td>{reason ? tr(reason) : "—"}</td>
    <td><div className="max-w-md whitespace-pre-wrap break-words">{plainText(report.details) || "—"}</div></td>
    <td>{formatDate(report.created_at)}{report.resolved_at ? <div className="text-xs text-rm-muted">{tr("Resolved")}: {formatDate(report.resolved_at)}</div> : null}</td>
    <td>{tr(humanize(String(report.status || "open")))}</td>
    <td>{isOpen ? <form className="flex flex-col gap-2" style={{ minWidth: 240 }} onSubmit={(event) => { event.preventDefault(); void onResolve({ ...report, note, unapprove }); }}>
      <label className="text-xs">{tr("Resolution note (optional)")}<textarea className="ry-input" rows={2} maxLength={1000} data-testid={`assembly-report-note-${report.id}`} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} /></label>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid={`assembly-report-unapprove-${report.id}`} checked={unapprove} disabled={busy} onChange={(event) => setUnapprove(event.target.checked)} />{tr("Unapprove item")}</label>
      <button type="submit" className="rm-btn small" data-testid={`assembly-report-resolve-${report.id}`} disabled={busy}>{tr("Resolve")}</button>
    </form> : "—"}</td>
  </tr>;
}

function MembersPanel({ data, groups, filters, onFiltersChange, run, tr, busy }: { data: MemberData; groups: Dict[]; filters: MemberFilters; onFiltersChange: (patch: Partial<MemberFilters>) => void; run: MutationRunner; tr: Translate; busy: boolean }) {
  const [query, setQuery] = useState(filters.query);
  useEffect(() => { setQuery(filters.query); }, [filters.query]);
  return <>
    <Card title="Manage members">
      <form className="flex gap-2 flex-wrap items-end" onSubmit={(event) => { event.preventDefault(); onFiltersChange({ query: query.trim() }); }}>
        <label className="flex-1">{tr("Search members")}<input className="ry-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr("Name or username")} /></label>
        <label>{tr("Group")}<select className="ry-input" value={filters.groupId} onChange={(event) => onFiltersChange({ groupId: event.target.value })}>
          <option value="">{tr("All groups")}</option>{groups.map((group) => <option key={group.id} value={group.id}>{tr(group.name || `Group ${group.id}`)}</option>)}
        </select></label>
        <label>{tr("Status")}<select className="ry-input" value={filters.status} onChange={(event) => onFiltersChange({ status: event.target.value })}>
          <option value="">{tr("All statuses")}</option>{["active", "inactive", "banned"].map((status) => <option key={status} value={status}>{tr(humanize(status))}</option>)}
        </select></label>
        <button type="submit" className="rm-btn">{tr("Search")}</button>
      </form>
    </Card>
    <Card title="Member profiles" className="mt-4">
      <p className="text-sm text-rm-muted">{tr("Showing")} {data.items.length} {tr("of")} {data.total}</p>
      {data.items.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Member")}</th><th>{tr("Contact")}</th><th>{tr("Status")}</th><th>{tr("Group")}</th><th>{tr("Statistics")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {data.items.map((profile) => <MemberRow key={profile.user_id} profile={profile} groups={groups} run={run} tr={tr} busy={busy} />)}
      </tbody></table></div> : <EmptyState>{tr("No member profiles found.")}</EmptyState>}
    </Card>
  </>;
}

function MemberRow({ profile, groups, run, tr, busy }: { profile: Dict; groups: Dict[]; run: MutationRunner; tr: Translate; busy: boolean }) {
  const [status, setStatus] = useState(String(profile.status || "active"));
  const [groupId, setGroupId] = useState(String(profile.group_id || 3));
  useEffect(() => {
    setStatus(String(profile.status || "active"));
    setGroupId(String(profile.group_id || 3));
  }, [profile]);
  const dirty = status !== String(profile.status || "active") || groupId !== String(profile.group_id || 3);
  const name = plainText(profile.display_name || profile.username || `Member #${profile.user_id}`);
  const profilePath = profile.username ? `/assembly/members/${encodeURIComponent(String(profile.username))}` : "";

  return <tr data-testid={`assembly-member-${profile.user_id}`}>
    <td>{profilePath ? <a href={profilePath} target="_blank" rel="noreferrer">{name}</a> : name}<div className="text-xs text-rm-muted">{profile.title || `@${profile.username || profile.user_id}`}</div></td>
    <td>{profile.email || "—"}<div className="text-xs text-rm-muted">{profile.role || "—"}</div></td>
    <td><select className="ry-input" aria-label={`${name} status`} data-testid={`assembly-member-status-${profile.user_id}`} value={status} disabled={busy} onChange={(event) => setStatus(event.target.value)}>
      {["active", "inactive", "banned"].map((value) => <option key={value} value={value}>{tr(humanize(value))}</option>)}
    </select></td>
    <td><select className="ry-input" aria-label={`${name} group`} data-testid={`assembly-member-group-${profile.user_id}`} value={groupId} disabled={busy} onChange={(event) => setGroupId(event.target.value)}>
      {groups.map((group) => <option key={group.id} value={group.id}>{tr(group.name || `Group ${group.id}`)}</option>)}
    </select></td>
    <td>{profile.topics || 0} {tr("topics")}<div className="text-xs text-rm-muted">{profile.posts || 0} {tr("replies")} · {profile.points || 0} {tr("points")}</div></td>
    <td><div className="flex gap-2 flex-wrap">
      <button type="button" className="rm-btn small" data-testid={`assembly-member-save-${profile.user_id}`} disabled={busy || !dirty} onClick={() => void run("/api/assembly/members", { action: "update-profile", userId: profile.user_id, profile: { status, group_id: Number(groupId) } }, "Member profile saved")}>{tr("Save")}</button>
      <button type="button" className="rm-btn small" data-testid={`assembly-member-rebuild-${profile.user_id}`} disabled={busy} onClick={() => void run("/api/assembly/members", { action: "rebuild-stats", userId: profile.user_id }, "Member statistics rebuilt")}>{tr("Rebuild stats")}</button>
    </div></td>
  </tr>;
}

function GroupManager({ groups, run, tr, busy }: { groups: Dict[]; run: MutationRunner; tr: Translate; busy: boolean }) {
  const blank = (): Dict => ({ name: "", access: "standard", description: "", user_title: "", role: "", color: "", visible: true, secondary: true, is_default: false, cans: {} });
  const [draft, setDraft] = useState<Dict>(blank);
  const [editingId, setEditingId] = useState<number | null>(null);

  const edit = (group: Dict) => {
    setEditingId(Number(group.id));
    setDraft({ ...blank(), ...group, id: Number(group.id), visible: !!group.visible, secondary: !!group.secondary, is_default: !!group.is_default, cans: parseCans(group.cans) });
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!String(draft.name || "").trim()) return;
    const group = { ...draft, name: String(draft.name).trim() };
    const success = await run("/api/assembly/members", { action: "save-group", id: editingId || undefined, group }, editingId ? "Group updated" : "Group saved");
    if (success) {
      setDraft(blank());
      setEditingId(null);
    }
  };

  return <>
    <Card title={editingId ? "Edit group" : "Create group"}>
      <form onSubmit={save}>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <label>{tr("Group name")}<input className="ry-input" data-testid="assembly-group-name" value={draft.name || ""} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required /></label>
          <label>{tr("Access")}<select className="ry-input" value={draft.access || "standard"} onChange={(event) => setDraft({ ...draft, access: event.target.value })}>
            {ASSEMBLY_ACCESS_LEVELS.map((access) => <option key={access} value={access}>{tr(humanize(access))}</option>)}
          </select></label>
          <label>{tr("User title")}<input className="ry-input" value={draft.user_title || ""} onChange={(event) => setDraft({ ...draft, user_title: event.target.value })} /></label>
          <label>{tr("Role")}<input className="ry-input" value={draft.role || ""} onChange={(event) => setDraft({ ...draft, role: event.target.value })} /></label>
          <label>{tr("Color")}<input className="ry-input" type="color" value={draft.color || "#64748b"} onChange={(event) => setDraft({ ...draft, color: event.target.value })} /></label>
          <label>{tr("Description")}<input className="ry-input" value={draft.description || ""} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
        </div>
        <div className="flex gap-4 flex-wrap my-4">
          {(["visible", "secondary", "is_default"] as const).map((key) => <label key={key} className="flex items-center gap-2"><input type="checkbox" checked={!!draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })} />{tr(humanize(key))}</label>)}
        </div>
        <fieldset className="border border-rm-border rounded p-3">
          <legend className="px-1 text-sm font-medium">{tr("Group permissions")}</legend>
          <div className="grid gap-2 md:grid-cols-3 xl:grid-cols-4">
            {ASSEMBLY_GROUP_CANS.map((can) => <label key={can} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!draft.cans?.[can]} onChange={(event) => setDraft({ ...draft, cans: { ...(draft.cans || {}), [can]: event.target.checked } })} />{tr(humanize(can))}</label>)}
          </div>
        </fieldset>
        <div className="flex gap-2 mt-4">
          <button type="submit" className="rm-btn primary" data-testid="assembly-group-save" disabled={busy || !String(draft.name || "").trim()}>{tr(editingId ? "Update group" : "Add group")}</button>
          {editingId ? <button type="button" className="rm-btn" disabled={busy} onClick={() => { setEditingId(null); setDraft(blank()); }}>{tr("Cancel")}</button> : null}
        </div>
      </form>
    </Card>
    <Card title="User groups" className="mt-4">
      {groups.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Name")}</th><th>{tr("Access")}</th><th>{tr("Title")}</th><th>{tr("Permissions")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {groups.map((group) => <GroupRow key={group.id} group={group} groups={groups} onEdit={edit} run={run} tr={tr} busy={busy} />)}
      </tbody></table></div> : <EmptyState>{tr("No custom groups.")}</EmptyState>}
    </Card>
  </>;
}

function GroupRow({ group, groups, onEdit, run, tr, busy }: { group: Dict; groups: Dict[]; onEdit: (group: Dict) => void; run: MutationRunner; tr: Translate; busy: boolean }) {
  const [mergeInto, setMergeInto] = useState("3");
  const builtIn = Number(group.id) <= 5;
  const targets = groups.filter((candidate) => Number(candidate.id) !== Number(group.id));
  const target = targets.find((candidate) => String(candidate.id) === mergeInto) || targets[0];
  return <tr data-testid={`assembly-group-${group.id}`}>
    <td>{group.name}<div className="text-xs text-rm-muted">{group.description || "—"}</div></td>
    <td>{tr(humanize(String(group.access || "standard")))}</td><td>{group.user_title || "—"}</td>
    <td>{Object.values(parseCans(group.cans)).filter(Boolean).length} {tr("enabled")}</td>
    <td><div className="flex gap-2 flex-wrap items-end">
      <button type="button" className="rm-btn small" disabled={busy} onClick={() => onEdit(group)}>{tr("Edit")}</button>
      {!builtIn ? <>
        <select className="ry-input" aria-label={`Merge ${group.name} into`} value={target ? String(target.id) : ""} disabled={busy || !targets.length} onChange={(event) => setMergeInto(event.target.value)}>
          {targets.map((candidate) => <option key={candidate.id} value={candidate.id}>{tr(candidate.name || `Group ${candidate.id}`)}</option>)}
        </select>
        <button type="button" className="rm-btn small" disabled={busy || !target} onClick={() => {
          if (confirm(tr(`Delete ${group.name} and move its members to ${target?.name || "members"}?`))) void run("/api/assembly/members", { action: "delete-group", id: group.id, mergeInto: Number(target?.id || 3) }, "Group deleted");
        }}>{tr("Delete")}</button>
      </> : null}
    </div></td>
  </tr>;
}

function EmailPanel({ data, status, onStatusChange, run, tr, busy }: { data: EmailData; status: EmailStatus; onStatusChange: (status: EmailStatus) => void; run: MutationRunner; tr: Translate; busy: boolean }) {
  const [limit, setLimit] = useState(20);
  const flush = () => run("/api/assembly", { action: "flush-email", limit }, (result) => `Email queue flushed: ${Number(result.sent || 0)} sent, ${Number(result.failed || 0)} failed.`);
  return <>
    <div className="grid gap-4 md:grid-cols-3">
      {(["pending", "sent", "failed"] as EmailStatus[]).map((value) => <Card key={value} title={tr(humanize(value))}>
        <div className="text-2xl font-semibold text-rm-dark" data-testid={`assembly-email-stat-${value}`}>{data.stats[value]}</div>
      </Card>)}
    </div>
    <Card title="Email queue" className="mt-4">
      <div className="flex gap-2 flex-wrap items-end justify-between mb-4">
        <div className="flex gap-2 flex-wrap">
          {(["pending", "failed", "sent"] as EmailStatus[]).map((value) => <button key={value} type="button" aria-pressed={status === value} data-testid={`assembly-email-${value}`} className={`rm-btn ${status === value ? "primary" : ""}`} onClick={() => onStatusChange(value)}>{tr(humanize(value))} ({data.stats[value]})</button>)}
        </div>
        <div className="flex gap-2 items-end">
          <label>{tr("Flush limit")}<input className="ry-input" type="number" min={1} max={100} value={limit} onChange={(event) => setLimit(Math.max(1, Math.min(100, Number(event.target.value) || 20)))} /></label>
          <button type="button" className="rm-btn primary" data-testid="assembly-email-flush" disabled={busy || data.stats.pending === 0} onClick={() => void flush()}>{tr("Flush pending")}</button>
        </div>
      </div>
      {data.items.length ? <div className="overflow-x-auto"><table className="rm-table"><thead><tr><th>{tr("Recipient")}</th><th>{tr("Subject")}</th><th>{tr("Context")}</th><th>{tr("Attempts")}</th><th>{tr("Created")}</th><th>{tr("Status")}</th><th>{tr("Actions")}</th></tr></thead><tbody>
        {data.items.map((item) => <tr key={item.id} data-testid={`assembly-email-row-${item.id}`}>
          <td>{item.to_email}</td>
          <td>{item.subject || "—"}{item.error ? <div className="text-xs text-rm-red">{plainText(item.error)}</div> : null}<div className="text-xs text-rm-muted max-w-xl">{plainText(item.body).slice(0, 160)}</div></td>
          <td>{item.context || "general"}</td><td>{item.attempts || 0}</td><td>{formatDate(item.created_at)}</td><td>{tr(humanize(String(item.status || status)))}</td>
          <td><button type="button" className="rm-btn small" data-testid={`assembly-email-retry-${item.id}`} disabled={busy || item.status !== "failed"} onClick={() => void run("/api/assembly", { action: "retry-email", id: item.id }, "Email queued for retry")}>{tr("Retry")}</button></td>
        </tr>)}
      </tbody></table></div> : <EmptyState>{tr(`No ${status} emails.`)}</EmptyState>}
    </Card>
  </>;
}

function SettingsPanel({ settings, run, tr, busy }: { settings: AssemblySettings | null | undefined; run: MutationRunner; tr: Translate; busy: boolean }) {
  const [draft, setDraft] = useState<AssemblySettings>({ ...ASSEMBLY_SETTINGS_DEFAULTS });
  useEffect(() => { if (settings) setDraft({ ...ASSEMBLY_SETTINGS_DEFAULTS, ...settings }); }, [settings]);
  if (!settings) return <Notice type="warning">{tr("You cannot change assembly settings.")}</Notice>;

  const toggles: Array<[keyof AssemblySettings, string]> = [
    ["enabled", "Enabled"], ["moderation", "Moderation"], ["guestPosting", "Guest posting"],
    ["subscriptions", "Subscriptions"], ["bookmarks", "Bookmarks"], ["reactions", "Reactions"],
    ["mentions", "Mentions"], ["revisions", "Revisions"], ["activity", "Activity"],
    ["emailQueue", "Email queue"], ["showOnline", "Show online"], ["showStatistics", "Show statistics"],
    ["sendSubscriptions", "Send subscriptions"], ["sendMentions", "Send mentions"],
    ["topicSitemap", "Topic sitemap"], ["forumSitemap", "Forum sitemap"], ["memberSitemaps", "Member sitemaps"], ["feeds", "Feeds"],
  ];
  const numbers: Array<{ key: keyof AssemblySettings; label: string; min?: number; max?: number }> = [
    { key: "topicsPerPage", label: "Topics per page", min: 1, max: 100 },
    { key: "postsPerPage", label: "Posts per page", min: 1, max: 100 },
    { key: "questionPostsPerPage", label: "Question posts per page", min: 1, max: 100 },
    { key: "threadedPostsPerPage", label: "Threaded posts per page", min: 1, max: 100 },
    { key: "threadedNesting", label: "Threaded nesting", min: 1, max: 10 },
    { key: "searchMaxResults", label: "Search results limit", min: 1 },
    { key: "editWindowMinutes", label: "Edit window (minutes)", min: 0 },
    { key: "deleteWindowMinutes", label: "Delete window (minutes)", min: 0 },
    { key: "minTitleLength", label: "Minimum title length", min: 1 },
    { key: "minBodyLength", label: "Minimum reply length", min: 0 },
    { key: "defaultLayout", label: "Default layout", min: 1 },
  ];
  const antiSpamNumbers: Array<{ key: keyof AssemblySettings; label: string; min: number; max: number }> = [
    { key: "postCooldownSeconds", label: "Post cooldown (seconds)", min: 0, max: 86_400 },
    { key: "guestCooldownSeconds", label: "Guest cooldown (seconds)", min: 0, max: 86_400 },
    { key: "maxLinksPerPost", label: "Maximum links per post", min: 0, max: 100 },
  ];
  const attachmentNumbers: Array<{ key: keyof AssemblySettings; label: string; min: number; max: number }> = [
    { key: "attachmentMaxMb", label: "Maximum attachment size (MB)", min: 1, max: 20 },
    { key: "attachmentsPerPost", label: "Attachments per post", min: 1, max: 10 },
  ];
  const numberInput = ({ key, label, min, max }: { key: keyof AssemblySettings; label: string; min?: number; max?: number }) => <label key={key}>{tr(label)}<input className="ry-input" type="number" min={min} max={max} step={1} data-testid={`assembly-setting-${key}`} value={typeof draft[key] === "number" ? Number(draft[key]) : ""} onChange={(event) => setDraft({ ...draft, [key]: Number(event.target.value) })} /></label>;
  const dirty = JSON.stringify(draft) !== JSON.stringify({ ...ASSEMBLY_SETTINGS_DEFAULTS, ...settings });

  return <Card title="Assembly settings">
    <form onSubmit={(event) => { event.preventDefault(); void run("/api/assembly", { action: "settings", settings: draft }, "Settings saved"); }}>
      <fieldset className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <legend className="px-1 mb-2 font-medium">{tr("Features")}</legend>
        {toggles.map(([key, label]) => <label key={key} className="flex items-center gap-2">
          <input type="checkbox" data-testid={`assembly-setting-${key}`} checked={!!draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })} />{tr(label)}
        </label>)}
      </fieldset>
      <fieldset className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 mt-5">
        <legend className="px-1 mb-2 font-medium">{tr("Pagination and limits")}</legend>
        {numbers.map(numberInput)}
      </fieldset>
      <fieldset className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 mt-5">
        <legend className="px-1 mb-2 font-medium">{tr("Anti-spam")}</legend>
        {antiSpamNumbers.map(numberInput)}
        <label>{tr("Blocked terms (comma separated)")}<textarea className="ry-input" rows={3} maxLength={200} data-testid="assembly-setting-blockedTerms" value={draft.blockedTerms || ""} onChange={(event) => setDraft({ ...draft, blockedTerms: event.target.value })} placeholder={tr("spam, scam, unwanted phrase")} /></label>
      </fieldset>
      <fieldset className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 mt-5">
        <legend className="px-1 mb-2 font-medium">{tr("Attachments")}</legend>
        {attachmentNumbers.map(numberInput)}
      </fieldset>
      <div className="grid gap-3 md:grid-cols-2 mt-5">
        <label>{tr("Current theme")}<input className="ry-input" data-testid="assembly-setting-currentTheme" value={draft.currentTheme || ""} onChange={(event) => setDraft({ ...draft, currentTheme: event.target.value })} /></label>
      </div>
      <div className="flex gap-2 mt-4">
        <button type="submit" className="rm-btn primary" data-testid="assembly-settings-save" disabled={busy || !dirty}>{tr("Save settings")}</button>
        <button type="button" className="rm-btn" disabled={busy} onClick={() => setDraft({ ...ASSEMBLY_SETTINGS_DEFAULTS })}>{tr("Reset to defaults")}</button>
      </div>
    </form>
  </Card>;
}
