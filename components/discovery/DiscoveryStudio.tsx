"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/client";
import { useAdminUser } from "@/components/admin/AdminFrame";
import { useI18n } from "@/components/LanguageProvider";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";

type Dict = Record<string, any>;
type Translate = (label: string, values?: Record<string, string | number>) => string;
type EntityKind = "post" | "page" | "product" | "term" | "user";
type DefaultKind = "post" | "page" | "product" | "category" | "tag" | "user";
type BotKey = "search" | "rest" | "adsbot" | "google_extended" | "gptbot" | "ccbot";
type BotPolicy = Record<BotKey, "allow" | "block">;
type TabId = "overview" | "profiles" | "redirects" | "links" | "schema" | "ai" | "indexnow" | "bots" | "defaults" | "plans" | "representations";

interface Paged<T> {
  items: T[];
  pagination: { page: number; per_page: number; total: number; pages: number };
}

interface SettingsData extends Dict {
  enabled: boolean;
  defaults: Record<DefaultKind, { robots_index: "inherit" | "index" | "noindex"; robots_follow: boolean }>;
  redirects_enabled: boolean;
  llms_enabled: boolean;
  schema_aggregation_enabled: boolean;
  news_enabled: boolean;
  video_enabled: boolean;
  shop_in_sitemap: boolean;
  inspector_enabled: boolean;
  indexnow_enabled: boolean;
  indexnow_key: string;
  sitemap_page_size: number;
  site_representation: "organization" | "person" | "both";
  person_user_id: number;
  organization: { mastodon: string };
  robots: { max_snippet: number; max_video_preview: number; max_image_preview: "large" | "none" | number; bots: BotPolicy };
  analysis: { locale: string; target_words: number; cornerstone_target_words: number; meta_description_target: number; meta_description_max: number; max_keyphrase_words: number };
  ai: { enabled: boolean; translation_service_id: number; daily_limit: number; max_content_characters: number };
}

const ENTITY_KINDS: EntityKind[] = ["post", "page", "product", "term", "user"];
const DEFAULT_KINDS: DefaultKind[] = ["post", "page", "product", "category", "tag", "user"];
const BOT_KEYS: BotKey[] = ["search", "rest", "adsbot", "google_extended", "gptbot", "ccbot"];
const EMPTY_ROWS: Dict[] = [];
const EMPTY_PAGED: Paged<Dict> = { items: [], pagination: { page: 1, per_page: 20, total: 0, pages: 1 } };
const DEFAULT_BOTS: BotPolicy = { search: "allow", rest: "allow", adsbot: "allow", google_extended: "allow", gptbot: "allow", ccbot: "allow" };
const INITIAL_SETTINGS: SettingsData = {
  enabled: true,
  defaults: Object.fromEntries(DEFAULT_KINDS.map((kind) => [kind, { robots_index: "inherit", robots_follow: true }])) as SettingsData["defaults"],
  redirects_enabled: false,
  llms_enabled: false,
  schema_aggregation_enabled: false,
  news_enabled: true,
  video_enabled: true,
  shop_in_sitemap: true,
  inspector_enabled: false,
  indexnow_enabled: true,
  indexnow_key: "",
  sitemap_page_size: 1000,
  site_representation: "organization",
  person_user_id: 0,
  organization: { mastodon: "" },
  robots: { max_snippet: -1, max_video_preview: -1, max_image_preview: "large", bots: DEFAULT_BOTS },
  analysis: { locale: "en", target_words: 300, cornerstone_target_words: 900, meta_description_target: 120, meta_description_max: 156, max_keyphrase_words: 4 },
  ai: { enabled: true, translation_service_id: 0, daily_limit: 20, max_content_characters: 20000 },
};
const DEFAULT_AI_STATUS: Dict = {
  advisory_only: true,
  enabled: false,
  consent: false,
  quota: { daily_limit: 0, used_today: 0, remaining: 0 },
  provider: { configured: false, name: "", model: "", error: "" },
};
const DEFAULT_INDEXNOW_STATUS: Dict = {
  enabled: false,
  configured: false,
  key_configured: false,
  origin: "",
  key_location: "",
  throttle_seconds: 120,
  throttle: { allowed: true, retry_after_seconds: 0 },
  error: "",
  submissions: [],
  jobs: [],
};
const EMPTY_SCHEMA: { bindings: Dict[]; templates: Dict[] } = { bindings: [], templates: [] };
const BULK_EXAMPLE = `[
  {
    "kind": "post",
    "id": 1,
    "profile": {
      "seo_title": "A useful search title",
      "meta_description": "A concise search summary.",
      "canonical_url": "/example",
      "robots_index": "index",
      "cornerstone": true
    },
    "keyphrases": ["primary phrase", "related phrase"]
  }
]`;

function isObject(value: unknown): value is Dict {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

function textList(value: unknown): string {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : "";
}

function numberValue(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function positiveId(value: unknown): value is number {
  return Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

function entityKey(kind: string, id: string | number): string {
  return `${kind}:${id}`;
}

function errorMessage(error: unknown, fallback: string, t: Translate): string {
  return t(error instanceof Error && error.message ? error.message : fallback);
}

function parseRecord(value: unknown): Dict {
  if (!isObject(value)) throw new Error("Invalid server response.");
  return value;
}

function parseRows(value: unknown): Dict[] {
  if (!Array.isArray(value)) throw new Error("Invalid server response.");
  return value.filter(isObject);
}

function parsePaged(value: unknown): Paged<Dict> {
  const body = parseRecord(value);
  const pager = isObject(body.pagination) ? body.pagination : {};
  return {
    items: parseRows(body.items),
    pagination: {
      page: Math.max(1, numberValue(pager.page, 1)),
      per_page: Math.max(1, numberValue(pager.per_page, 20)),
      total: Math.max(0, numberValue(pager.total, parseRows(body.items).length)),
      pages: Math.max(1, numberValue(pager.pages, 1)),
    },
  };
}

function parseBotPolicy(value: unknown): BotPolicy {
  const body = isObject(value) ? value : {};
  return Object.fromEntries(BOT_KEYS.map((key) => [key, body[key] === "block" ? "block" : "allow"])) as BotPolicy;
}

function parseSettings(value: unknown): SettingsData {
  const body = parseRecord(value);
  const robots = isObject(body.robots) ? body.robots : {};
  const analysis = isObject(body.analysis) ? body.analysis : {};
  const ai = isObject(body.ai) ? body.ai : {};
  const defaults = isObject(body.defaults) ? body.defaults : {};
  return {
    ...body,
    enabled: body.enabled !== false,
    defaults: Object.fromEntries(DEFAULT_KINDS.map((kind) => {
      const policy = isObject(defaults[kind]) ? defaults[kind] : {};
      return [kind, {
        robots_index: ["inherit", "index", "noindex"].includes(policy.robots_index) ? policy.robots_index : "inherit",
        robots_follow: policy.robots_follow !== false,
      }];
    })) as SettingsData["defaults"],
    redirects_enabled: body.redirects_enabled === true,
    llms_enabled: body.llms_enabled === true,
    schema_aggregation_enabled: body.schema_aggregation_enabled === true,
    news_enabled: body.news_enabled !== false,
    video_enabled: body.video_enabled !== false,
    shop_in_sitemap: body.shop_in_sitemap !== false,
    inspector_enabled: body.inspector_enabled === true,
    indexnow_enabled: body.indexnow_enabled === true,
    indexnow_key: text(body.indexnow_key),
    sitemap_page_size: numberValue(body.sitemap_page_size, 1000),
    site_representation: ["organization", "person", "both"].includes(body.site_representation) ? body.site_representation : "organization",
    person_user_id: Math.max(0, numberValue(body.person_user_id)),
    organization: { mastodon: text(isObject(body.organization) ? body.organization.mastodon : "") },
    robots: {
      max_snippet: numberValue(robots.max_snippet, -1),
      max_video_preview: numberValue(robots.max_video_preview, -1),
      max_image_preview: robots.max_image_preview === "large" || robots.max_image_preview === "none" ? robots.max_image_preview : numberValue(robots.max_image_preview, 0),
      bots: parseBotPolicy(robots.bots),
    },
    analysis: {
      locale: text(analysis.locale) || "en",
      target_words: numberValue(analysis.target_words, 300),
      cornerstone_target_words: numberValue(analysis.cornerstone_target_words, 900),
      meta_description_target: numberValue(analysis.meta_description_target, 120),
      meta_description_max: numberValue(analysis.meta_description_max, 156),
      max_keyphrase_words: numberValue(analysis.max_keyphrase_words, 4),
    },
    ai: {
      enabled: ai.enabled !== false,
      translation_service_id: Math.max(0, numberValue(ai.translation_service_id)),
      daily_limit: Math.max(1, numberValue(ai.daily_limit, 20)),
      max_content_characters: Math.max(150, numberValue(ai.max_content_characters, 20000)),
    },
  };
}

function parseSchemaPayload(value: unknown): { bindings: Dict[]; templates: Dict[] } {
  const body = parseRecord(value);
  return { bindings: parseRows(body.bindings), templates: parseRows(body.templates) };
}

function safeJson(value: unknown, t: Translate): string {
  try {
    return JSON.stringify(value, null, 2) ?? "null";
  } catch {
    return t("This value cannot be displayed as JSON.");
  }
}

function jsonProblem(value: string, t: Translate, expected: "any" | "object" | "array" = "any"): string {
  try {
    const parsed = JSON.parse(value);
    if (expected === "object" && !isObject(parsed)) return t("Enter a valid JSON object.");
    if (expected === "array" && !Array.isArray(parsed)) return t("Enter a valid JSON array.");
    return "";
  } catch {
    return t(expected === "array" ? "Enter valid JSON in an array." : "Enter valid JSON.");
  }
}

function parseJsonText(value: string, t: Translate, expected: "any" | "object" | "array" = "any"): unknown {
  const problem = jsonProblem(value, t, expected);
  if (problem) throw new Error(problem);
  return JSON.parse(value);
}

function safeHttpUrl(value: unknown): string {
  const candidate = text(value).trim();
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? candidate : "";
  } catch {
    return "";
  }
}

function useRemoteData<T>(path: string | null, fallback: T, parser?: (value: unknown) => T) {
  const { t } = useI18n();
  const [data, setData] = useState<T>(fallback);
  const [loading, setLoading] = useState(Boolean(path));
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const fallbackRef = useRef(fallback);
  const parserRef = useRef(parser);
  fallbackRef.current = fallback;
  parserRef.current = parser;

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    if (!path) {
      setData(fallbackRef.current);
      setLoading(false);
      setError("");
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const response = await api<unknown>(path, { signal: controller.signal, cache: "no-store" });
      if (controller.signal.aborted) return;
      const parsed = parserRef.current ? parserRef.current(response) : response as T;
      setData(parsed);
    } catch (error) {
      if (!controller.signal.aborted) setError(errorMessage(error, "Unable to load this section.", t));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [path, t]);

  useEffect(() => {
    void load();
    return () => controllerRef.current?.abort();
  }, [load, version]);

  return {
    data,
    setData,
    loading,
    error,
    setError,
    reload: () => setVersion((current) => current + 1),
    active: Boolean(path),
  };
}

function useAction() {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const run = useCallback(async <T,>(task: () => Promise<T>, successMessage: string | ((result: T) => string)): Promise<T | null> => {
    if (pending) return null;
    setPending(true);
    setError("");
    setSuccess("");
    try {
      const result = await task();
      setSuccess(t(typeof successMessage === "function" ? successMessage(result) : successMessage));
      return result;
    } catch (caught) {
      setError(errorMessage(caught, "The request could not be completed.", t));
      return null;
    } finally {
      setPending(false);
    }
  }, [pending, t]);
  return { pending, error, success, setError, setSuccess, run };
}

function ActionNotices({ error, success }: { error: string; success: string }) {
  return <>{error && <Notice type="error">{error}</Notice>}{success && <Notice type="success">{success}</Notice>}</>;
}

function Field({ label, hint, children, className = "" }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  const { t } = useI18n();
  return <label className={`block space-y-1.5 ${className}`}>
    <span className="block text-xs font-medium text-rm-muted">{t(label)}</span>
    {children}
    {hint && <span className="block text-[11px] leading-relaxed text-rm-muted">{t(hint)}</span>}
  </label>;
}

function OptionalField({ label, enabled, onToggle, children }: { label: string; enabled: boolean; onToggle: (enabled: boolean) => void; children: React.ReactNode }) {
  const { t } = useI18n();
  return <div className="space-y-2 rounded-xl border border-rm-border p-3">
    <label className="flex items-center gap-2 text-xs font-medium text-rm-dark">
      <input type="checkbox" checked={enabled} onChange={(event) => onToggle(event.target.checked)} />
      {t("Apply")} {t(label)}
    </label>
    {children}
  </div>;
}

function JsonInput({ label, value, onChange, error, rows = 8, placeholder }: { label: string; value: string; onChange: (value: string) => void; error?: string; rows?: number; placeholder?: string }) {
  const { t } = useI18n();
  return <div className="space-y-2">
    <Field label={label}>
      <textarea className="rm-input font-mono text-xs" dir="ltr" rows={rows} value={value} placeholder={placeholder ? t(placeholder) : undefined} aria-invalid={Boolean(error)} onChange={(event) => onChange(event.target.value)} />
    </Field>
    {error && <Notice type="error">{error}</Notice>}
  </div>;
}

function JsonBlock({ value, label }: { value: unknown; label?: string }) {
  const { t } = useI18n();
  return <div className="space-y-2">
    {label && <p className="text-xs font-medium text-rm-muted">{t(label)}</p>}
    <pre className="max-h-96 overflow-auto rounded-xl border border-rm-border bg-[#f6f8f2] p-4 text-xs leading-relaxed text-rm-dark" dir="ltr">{safeJson(value, t)}</pre>
  </div>;
}

function Empty({ children }: { children: string }) {
  const { t } = useI18n();
  return <EmptyState><p className="text-sm text-rm-muted">{t(children)}</p></EmptyState>;
}

function Loading({ label = "Loading…" }: { label?: string }) {
  return <Spinner label={label} />;
}

function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useI18n();
  return <div className="space-y-3"><Notice type="error">{message}</Notice>{onRetry && <button type="button" className="rm-btn rm-btn-secondary" onClick={onRetry}>{t("Try again")}</button>}</div>;
}

function CheckField({ label, checked, onChange, disabled = false, hint }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; hint?: string }) {
  const { t } = useI18n();
  return <label className="flex items-start gap-2 text-sm text-rm-dark">
    <input className="mt-0.5" type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    <span>{t(label)}{hint && <span className="block text-[11px] leading-relaxed text-rm-muted">{t(hint)}</span>}</span>
  </label>;
}

function EntityInputs({ kind, onKind, id, onId, kinds = ENTITY_KINDS }: { kind: string; onKind: (kind: string) => void; id: string; onId: (id: string) => void; kinds?: readonly string[] }) {
  const { t } = useI18n();
  return <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
    <Field label={t("Entity kind")}>
      <select className="rm-input" value={kind} onChange={(event) => onKind(event.target.value)}>
        {kinds.map((value) => <option key={value} value={value}>{t(value)}</option>)}
      </select>
    </Field>
    <Field label={t("Entity ID")}>
      <input className="rm-input" type="number" min="1" step="1" value={id} onChange={(event) => onId(event.target.value)} />
    </Field>
  </div>;
}

function PaginationControls({ pagination, onPage }: { pagination: Paged<Dict>["pagination"]; onPage: (page: number) => void }) {
  const { t } = useI18n();
  if (pagination.total === 0) return null;
  return <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
    <p className="text-xs text-rm-muted">{t("Page {0} of {1} · {2} items", { "0": pagination.page, "1": pagination.pages, "2": pagination.total })}</p>
    <div className="flex gap-2">
      <button type="button" className="rm-btn rm-btn-secondary" disabled={pagination.page <= 1} onClick={() => onPage(pagination.page - 1)}>{t("Previous")}</button>
      <button type="button" className="rm-btn rm-btn-secondary" disabled={pagination.page >= pagination.pages} onClick={() => onPage(pagination.page + 1)}>{t("Next")}</button>
    </div>
  </div>;
}

function AdminOnly() {
  const { t } = useI18n();
  return <Notice type="info">{t("This section is available to administrators only.")}</Notice>;
}

function Metric({ label, value, detail, loading, error, unavailable = false, onOpen }: { label: string; value: string; detail?: string; loading: boolean; error?: string; unavailable?: boolean; onOpen?: () => void }) {
  const { t } = useI18n();
  const content = <div className="rm-admin-card p-4 text-start">
    <p className="text-xs font-medium text-rm-muted">{t(label)}</p>
    <p className="mt-2 text-2xl font-semibold text-rm-dark">{loading ? "…" : error ? t("Unavailable") : unavailable ? t("Editor access required") : value}</p>
    {detail && <p className="mt-1 text-[11px] text-rm-muted">{t(detail)}</p>}
  </div>;
  return onOpen ? <button type="button" className="block w-full" onClick={onOpen}>{content}</button> : content;
}

function OverviewTab({ isAdmin, canEdit, onOpen }: { isAdmin: boolean; canEdit: boolean; onOpen: (tab: TabId) => void }) {
  const { t } = useI18n();
  const settings = useRemoteData<SettingsData>(isAdmin ? "/api/discovery/settings" : null, INITIAL_SETTINGS, parseSettings);
  const redirects = useRemoteData<Dict[]>(canEdit ? "/api/discovery/redirects" : null, EMPTY_ROWS, parseRows);
  const plans = useRemoteData<Dict[]>(canEdit ? "/api/discovery/plans" : null, EMPTY_ROWS, parseRows);
  const orphans = useRemoteData<Paged<Dict>>(canEdit ? "/api/discovery/workouts/orphans?per_page=1" : null, EMPTY_PAGED, parsePaged);
  const candidates = useRemoteData<Paged<Dict>>(canEdit ? "/api/discovery/workouts/orphan-candidates?per_page=1" : null, EMPTY_PAGED, parsePaged);
  const stale = useRemoteData<Paged<Dict>>(canEdit ? "/api/discovery/workouts/stale?per_page=1" : null, EMPTY_PAGED, parsePaged);
  const totalHits = redirects.data.reduce((sum, row) => sum + numberValue(row.hits), 0);
  const outputs = [
    { label: "Sitemap", path: "/sitemap.xml", enabled: settings.data.enabled },
    { label: "Robots", path: "/robots.txt", enabled: true },
    { label: "LLMs", path: "/llms.txt", enabled: settings.data.enabled && settings.data.llms_enabled },
    { label: "News sitemap", path: "/sitemap-news.xml", enabled: settings.data.enabled && settings.data.news_enabled },
    { label: "Video sitemap", path: "/sitemap-video.xml", enabled: settings.data.enabled && settings.data.video_enabled },
    { label: "Knowledge graph", path: "/discovery-graph.json", enabled: settings.data.enabled && settings.data.schema_aggregation_enabled },
  ];
  const settingRows: Array<[string, boolean]> = [
    ["Search Intelligence", settings.data.enabled],
    ["Redirects", settings.data.redirects_enabled],
    ["LLMs output", settings.data.llms_enabled],
    ["Schema aggregation", settings.data.schema_aggregation_enabled],
    ["News output", settings.data.news_enabled],
    ["Video output", settings.data.video_enabled],
    ["Inspector", settings.data.inspector_enabled],
    ["IndexNow", settings.data.indexnow_enabled],
  ];
  return <div className="space-y-5">
    <Card title={t("Workspace summary")}>
      <p className="text-sm leading-relaxed text-rm-muted">{t("Manage how your content is understood, linked, represented, and submitted to search services.")}</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Metric label={t("Redirect rules")} value={String(redirects.data.length)} detail={t("{0} recorded hits", { "0": totalHits })} loading={redirects.loading} error={redirects.error} onOpen={() => onOpen("redirects")} />
        <Metric label={t("Content plans")} value={String(plans.data.length)} loading={plans.loading} error={plans.error} onOpen={() => onOpen("plans")} />
        <Metric label={t("Exact orphans")} value={String(orphans.data.pagination.total)} loading={orphans.loading} error={orphans.error} onOpen={() => onOpen("links")} />
        <Metric label={t("Orphan candidates")} value={String(candidates.data.pagination.total)} loading={candidates.loading} error={candidates.error} onOpen={() => onOpen("links")} />
        <Metric label={t("Stale cornerstones")} value={String(stale.data.pagination.total)} loading={stale.loading} error={stale.error} onOpen={() => onOpen("links")} />
        <Metric label={t("Sitemap page size")} value={isAdmin ? String(settings.data.sitemap_page_size) : ""} unavailable={!isAdmin} loading={settings.loading} error={settings.error} onOpen={isAdmin ? () => onOpen("defaults") : undefined} />
      </div>
    </Card>
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title={t("Public outputs")}>
        <p className="mb-4 text-xs leading-relaxed text-rm-muted">{t("Open the native public endpoints. Availability depends on the saved output settings and your public site URL.")}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {outputs.map((output) => <a key={output.path} href={output.path} target="_blank" rel="noreferrer" className="rm-btn rm-btn-secondary justify-between">
            <span className="flex items-center gap-2">
              {t(output.label)}
              <span className={output.enabled ? "rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-rm-green" : "rounded-full bg-rm-gray px-2 py-0.5 text-[11px] font-medium text-rm-muted"}>{output.enabled ? t("Enabled") : t("Disabled")}</span>
            </span><code dir="ltr">{output.path}</code>
          </a>)}
        </div>
      </Card>
      <Card title={t("Settings summary")}>
        {!isAdmin ? <Notice type="info">{t("Sign in as an administrator to view the saved settings summary.")}</Notice> : settings.loading ? <Loading /> : settings.error ? <ErrorState message={settings.error} onRetry={settings.reload} /> : <dl className="divide-y divide-rm-border">
          {settingRows.map(([label, enabled]) => <div key={label} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <dt className="text-rm-muted">{t(label)}</dt><dd className={enabled ? "font-medium text-rm-green" : "font-medium text-rm-muted"}>{enabled ? t("Enabled") : t("Disabled")}</dd>
          </div>)}
        </dl>}
      </Card>
    </div>
  </div>;
}

function parseBulkItems(source: string, t: Translate): Dict[] {
  const parsed = parseJsonText(source, t, "array") as unknown[];
  if (!parsed.length || parsed.length > 100) throw new Error(t("Enter between 1 and 100 entity items."));
  return parsed.map((value, index) => {
    if (!isObject(value) || !ENTITY_KINDS.includes(value.kind) || !positiveId(value.id)) throw new Error(t("Entity item {0} must have a valid kind and ID.", { "0": index + 1 }));
    if (value.profile !== undefined && !isObject(value.profile)) throw new Error(t("Entity item {0} has an invalid profile.", { "0": index + 1 }));
    if (value.keyphrases !== undefined && (!Array.isArray(value.keyphrases) || value.keyphrases.some((phrase) => typeof phrase !== "string"))) throw new Error(t("Entity item {0} has invalid keyphrases.", { "0": index + 1 }));
    return value;
  });
}

function parseEntityLines(source: string, t: Translate): Array<{ kind: EntityKind; id: number }> {
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 100) throw new Error(t("Enter between 1 and 100 entity lines."));
  return lines.map((line, index) => {
    const match = line.match(/^(post|page|product|term|user)\s*(?:[:,/]\s*|\s+)(\d+)$/i);
    if (!match || !positiveId(Number(match[2]))) throw new Error(t("Line {0} must use the format post:12.", { "0": index + 1 }));
    return { kind: match[1].toLowerCase() as EntityKind, id: Number(match[2]) };
  });
}

function ProfilesTab() {
  const { t } = useI18n();
  const action = useAction();
  const [mode, setMode] = useState<"list" | "json">("list");
  const [entities, setEntities] = useState("post:1");
  const [jsonItems, setJsonItems] = useState("");
  const [seoTitle, setSeoTitle] = useState("");
  const [metaDescription, setMetaDescription] = useState("");
  const [canonicalUrl, setCanonicalUrl] = useState("");
  const [robotsIndex, setRobotsIndex] = useState("inherit");
  const [cornerstone, setCornerstone] = useState(false);
  const [applySeoTitle, setApplySeoTitle] = useState(false);
  const [applyDescription, setApplyDescription] = useState(false);
  const [applyCanonical, setApplyCanonical] = useState(false);
  const [applyRobots, setApplyRobots] = useState(false);
  const [applyCornerstone, setApplyCornerstone] = useState(false);
  const [applyKeyphrases, setApplyKeyphrases] = useState(false);
  const [keyphraseText, setKeyphraseText] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    action.setError("");
    action.setSuccess("");
    try {
      const profile: Dict = {};
      if (applySeoTitle) profile.seo_title = seoTitle;
      if (applyDescription) profile.meta_description = metaDescription;
      if (applyCanonical) profile.canonical_url = canonicalUrl;
      if (applyRobots) profile.robots_index = robotsIndex;
      if (applyCornerstone) profile.cornerstone = cornerstone;
      const keyphrases = [...new Set(keyphraseText.split(/[\n,]+/).map((phrase) => phrase.trim()).filter(Boolean))];
      const payload: Dict = mode === "json"
        ? { items: parseBulkItems(jsonItems, t) }
        : {
            items: parseEntityLines(entities, t),
            ...(Object.keys(profile).length ? { profile } : {}),
            ...(applyKeyphrases ? { keyphrases } : {}),
          };
      const result = await action.run(() => api<Dict>("/api/discovery/bulk", { method: "POST", body: JSON.stringify(payload) }), (saved) => t("{0} entities updated.", { "0": numberValue(saved.updated) }));
      if (result) {
        setEntities("");
        setJsonItems("");
        setKeyphraseText("");
      }
    } catch (error) {
      action.setError(errorMessage(error, "Check the entity input.", t));
    }
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={t("Profiles & bulk updates")}>
      <p className="text-sm leading-relaxed text-rm-muted">{t("Update search profiles for up to 100 entities in one request. Authorization is checked for every entity before any changes are saved; one forbidden entity rejects the whole batch.")}</p>
      <form className="mt-5 space-y-5" onSubmit={submit}>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("Entity input mode")}>
          <button type="button" className={`rm-btn ${mode === "list" ? "rm-btn-primary" : "rm-btn-secondary"}`} onClick={() => setMode("list")}>{t("Repeated entity list")}</button>
          <button type="button" className={`rm-btn ${mode === "json" ? "rm-btn-primary" : "rm-btn-secondary"}`} onClick={() => setMode("json")}>{t("JSON entity items")}</button>
        </div>
        {mode === "list" ? <>
          <Field label={t("Entities")} hint={t("One entity per line, for example post:12, page:34, or product 56.")}>
            <textarea className="rm-input font-mono text-xs" dir="ltr" rows={5} value={entities} onChange={(event) => setEntities(event.target.value)} placeholder={t("post:12\npage:34\nproduct:56")} />
          </Field>
          <div className="grid gap-3 lg:grid-cols-2">
            <OptionalField label={t("SEO title")} enabled={applySeoTitle} onToggle={setApplySeoTitle}>
              <input className="rm-input" value={seoTitle} disabled={!applySeoTitle} onChange={(event) => setSeoTitle(event.target.value)} />
            </OptionalField>
            <OptionalField label={t("Meta description")} enabled={applyDescription} onToggle={setApplyDescription}>
              <textarea className="rm-input" rows={3} value={metaDescription} disabled={!applyDescription} onChange={(event) => setMetaDescription(event.target.value)} />
            </OptionalField>
            <OptionalField label={t("Canonical URL")} enabled={applyCanonical} onToggle={setApplyCanonical}>
              <input className="rm-input" dir="ltr" value={canonicalUrl} disabled={!applyCanonical} onChange={(event) => setCanonicalUrl(event.target.value)} placeholder="/example" />
            </OptionalField>
            <OptionalField label={t("Robots index")} enabled={applyRobots} onToggle={setApplyRobots}>
              <select className="rm-input" value={robotsIndex} disabled={!applyRobots} onChange={(event) => setRobotsIndex(event.target.value)}>
                <option value="inherit">{t("Inherit")}</option><option value="index">{t("Index")}</option><option value="noindex">{t("No index")}</option>
              </select>
            </OptionalField>
            <OptionalField label={t("Cornerstone")} enabled={applyCornerstone} onToggle={setApplyCornerstone}>
              <CheckField label={t("Mark as cornerstone")} checked={cornerstone} disabled={!applyCornerstone} onChange={setCornerstone} />
            </OptionalField>
            <OptionalField label={t("Keyphrases")} enabled={applyKeyphrases} onToggle={setApplyKeyphrases}>
              <textarea className="rm-input" rows={3} value={keyphraseText} disabled={!applyKeyphrases} onChange={(event) => setKeyphraseText(event.target.value)} placeholder={t("One phrase per line or comma-separated; blank clears all keyphrases.")} />
            </OptionalField>
          </div>
        </> : <>
          <JsonInput label={t("Entity items JSON")} value={jsonItems} onChange={setJsonItems} error={jsonItems ? jsonProblem(jsonItems, t, "array") : ""} rows={14} placeholder={t("Paste a JSON array of entity items.")} />
          <details className="rounded-xl border border-rm-border p-3">
            <summary className="cursor-pointer text-sm font-medium text-rm-dark">{t("Show JSON example")}</summary>
            <pre className="mt-3 max-h-96 overflow-auto rounded-xl border border-rm-border bg-[#f6f8f2] p-4 text-xs leading-relaxed text-rm-dark" dir="ltr">{BULK_EXAMPLE}</pre>
          </details>
          <p className="text-xs leading-relaxed text-rm-muted">{t("Each item can provide its own profile and keyphrases. Supported profile fields include seo_title, meta_description, canonical_url, robots_index, and cornerstone.")}</p>
        </>}
        <div className="flex justify-end">
          <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : t("Apply bulk updates")}</button>
        </div>
      </form>
    </Card>
  </div>;
}

interface RedirectDraft extends Dict {
  origin: string;
  target: string;
  format: "exact" | "regex";
  status_code: number;
  query_policy: "preserve" | "drop" | "append";
  append_query: string;
  lang: string;
  priority: number;
  enabled: boolean;
}

const EMPTY_REDIRECT: RedirectDraft = { origin: "", target: "", format: "exact", status_code: 301, query_policy: "preserve", append_query: "", lang: "", priority: 0, enabled: true };

function redirectDraft(value: Dict): RedirectDraft {
  return {
    ...EMPTY_REDIRECT,
    origin: text(value.origin),
    target: text(value.target),
    format: value.format === "regex" ? "regex" : "exact",
    status_code: [301, 302, 307, 410, 451].includes(numberValue(value.status_code)) ? numberValue(value.status_code) : 301,
    query_policy: ["preserve", "drop", "append"].includes(value.query_policy) ? value.query_policy : "preserve",
    append_query: text(value.append_query),
    lang: text(value.lang),
    priority: numberValue(value.priority),
    enabled: value.enabled !== false,
  };
}

function parseHitSummary(value: unknown): Dict {
  const body = parseRecord(value);
  return { ...body, days: parseRows(body.days), referrers: parseRows(body.referrers), total: Math.max(0, numberValue(body.total)) };
}

function RedirectHitsDetail({ id }: { id: number }) {
  const { t } = useI18n();
  const hits = useRemoteData<Dict>(`/api/discovery/redirects/${id}/hits`, { days: [], referrers: [], total: 0 }, parseHitSummary);
  if (hits.loading) return <Loading label={t("Loading hit summary…")} />;
  if (hits.error) return <ErrorState message={hits.error} onRetry={hits.reload} />;
  return <div className="space-y-4 py-2">
    <p className="text-sm font-semibold text-rm-dark">{t("{0} total hits", { "0": hits.data.total })}</p>
    {hits.data.days.length === 0 && hits.data.referrers.length === 0 ? <p className="text-xs text-rm-muted">{t("No hit details have been recorded yet.")}</p> : <div className="grid gap-5 lg:grid-cols-2">
      <div>
        <h4 className="mb-2 text-xs font-semibold text-rm-muted">{t("Recent hourly totals")}</h4>
        <ul className="space-y-1 text-xs">
          {hits.data.days.slice(0, 12).map((row: Dict, index: number) => <li key={`${text(row.bucket)}-${index}`} className="flex justify-between gap-3"><span dir="ltr">{text(row.bucket)}</span><strong>{numberValue(row.count)}</strong></li>)}
        </ul>
      </div>
      <div>
        <h4 className="mb-2 text-xs font-semibold text-rm-muted">{t("Top referrer hosts")}</h4>
        {hits.data.referrers.length === 0 ? <p className="text-xs text-rm-muted">{t("No referrers recorded.")}</p> : <ul className="space-y-1 text-xs">
          {hits.data.referrers.slice(0, 12).map((row: Dict, index: number) => <li key={`${text(row.referrer_host)}-${index}`} className="flex justify-between gap-3"><span dir="ltr">{text(row.referrer_host)}</span><strong>{numberValue(row.count)}</strong></li>)}
        </ul>}
      </div>
    </div>}
  </div>;
}

function RedirectsTab({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useI18n();
  const action = useAction();
  const redirects = useRemoteData<Dict[]>("/api/discovery/redirects", EMPTY_ROWS, parseRows);
  const watchers = useRemoteData<Dict[]>(isAdmin ? "/api/discovery/redirects/watchers" : null, EMPTY_ROWS, parseRows);
  const [draft, setDraft] = useState<RedirectDraft>(EMPTY_REDIRECT);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [openHitsId, setOpenHitsId] = useState<number | null>(null);
  const [csv, setCsv] = useState("");
  const [testPath, setTestPath] = useState("/old-path");
  const [testQuery, setTestQuery] = useState("");
  const [testLang, setTestLang] = useState("");
  const [testResult, setTestResult] = useState<Dict | null>(null);
  const [watcherDraft, setWatcherDraft] = useState<Dict>({ name: "", url: "", method: "GET", expected_status: 200, interval_seconds: 300, enabled: true });

  function updateDraft<K extends keyof RedirectDraft>(key: K, value: RedirectDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function editRedirect(row: Dict) {
    setEditingId(positiveId(row.id) ? Number(row.id) : null);
    setDraft(redirectDraft(row));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveRedirect(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.origin.trim()) return action.setError(t("A redirect origin is required."));
    if (![410, 451].includes(draft.status_code) && !draft.target.trim()) return action.setError(t("A redirect target is required."));
    const result = await action.run(() => api<Dict>(editingId ? `/api/discovery/redirects/${editingId}` : "/api/discovery/redirects", {
      method: editingId ? "PATCH" : "POST",
      body: JSON.stringify(editingId ? { ...draft, id: editingId } : draft),
    }), t("Redirect saved."));
    if (result) {
      setDraft(EMPTY_REDIRECT);
      setEditingId(null);
      redirects.reload();
    }
  }

  async function deleteRedirect(row: Dict) {
    if (!positiveId(row.id) || !window.confirm(t("Delete this redirect permanently?"))) return;
    const result = await action.run(() => api<Dict>(`/api/discovery/redirects/${row.id}`, { method: "DELETE" }), t("Redirect deleted."));
    if (result) {
      if (editingId === Number(row.id)) {
        setDraft(EMPTY_REDIRECT);
        setEditingId(null);
      }
      redirects.reload();
    }
  }

  async function importCsv() {
    if (!csv.trim()) return action.setError(t("Paste CSV content or choose a CSV file first."));
    const result = await action.run(() => api<Dict>("/api/discovery/redirects/import", { method: "POST", body: JSON.stringify({ csv }) }), (saved) => t("{0} redirects imported.", { "0": numberValue(saved.imported) }));
    if (result) {
      setCsv("");
      redirects.reload();
    }
  }

  async function exportCsv() {
    const result = await action.run(async () => {
      const response = await fetch("/api/discovery/redirects/export", { cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(text(body.message_key) || text(body.error) || response.statusText);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "search-intelligence-redirects.csv";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      return { exported: true };
    }, t("CSV export downloaded."));
    if (result) redirects.reload();
  }

  async function testRedirect() {
    setTestResult(null);
    const result = await action.run(() => api<Dict>("/api/discovery/redirects/test", { method: "POST", body: JSON.stringify({ path: testPath, query: testQuery, lang: testLang }) }), t("Redirect test completed."));
    if (result) setTestResult(result);
  }

  async function createWatcher(event: React.FormEvent) {
    event.preventDefault();
    let url: URL;
    try {
      url = new URL(String(watcherDraft.url));
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    } catch {
      return action.setError(t("Enter a valid public HTTP(S) watcher URL."));
    }
    if (!String(watcherDraft.name).trim()) return action.setError(t("A watcher name is required."));
    const payload = {
      name: String(watcherDraft.name).trim(),
      url: url.toString(),
      method: watcherDraft.method === "HEAD" ? "HEAD" : "GET",
      expected_status: numberValue(watcherDraft.expected_status, 200),
      interval_seconds: Math.max(30, numberValue(watcherDraft.interval_seconds, 300)),
      enabled: watcherDraft.enabled !== false,
    };
    const result = await action.run(() => api<Dict>("/api/discovery/redirects/watchers", { method: "POST", body: JSON.stringify(payload) }), t("Watcher created."));
    if (result) {
      setWatcherDraft({ name: "", url: "", method: "GET", expected_status: 200, interval_seconds: 300, enabled: true });
      watchers.reload();
    }
  }

  async function deleteWatcher(row: Dict) {
    if (!positiveId(row.id) || !window.confirm(t("Delete this watcher permanently?"))) return;
    const result = await action.run(() => api<Dict>(`/api/discovery/redirects/watchers/${row.id}`, { method: "DELETE" }), t("Watcher deleted."));
    if (result) watchers.reload();
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={editingId ? t("Edit redirect") : t("Create redirect")}>
      <form className="space-y-4" onSubmit={saveRedirect}>
        <div className="grid gap-3 lg:grid-cols-2">
          <Field label={t("Origin path")} hint={t("Use a local path without a query or fragment.")}>
            <input className="rm-input" dir="ltr" value={draft.origin} onChange={(event) => updateDraft("origin", event.target.value)} placeholder="/old-path" />
          </Field>
          <Field label={t("Target")} hint={t("A target is optional for 410 and 451 responses.")}>
            <input className="rm-input" dir="ltr" value={draft.target} onChange={(event) => updateDraft("target", event.target.value)} placeholder="/new-path" />
          </Field>
          <Field label={t("Match type")}>
            <select className="rm-input" value={draft.format} onChange={(event) => updateDraft("format", event.target.value as RedirectDraft["format"])}>
              <option value="exact">{t("Exact")}</option><option value="regex">{t("Regular expression")}</option>
            </select>
          </Field>
          <Field label={t("HTTP status")}>
            <select className="rm-input" value={draft.status_code} onChange={(event) => updateDraft("status_code", Number(event.target.value))}>
              {[301, 302, 307, 410, 451].map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </Field>
          <Field label={t("Query policy")}>
            <select className="rm-input" value={draft.query_policy} onChange={(event) => updateDraft("query_policy", event.target.value as RedirectDraft["query_policy"])}>
              <option value="preserve">{t("Preserve")}</option><option value="drop">{t("Drop")}</option><option value="append">{t("Append")}</option>
            </select>
          </Field>
          <Field label={t("Appended query")} hint={t("Used only with the append policy.")}>
            <input className="rm-input" dir="ltr" value={draft.append_query} disabled={draft.query_policy !== "append"} onChange={(event) => updateDraft("append_query", event.target.value)} placeholder="source=newsletter" />
          </Field>
          <Field label={t("Language")} hint={t("Leave blank to apply to every language.")}>
            <input className="rm-input" dir="ltr" value={draft.lang} onChange={(event) => updateDraft("lang", event.target.value)} placeholder="en" />
          </Field>
          <Field label={t("Priority")}>
            <input className="rm-input" type="number" min="-1000" max="1000" value={draft.priority} onChange={(event) => updateDraft("priority", Number(event.target.value))} />
          </Field>
        </div>
        {draft.format === "regex" && <Notice type="info">{t("Wrap the regular expression in backticks. Capture groups can be used in the target as $1, $2, and so on.")}</Notice>}
        <CheckField label={t("Enable this redirect")} checked={draft.enabled} onChange={(value) => updateDraft("enabled", value)} />
        <div className="flex flex-wrap justify-end gap-2">
          {editingId && <button type="button" className="rm-btn rm-btn-ghost" onClick={() => { setEditingId(null); setDraft(EMPTY_REDIRECT); }}>{t("Cancel edit")}</button>}
          <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : editingId ? t("Update redirect") : t("Create redirect")}</button>
        </div>
      </form>
    </Card>

    <Card title={t("Redirect rules")}>
      <div className="mb-4 flex justify-end"><button type="button" className="rm-btn rm-btn-secondary" onClick={redirects.reload} disabled={redirects.loading}>{t("Refresh")}</button></div>
      {redirects.loading ? <Loading /> : redirects.error ? <ErrorState message={redirects.error} onRetry={redirects.reload} /> : redirects.data.length === 0 ? <Empty>{t("No redirects have been created yet.")}</Empty> : <div className="overflow-x-auto">
        <table className="rm-table">
          <thead><tr><th>{t("Origin")}</th><th>{t("Target")}</th><th>{t("Type")}</th><th>{t("Status")}</th><th>{t("Hits")}</th><th>{t("Last hit")}</th><th>{t("Enabled")}</th><th>{t("Actions")}</th></tr></thead>
          <tbody>{redirects.data.map((row, index) => {
            const id = positiveId(row.id) ? Number(row.id) : index;
            return <React.Fragment key={id}>
              <tr>
                <td><code dir="ltr">{text(row.origin)}</code></td>
                <td><code dir="ltr">{text(row.target) || "—"}</code></td>
                <td>{row.format === "regex" ? t("Regex") : t("Exact")}</td>
                <td>{numberValue(row.status_code)}</td>
                <td>{numberValue(row.hits)}</td>
                <td>{text(row.last_hit_at) || t("Never")}</td>
                <td>{row.enabled ? t("Yes") : t("No")}</td>
                <td><div className="flex flex-wrap gap-1.5">
                  <button type="button" className="rm-btn rm-btn-ghost !px-2 !py-1 !text-xs" onClick={() => editRedirect(row)}>{t("Edit")}</button>
                  <button type="button" className="rm-btn rm-btn-ghost !px-2 !py-1 !text-xs" onClick={() => setOpenHitsId(openHitsId === id ? null : id)}>{t("Hits")}</button>
                  <button type="button" className="rm-btn rm-btn-danger !px-2 !py-1 !text-xs" disabled={action.pending} onClick={() => void deleteRedirect(row)}>{t("Delete")}</button>
                </div></td>
              </tr>
              {openHitsId === id && positiveId(row.id) && <tr><td colSpan={8} className="bg-[#f6f8f2]"><RedirectHitsDetail id={Number(row.id)} /></td></tr>}
            </React.Fragment>;
          })}</tbody>
        </table>
      </div>}
    </Card>

    <div className="grid gap-5 xl:grid-cols-2">
      <Card title={t("CSV import & export")}>
        <p className="text-xs leading-relaxed text-rm-muted">{t("CSV files must contain exactly four columns: origin,target,type,format. Import replaces a rule with the same origin, format, and language.")}</p>
        <div className="mt-4 space-y-3">
          <Field label={t("CSV file")}>
            <input className="rm-input" type="file" accept=".csv,text/csv" onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > 2 * 1024 * 1024) return action.setError(t("The CSV file is too large."));
              try { setCsv(await file.text()); } catch { action.setError(t("The CSV file could not be read.")); }
            }} />
          </Field>
          <JsonInput label={t("Or paste CSV content")} value={csv} onChange={setCsv} rows={7} placeholder={t("origin,target,type,format")} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rm-btn rm-btn-primary" disabled={action.pending || !csv.trim()} onClick={() => void importCsv()}>{action.pending ? t("Working…") : t("Import CSV")}</button>
            <button type="button" className="rm-btn rm-btn-secondary" disabled={action.pending} onClick={() => void exportCsv()}>{t("Export CSV")}</button>
          </div>
        </div>
      </Card>
      <Card title={t("Test a redirect")}>
        <p className="text-xs leading-relaxed text-rm-muted">{t("Test a path against the saved routing map without visiting the public URL.")}</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label={t("Path")} className="sm:col-span-2"><input className="rm-input" dir="ltr" value={testPath} onChange={(event) => setTestPath(event.target.value)} /></Field>
          <Field label={t("Query")}><input className="rm-input" dir="ltr" value={testQuery} onChange={(event) => setTestQuery(event.target.value)} placeholder="utm_source=test" /></Field>
          <Field label={t("Language")}><input className="rm-input" dir="ltr" value={testLang} onChange={(event) => setTestLang(event.target.value)} /></Field>
        </div>
        <button type="button" className="rm-btn rm-btn-primary mt-4" disabled={action.pending || !testPath.trim()} onClick={() => void testRedirect()}>{action.pending ? t("Testing…") : t("Test path")}</button>
        {testResult && <div className="mt-4">
          {testResult.matched ? <dl className="grid grid-cols-2 gap-2 rounded-xl border border-rm-border p-3 text-sm">
            <dt className="text-rm-muted">{t("HTTP status")}</dt><dd className="font-medium">{numberValue(testResult.decision?.status)}</dd>
            <dt className="text-rm-muted">{t("Location")}</dt><dd className="min-w-0 break-all" dir="ltr">{text(testResult.decision?.location) || "—"}</dd>
            <dt className="text-rm-muted">{t("Rule ID")}</dt><dd>{numberValue(testResult.decision?.rule_id) || "—"}</dd>
          </dl> : <Notice type="info">{t("No redirect matches this path.")}</Notice>}
        </div>}
      </Card>
    </div>

    <Card title={t("URL watchers")}>
      {!isAdmin ? <Notice type="info">{t("Only administrators can manage URL watchers.")}</Notice> : <>
        <p className="text-xs leading-relaxed text-rm-muted">{t("Watchers periodically check public HTTP(S) URLs. The server rejects private-network destinations.")}</p>
        <form className="mt-4 space-y-4" onSubmit={createWatcher}>
          <div className="grid gap-3 lg:grid-cols-2">
            <Field label={t("Name")}><input className="rm-input" value={text(watcherDraft.name)} onChange={(event) => setWatcherDraft((current) => ({ ...current, name: event.target.value }))} /></Field>
            <Field label={t("Public URL")}><input className="rm-input" type="url" dir="ltr" value={text(watcherDraft.url)} onChange={(event) => setWatcherDraft((current) => ({ ...current, url: event.target.value }))} placeholder="https://example.com/health" /></Field>
            <Field label={t("Method")}><select className="rm-input" value={text(watcherDraft.method)} onChange={(event) => setWatcherDraft((current) => ({ ...current, method: event.target.value }))}><option value="GET">GET</option><option value="HEAD">HEAD</option></select></Field>
            <Field label={t("Expected status")}><input className="rm-input" type="number" min="100" max="599" value={numberValue(watcherDraft.expected_status, 200)} onChange={(event) => setWatcherDraft((current) => ({ ...current, expected_status: Number(event.target.value) }))} /></Field>
            <Field label={t("Interval in seconds")}><input className="rm-input" type="number" min="30" max="86400" value={numberValue(watcherDraft.interval_seconds, 300)} onChange={(event) => setWatcherDraft((current) => ({ ...current, interval_seconds: Number(event.target.value) }))} /></Field>
          </div>
          <CheckField label={t("Enable watcher")} checked={watcherDraft.enabled !== false} onChange={(enabled) => setWatcherDraft((current) => ({ ...current, enabled }))} />
          <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : t("Create watcher")}</button>
        </form>
        <div className="mt-6">
          {watchers.loading ? <Loading /> : watchers.error ? <ErrorState message={watchers.error} onRetry={watchers.reload} /> : watchers.data.length === 0 ? <Empty>{t("No URL watchers have been created yet.")}</Empty> : <div className="overflow-x-auto"><table className="rm-table">
            <thead><tr><th>{t("Name")}</th><th>{t("URL")}</th><th>{t("Last status")}</th><th>{t("Latency")}</th><th>{t("Next check")}</th><th>{t("Actions")}</th></tr></thead>
            <tbody>{watchers.data.map((row, index) => <tr key={positiveId(row.id) ? Number(row.id) : index}>
              <td>{text(row.name)}</td><td className="max-w-xs break-all" dir="ltr">{text(row.url)}</td>
              <td>{row.last_status == null ? t("Not checked") : numberValue(row.last_status)}</td>
              <td>{row.last_latency_ms == null ? "—" : t("{0} ms", { "0": numberValue(row.last_latency_ms) })}</td>
              <td>{text(row.next_check_at) || "—"}</td>
              <td><button type="button" className="rm-btn rm-btn-danger !px-2 !py-1 !text-xs" disabled={action.pending} onClick={() => void deleteWatcher(row)}>{t("Delete")}</button></td>
            </tr>)}</tbody>
          </table></div>}
        </div>
      </>}
    </Card>
  </div>;
}

function workoutQuery(kind: string, language: string, page: number): string {
  const params = new URLSearchParams({ page: String(page), per_page: "10" });
  if (kind) params.set("kind", kind);
  if (language.trim()) params.set("language", language.trim());
  return params.toString();
}

function EntitySummary({ entity }: { entity: Dict }) {
  const { t } = useI18n();
  return <div>
    <p className="font-medium text-rm-dark">{text(entity.label) || t("Untitled")}</p>
    <p className="text-xs text-rm-muted" dir="ltr">{text(entity.path)} · {text(entity.kind)}:{numberValue(entity.id)}</p>
  </div>;
}

function LinksTab() {
  const { t } = useI18n();
  const action = useAction();
  const [sourceKind, setSourceKind] = useState("post");
  const [sourceId, setSourceId] = useState("");
  const [suggestionStatus, setSuggestionStatus] = useState("open");
  const [limit, setLimit] = useState(5);
  const [workoutKind, setWorkoutKind] = useState("");
  const [language, setLanguage] = useState("");
  const [page, setPage] = useState(1);
  const sourceValid = ENTITY_KINDS.includes(sourceKind as EntityKind) && positiveId(sourceId);
  const sourceParams = new URLSearchParams({ kind: sourceKind, id: String(sourceId), status: suggestionStatus, per_page: "20" }).toString();
  const suggestions = useRemoteData<Paged<Dict>>(sourceValid ? `/api/discovery/links/suggestions?${sourceParams}` : null, EMPTY_PAGED, parsePaged);
  const links = useRemoteData<Paged<Dict>>(`/api/discovery/links?page=${page}&per_page=10`, EMPTY_PAGED, parsePaged);
  const filter = workoutQuery(workoutKind, language, page);
  const exactOrphans = useRemoteData<Paged<Dict>>(`/api/discovery/workouts/orphans?${filter}`, EMPTY_PAGED, parsePaged);
  const orphanCandidates = useRemoteData<Paged<Dict>>(`/api/discovery/workouts/orphan-candidates?${filter}`, EMPTY_PAGED, parsePaged);
  const stale = useRemoteData<Paged<Dict>>(`/api/discovery/workouts/stale?${filter}`, EMPTY_PAGED, parsePaged);

  async function generate() {
    if (!sourceValid) return action.setError(t("Enter a valid source entity."));
    const result = await action.run(() => api<Dict>("/api/discovery/links/suggestions", { method: "POST", body: JSON.stringify({ kind: sourceKind, id: Number(sourceId), limit }) }), t("Link suggestions generated."));
    if (result) suggestions.reload();
  }

  async function rebuild() {
    if (!window.confirm(t("Rebuild the internal-link graph from published content?"))) return;
    const result = await action.run(() => api<Dict>("/api/discovery/links", { method: "POST", body: JSON.stringify({}) }), (saved) => t("Link graph rebuilt: {0} entities and {1} links.", { "0": numberValue(saved.entities), "1": numberValue(saved.links) }));
    if (result) {
      links.reload();
      exactOrphans.reload();
      orphanCandidates.reload();
      stale.reload();
      suggestions.reload();
    }
  }

  function workoutList(data: Paged<Dict>, loading: boolean, error: string, reload: () => void, staleList = false) {
    if (loading) return <Loading />;
    if (error) return <ErrorState message={error} onRetry={reload} />;
    if (!data.items.length) return <Empty>{t("No matching content found.")}</Empty>;
    return <>{data.items.map((item, index) => <div key={`${text(item.kind)}-${numberValue(item.id)}-${index}`} className="flex flex-wrap items-center justify-between gap-3 border-b border-rm-border py-3 last:border-0">
      <EntitySummary entity={item} />
      <div className="text-xs text-rm-muted">
        {t("Incoming: {0} · Outgoing: {1}", { "0": numberValue(item.incoming_count), "1": numberValue(item.outgoing_count) })}
        {staleList && <span className="ms-2 font-medium text-rm-yellow">{t("Stale for {0} days", { "0": numberValue(item.stale_days) })}</span>}
      </div>
    </div>)}</>;
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={t("Internal-link graph")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-rm-muted">{t("Rebuild stored links after published content changes.")}</p>
        <button type="button" className="rm-btn rm-btn-secondary" disabled={action.pending} onClick={() => void rebuild()}>{action.pending ? t("Rebuilding…") : t("Rebuild link graph")}</button>
      </div>
      <div className="mt-4">
        {links.loading ? <Loading /> : links.error ? <ErrorState message={links.error} onRetry={links.reload} /> : links.data.items.length === 0 ? <Empty>{t("No internal links are stored yet.")}</Empty> : <div className="overflow-x-auto"><table className="rm-table">
          <thead><tr><th>{t("Source")}</th><th>{t("Target")}</th><th>{t("Anchor")}</th><th>{t("Position")}</th></tr></thead>
          <tbody>{links.data.items.map((link, index) => <tr key={positiveId(link.id) ? Number(link.id) : index}>
            <td><EntitySummary entity={isObject(link.source) ? link.source : {}} /></td>
            <td><EntitySummary entity={isObject(link.target) ? link.target : {}} /></td>
            <td>{text(link.anchor)}</td><td>{numberValue(link.position)}</td>
          </tr>)}</tbody>
        </table></div>}
        <PaginationControls pagination={links.data.pagination} onPage={setPage} />
      </div>
    </Card>

    <Card title={t("Link suggestions")}>
      <Notice type="info">{t("Suggestions are advisory. Review them and add appropriate links in the content editor; this API does not accept or dismiss suggestions automatically.")}</Notice>
      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_auto] xl:items-end">
        <EntityInputs kind={sourceKind} onKind={setSourceKind} id={sourceId} onId={setSourceId} />
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("Status")}><select className="rm-input" value={suggestionStatus} onChange={(event) => setSuggestionStatus(event.target.value)}><option value="open">{t("Open")}</option><option value="dismissed">{t("Dismissed")}</option><option value="inserted">{t("Inserted")}</option></select></Field>
          <Field label={t("Limit")}><input className="rm-input" type="number" min="1" max="20" value={limit} onChange={(event) => setLimit(Math.max(1, Math.min(20, Number(event.target.value))))} /></Field>
        </div>
      </div>
      <button type="button" className="rm-btn rm-btn-primary mt-4" disabled={action.pending || !sourceValid} onClick={() => void generate()}>{action.pending ? t("Generating…") : t("Generate suggestions")}</button>
      <div className="mt-5">
        {!sourceValid ? <Empty>{t("Enter a source entity to view suggestions.")}</Empty> : suggestions.loading ? <Loading /> : suggestions.error ? <ErrorState message={suggestions.error} onRetry={suggestions.reload} /> : suggestions.data.items.length === 0 ? <Empty>{t("No suggestions are available for this source and status.")}</Empty> : <div className="space-y-3">
          {suggestions.data.items.map((suggestion, index) => <article key={`${text(suggestion.target?.kind)}-${numberValue(suggestion.target?.id)}-${index}`} className="rounded-xl border border-rm-border p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><EntitySummary entity={isObject(suggestion.target) ? suggestion.target : {}} /><span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-rm-blue">{t("{0}% relevance", { "0": Math.round(numberValue(suggestion.score) * 100) })}</span></div>
            <p className="mt-2 text-sm text-rm-muted">{text(suggestion.reason)}</p>
            <p className="mt-2 text-xs"><strong>{t("Suggested anchor")}:</strong> {text(suggestion.anchor)}</p>
            <p className="mt-1 text-xs text-rm-muted">{t("Status")}: {t(text(suggestion.status) || "open")}</p>
          </article>)}
        </div>}
      </div>
    </Card>

    <Card title={t("Content workouts")}>
      <div className="grid gap-3 sm:grid-cols-[180px_1fr_auto] sm:items-end">
        <Field label={t("Entity kind")}><select className="rm-input" value={workoutKind} onChange={(event) => { setWorkoutKind(event.target.value); setPage(1); }}><option value="">{t("All kinds")}</option>{ENTITY_KINDS.map((kind) => <option key={kind} value={kind}>{t(kind)}</option>)}</select></Field>
        <Field label={t("Language")}><input className="rm-input" value={language} onChange={(event) => { setLanguage(event.target.value); setPage(1); }} placeholder={t("For example en or fa")} /></Field>
        <button type="button" className="rm-btn rm-btn-secondary" onClick={() => { setPage(1); exactOrphans.reload(); orphanCandidates.reload(); stale.reload(); }}>{t("Refresh workouts")}</button>
      </div>
      <div className="mt-5 grid gap-5 xl:grid-cols-3">
        {[
          { title: t("Exact orphans"), resource: exactOrphans, stale: false },
          { title: t("Orphan candidates"), resource: orphanCandidates, stale: false },
          { title: t("Stale cornerstones"), resource: stale, stale: true },
        ].map((section) => <div key={section.title} className="rounded-xl border border-rm-border p-4">
          <h3 className="mb-2 text-sm font-semibold text-rm-dark">{section.title}</h3>
          {workoutList(section.resource.data, section.resource.loading, section.resource.error, section.resource.reload, section.stale)}
          <PaginationControls pagination={section.resource.data.pagination} onPage={setPage} />
        </div>)}
      </div>
    </Card>
  </div>;
}

interface BindingDraft {
  template_id: string;
  schema_type: string;
  properties: string;
  priority: number;
  enabled: boolean;
}

function blankBinding(): BindingDraft {
  return { template_id: "", schema_type: "WebPage", properties: "{}", priority: 0, enabled: true };
}

function SchemaTab({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useI18n();
  const action = useAction();
  const templates = useRemoteData<Dict[]>(isAdmin ? "/api/discovery/schema/templates" : null, EMPTY_ROWS, parseRows);
  const [templateForm, setTemplateForm] = useState<Dict>({ machine_name: "", label: "", schema_type: "WebPage", enabled: true });
  const [templateJson, setTemplateJson] = useState("{}");
  const [kind, setKind] = useState("post");
  const [id, setId] = useState("");
  const [drafts, setDrafts] = useState<BindingDraft[]>([]);
  const [bindingError, setBindingError] = useState("");
  const [previewFor, setPreviewFor] = useState("");
  const [previewVersion, setPreviewVersion] = useState(0);
  const validEntity = ENTITY_KINDS.includes(kind as EntityKind) && positiveId(id);
  const key = entityKey(kind, id);
  const binding = useRemoteData<{ bindings: Dict[]; templates: Dict[] }>(validEntity ? `/api/discovery/entities/${encodeURIComponent(kind)}/${encodeURIComponent(String(id))}/schema` : null, EMPTY_SCHEMA, parseSchemaPayload);
  const preview = useRemoteData<Dict | null>(validEntity && previewFor === key ? `/api/discovery/entities/${encodeURIComponent(kind)}/${encodeURIComponent(String(id))}/schema/preview?refresh=${previewVersion}` : null, null, (value) => value === null ? null : parseRecord(value));
  const templateOptions = useMemo(() => {
    const values = [...templates.data, ...binding.data.templates];
    return values.filter((row, index) => positiveId(row.id) && values.findIndex((other) => Number(other.id) === Number(row.id)) === index);
  }, [templates.data, binding.data.templates]);

  useEffect(() => {
    setDrafts(binding.data.bindings.map((row) => ({
      template_id: row.template_id == null ? "" : String(row.template_id),
      schema_type: text(row.schema_type) || "WebPage",
      properties: safeJson(isObject(row.properties) ? row.properties : {}, t),
      priority: numberValue(row.priority),
      enabled: row.enabled !== false,
    })));
    setBindingError("");
    setPreviewFor("");
  }, [binding.data, key, t]);

  function updateBinding(index: number, patch: Partial<BindingDraft>) {
    setDrafts((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row));
    setBindingError("");
  }

  async function createTemplate(event: React.FormEvent) {
    event.preventDefault();
    try {
      const template = parseJsonText(templateJson, t, "object");
      const result = await action.run(() => api<Dict>("/api/discovery/schema/templates", { method: "POST", body: JSON.stringify({ ...templateForm, template }) }), t("Schema template created."));
      if (result) {
        setTemplateForm({ machine_name: "", label: "", schema_type: "WebPage", enabled: true });
        setTemplateJson("{}");
        templates.reload();
        if (validEntity) binding.reload();
      }
    } catch (error) {
      action.setError(errorMessage(error, "Check the template JSON.", t));
    }
  }

  async function deleteTemplate(row: Dict) {
    if (!positiveId(row.id) || !window.confirm(t("Delete this schema template? Existing entity bindings may also be removed."))) return;
    const result = await action.run(() => api<Dict>(`/api/discovery/schema/templates/${row.id}`, { method: "DELETE" }), t("Schema template deleted."));
    if (result) {
      templates.reload();
      if (validEntity) binding.reload();
    }
  }

  async function saveBindings(event: React.FormEvent) {
    event.preventDefault();
    if (!validEntity) return setBindingError(t("Enter a valid entity."));
    try {
      if (drafts.length > 20) throw new Error(t("An entity can have at most 20 schema bindings."));
      const bindings = drafts.map((row, index) => {
        try {
          return {
            template_id: row.template_id ? Number(row.template_id) : null,
            schema_type: row.schema_type,
            properties: parseJsonText(row.properties, t, "object"),
            priority: row.priority,
            enabled: row.enabled,
          };
        } catch (error) {
          throw new Error(t("Binding {0}: {1}", { "0": index + 1, "1": errorMessage(error, "Invalid properties JSON.", t) }));
        }
      });
      const result = await action.run(() => api<Dict>(`/api/discovery/entities/${encodeURIComponent(kind)}/${encodeURIComponent(String(id))}/schema`, { method: "POST", body: JSON.stringify({ bindings }) }), t("Schema bindings saved."));
      if (result) binding.reload();
    } catch (error) {
      setBindingError(errorMessage(error, "Check the schema bindings.", t));
    }
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={t("Schema templates")}>
      {!isAdmin ? <Notice type="info">{t("Only administrators can create or delete schema templates. Entity binding remains available where you have content access.")}</Notice> : <>
        <form className="space-y-4" onSubmit={createTemplate}>
          <div className="grid gap-3 lg:grid-cols-3">
            <Field label={t("Machine name")}><input className="rm-input" dir="ltr" value={text(templateForm.machine_name)} onChange={(event) => setTemplateForm((current) => ({ ...current, machine_name: event.target.value }))} placeholder="article_template" /></Field>
            <Field label={t("Label")}><input className="rm-input" value={text(templateForm.label)} onChange={(event) => setTemplateForm((current) => ({ ...current, label: event.target.value }))} /></Field>
            <Field label={t("Schema type")}><input className="rm-input" dir="ltr" value={text(templateForm.schema_type)} onChange={(event) => setTemplateForm((current) => ({ ...current, schema_type: event.target.value }))} /></Field>
          </div>
          <JsonInput label={t("Template JSON")} value={templateJson} onChange={setTemplateJson} error={jsonProblem(templateJson, t, "object")} rows={9} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CheckField label={t("Enable template")} checked={templateForm.enabled !== false} onChange={(enabled) => setTemplateForm((current) => ({ ...current, enabled }))} />
            <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || Boolean(jsonProblem(templateJson, t, "object"))}>{action.pending ? t("Saving…") : t("Create template")}</button>
          </div>
        </form>
        <div className="mt-6">
          {templates.loading ? <Loading /> : templates.error ? <ErrorState message={templates.error} onRetry={templates.reload} /> : templates.data.length === 0 ? <Empty>{t("No schema templates have been created yet.")}</Empty> : <div className="space-y-3">
            {templates.data.map((row, index) => <article key={positiveId(row.id) ? Number(row.id) : index} className="rounded-xl border border-rm-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h3 className="font-semibold text-rm-dark">{text(row.label) || text(row.machine_name)}</h3><p className="text-xs text-rm-muted" dir="ltr">{text(row.machine_name)} · {text(row.schema_type)} · {row.enabled ? t("Enabled") : t("Disabled")}</p></div>
                <button type="button" className="rm-btn rm-btn-danger !px-3 !py-1 !text-xs" disabled={action.pending} onClick={() => void deleteTemplate(row)}>{t("Delete")}</button>
              </div>
              <JsonBlock value={row.template} />
            </article>)}
          </div>}
        </div>
      </>}
    </Card>

    <Card title={t("Entity schema bindings")}>
      <p className="text-sm leading-relaxed text-rm-muted">{t("Bind reusable templates or custom schema objects to an entity. Properties are merged into the generated graph; preview before publishing structured-data changes.")}</p>
      <div className="mt-4"><EntityInputs kind={kind} onKind={(value) => { setKind(value); setPreviewFor(""); }} id={id} onId={(value) => { setId(value); setPreviewFor(""); }} /></div>
      {bindingError && <div className="mt-4"><Notice type="error">{bindingError}</Notice></div>}
      {!validEntity ? <div className="mt-4"><Empty>{t("Enter a valid entity to edit its schema bindings.")}</Empty></div> : <form className="mt-5 space-y-4" onSubmit={saveBindings}>
        {binding.loading ? <Loading /> : binding.error ? <ErrorState message={binding.error} onRetry={binding.reload} /> : <>
          {drafts.length === 0 && <Empty>{t("This entity has no schema bindings.")}</Empty>}
          {drafts.map((row, index) => {
            const problem = jsonProblem(row.properties, t, "object");
            return <div key={index} className="space-y-3 rounded-xl border border-rm-border p-4">
              <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold text-rm-dark">{t("Binding {0}", { "0": index + 1 })}</h3><button type="button" className="rm-btn rm-btn-ghost !px-2 !py-1 !text-xs" onClick={() => { setDrafts((current) => current.filter((_, rowIndex) => rowIndex !== index)); setBindingError(""); }}>{t("Remove")}</button></div>
              <div className="grid gap-3 lg:grid-cols-[1fr_1fr_140px]">
                <Field label={t("Template")}><select className="rm-input" value={row.template_id} onChange={(event) => {
                  const selected = templateOptions.find((template) => String(template.id) === event.target.value);
                  updateBinding(index, { template_id: event.target.value, ...(selected ? { schema_type: text(selected.schema_type) } : {}) });
                }}><option value="">{t("Custom properties")}</option>{templateOptions.map((template) => <option key={template.id} value={String(template.id)}>{text(template.label) || text(template.machine_name)}</option>)}</select></Field>
                <Field label={t("Schema type")}><input className="rm-input" dir="ltr" value={row.schema_type} onChange={(event) => updateBinding(index, { schema_type: event.target.value })} /></Field>
                <Field label={t("Priority")}><input className="rm-input" type="number" min="-1000" max="1000" value={row.priority} onChange={(event) => updateBinding(index, { priority: Number(event.target.value) })} /></Field>
              </div>
              <JsonInput label={t("Binding properties JSON")} value={row.properties} onChange={(value) => updateBinding(index, { properties: value })} error={problem} rows={7} />
              <CheckField label={t("Enable binding")} checked={row.enabled} onChange={(enabled) => updateBinding(index, { enabled })} />
            </div>;
          })}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rm-btn rm-btn-secondary" disabled={drafts.length >= 20} onClick={() => setDrafts((current) => [...current, blankBinding()])}>{t("Add binding")}</button>
            <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || drafts.some((row) => Boolean(jsonProblem(row.properties, t, "object")))}>{action.pending ? t("Saving…") : t("Save bindings")}</button>
            <button type="button" className="rm-btn rm-btn-ghost" disabled={action.pending} onClick={() => { setPreviewFor(key); setPreviewVersion((current) => current + 1); }}>{t("Preview graph")}</button>
          </div>
          {previewFor === key && <div className="pt-2">
            {preview.loading ? <Loading label={t("Loading graph preview…")} /> : preview.error ? <ErrorState message={preview.error} onRetry={preview.reload} /> : <JsonBlock value={preview.data} label={t("Graph preview")} />}
          </div>}
        </>}
      </form>}
    </Card>
  </div>;
}

function AiTab() {
  const { t } = useI18n();
  const action = useAction();
  const status = useRemoteData<Dict>("/api/discovery/ai/status", DEFAULT_AI_STATUS, parseRecord);
  const [consent, setConsent] = useState(false);
  const [kind, setKind] = useState("post");
  const [id, setId] = useState("");
  const [requestConsent, setRequestConsent] = useState(false);
  const [proposalResult, setProposalResult] = useState<Dict | null>(null);
  const validEntity = ENTITY_KINDS.includes(kind as EntityKind) && positiveId(id);
  const quota = isObject(status.data.quota) ? status.data.quota : {};
  const provider = isObject(status.data.provider) ? status.data.provider : {};
  const canGenerate = status.data.enabled === true && status.data.consent === true && provider.configured === true && numberValue(quota.remaining) > 0 && requestConsent && validEntity;

  useEffect(() => setConsent(status.data.consent === true), [status.data.consent]);

  async function saveConsent(event: React.FormEvent) {
    event.preventDefault();
    const result = await action.run(() => api<Dict>("/api/discovery/ai/consent", { method: "POST", body: JSON.stringify({ consent }) }), consent ? t("AI consent saved.") : t("AI consent withdrawn."));
    if (result) {
      setRequestConsent(false);
      status.reload();
    }
  }

  async function generateProposals(event: React.FormEvent) {
    event.preventDefault();
    if (!validEntity) return action.setError(t("Enter a valid entity."));
    if (!requestConsent) return action.setError(t("Explicit consent is required for each AI request."));
    setProposalResult(null);
    const result = await action.run(() => api<Dict>("/api/discovery/ai/proposals", { method: "POST", body: JSON.stringify({ kind, id: Number(id), consent: true }) }), t("Advisory proposals generated."));
    if (result) {
      setProposalResult(result);
      status.reload();
    }
  }

  const proposals = isObject(proposalResult?.proposals) ? proposalResult.proposals : null;
  const keyphrases = Array.isArray(proposals?.keyphrases) ? proposals.keyphrases.filter((value: unknown) => typeof value === "string") : [];
  const internalLinks = Array.isArray(proposals?.internal_links) ? proposals.internal_links.filter(isObject) : [];

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Notice type="warning">{t("AI proposals are advisory only. They are never published automatically. Generating a proposal sends the selected entity’s content to the administrator-approved provider and uses your daily quota.")}</Notice>
    <Card title={t("AI consent & status")}>
      {status.loading ? <Loading /> : status.error ? <ErrorState message={status.error} onRetry={status.reload} /> : <>
        <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            [t("Assistant"), status.data.enabled ? t("Enabled") : t("Disabled")],
            [t("Your consent"), status.data.consent ? t("Granted") : t("Not granted")],
            [t("Provider"), provider.configured ? text(provider.name) || t("Configured") : t("Not configured")],
            [t("Today’s quota"), t("{0} of {1} used", { "0": numberValue(quota.used_today), "1": numberValue(quota.daily_limit) })],
          ].map(([label, value]) => <div key={label} className="rounded-xl border border-rm-border p-3"><dt className="text-xs text-rm-muted">{label}</dt><dd className="mt-1 text-sm font-semibold text-rm-dark">{value}</dd></div>)}
        </dl>
        {text(provider.error) && <div className="mt-4"><Notice type="warning">{t(text(provider.error))}</Notice></div>}
        <form className="mt-5 flex flex-wrap items-end gap-3" onSubmit={saveConsent}>
          <div className="min-w-64 flex-1"><CheckField label={t("I consent to sending selected content to the approved AI provider for advisory suggestions.")} checked={consent} onChange={setConsent} /></div>
          <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : t("Save consent")}</button>
        </form>
        <p className="mt-3 text-xs text-rm-muted">{t("Consent can be withdrawn at any time. Each proposal request still requires a separate confirmation.")}</p>
      </>}
    </Card>
    <Card title={t("Generate advisory proposals")}>
      <form className="space-y-4" onSubmit={generateProposals}>
        <EntityInputs kind={kind} onKind={setKind} id={id} onId={setId} />
        <CheckField label={t("I explicitly consent to this request and understand that the output is advisory only.")} checked={requestConsent} onChange={setRequestConsent} />
        <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || !canGenerate}>{action.pending ? t("Generating…") : t("Generate proposals")}</button>
        {!status.data.enabled && <p className="text-xs text-rm-muted">{t("An administrator must enable AI assistance before proposals can be generated.")}</p>}
        {status.data.enabled && !provider.configured && <p className="text-xs text-rm-muted">{t("An administrator must configure an approved provider first.")}</p>}
        {status.data.enabled && !status.data.consent && <p className="text-xs text-rm-muted">{t("Save your AI consent before generating proposals.")}</p>}
        {numberValue(quota.remaining) <= 0 && <p className="text-xs text-rm-muted">{t("Your daily proposal quota has been reached.")}</p>}
      </form>
      <div className="mt-6">
        {proposals ? <div className="space-y-4">
          <div><h3 className="text-xs font-semibold text-rm-muted">{t("Suggested title")}</h3><p className="mt-1 text-sm text-rm-dark">{text(proposals.title) || t("No title proposed.")}</p></div>
          <div><h3 className="text-xs font-semibold text-rm-muted">{t("Suggested meta description")}</h3><p className="mt-1 text-sm text-rm-dark">{text(proposals.description) || t("No description proposed.")}</p></div>
          <div><h3 className="text-xs font-semibold text-rm-muted">{t("Keyphrases")}</h3>{keyphrases.length ? <div className="mt-2 flex flex-wrap gap-2">{keyphrases.map((phrase: string, index: number) => <span key={`${phrase}-${index}`} className="rounded-full bg-blue-50 px-3 py-1 text-xs text-rm-blue">{phrase}</span>)}</div> : <p className="mt-1 text-sm text-rm-muted">{t("No keyphrases proposed.")}</p>}</div>
          <div><h3 className="text-xs font-semibold text-rm-muted">{t("Internal-link ideas")}</h3>{internalLinks.length ? <ul className="mt-2 space-y-2">{internalLinks.map((link: Dict, index: number) => <li key={index} className="rounded-xl border border-rm-border p-3 text-sm"><strong>{text(link.anchor)}</strong><p className="mt-1 text-rm-muted">{text(link.context)}</p></li>)}</ul> : <p className="mt-1 text-sm text-rm-muted">{t("No internal links proposed.")}</p>}</div>
          <Notice type="info">{t("Review these suggestions and apply any changes manually. Nothing has been published.")}</Notice>
        </div> : <Empty>{t("No advisory proposals have been generated in this session.")}</Empty>}
      </div>
    </Card>
  </div>;
}

function IndexNowTab() {
  const { t } = useI18n();
  const action = useAction();
  const status = useRemoteData<Dict>("/api/discovery/indexnow", DEFAULT_INDEXNOW_STATUS, parseRecord);
  const [urls, setUrls] = useState("");
  const submissions = Array.isArray(status.data.submissions) ? status.data.submissions.filter(isObject) : [];
  const jobs = Array.isArray(status.data.jobs) ? status.data.jobs.filter(isObject) : [];
  const throttle = isObject(status.data.throttle) ? status.data.throttle : { allowed: true, retry_after_seconds: 0 };
  const keyLocation = safeHttpUrl(status.data.key_location);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const values = [...new Set(urls.split(/\r?\n/).map((url) => url.trim()).filter(Boolean))];
    if (!values.length) return action.setError(t("Enter at least one URL to submit."));
    if (values.length > 100) return action.setError(t("Submit at most 100 URLs at a time."));
    const result = await action.run(() => api<Dict>("/api/discovery/indexnow", { method: "POST", body: JSON.stringify({ urls: values }) }), (saved) => t("Submission queued as job {0}.", { "0": numberValue(saved.job_id) }));
    if (result) {
      setUrls("");
      status.reload();
    }
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={t("IndexNow status")}>
      {status.loading ? <Loading /> : status.error ? <ErrorState message={status.error} onRetry={status.reload} /> : <>
        <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            [t("IndexNow"), status.data.enabled ? t("Enabled") : t("Disabled")],
            [t("Configuration"), status.data.configured ? t("Ready") : t("Needs attention")],
            [t("Key file"), status.data.key_configured ? t("Configured") : t("Missing")],
            [t("Throttle"), throttle.allowed === false ? t("Wait {0} seconds", { "0": numberValue(throttle.retry_after_seconds) }) : t("Ready")],
          ].map(([label, value]) => <div key={label} className="rounded-xl border border-rm-border p-3"><dt className="text-xs text-rm-muted">{label}</dt><dd className="mt-1 text-sm font-semibold text-rm-dark">{value}</dd></div>)}
        </dl>
        {text(status.data.error) && <div className="mt-4"><Notice type="warning">{t(text(status.data.error))}</Notice></div>}
        <div className="mt-4 rounded-xl border border-rm-border p-4">
          <p className="text-xs font-medium text-rm-muted">{t("Key file URL")}</p>
          {keyLocation ? <div className="mt-2 flex flex-wrap items-center gap-3"><code className="min-w-0 break-all text-xs" dir="ltr">{keyLocation}</code><a className="rm-btn rm-btn-secondary" href={keyLocation} target="_blank" rel="noreferrer">{t("Open key file")}</a></div> : <p className="mt-2 text-sm text-rm-muted">{t("The key file URL is unavailable until a public site URL and valid key are configured.")}</p>}
          <p className="mt-2 text-[11px] text-rm-muted">{t("This URL comes from the server configuration; no host is assumed here.")}</p>
        </div>
        <button type="button" className="rm-btn rm-btn-secondary mt-4" disabled={status.loading} onClick={status.reload}>{t("Refresh status")}</button>
      </>}
    </Card>
    <Card title={t("Manual submission")}>
      <p className="text-xs leading-relaxed text-rm-muted">{t("Queue one URL per line. URLs must belong to the configured public site origin. Submission is rate-limited and processed by the background worker.")}</p>
      <form className="mt-4 space-y-4" onSubmit={submit}>
        <Field label={t("URLs")}><textarea className="rm-input font-mono text-xs" dir="ltr" rows={6} value={urls} onChange={(event) => setUrls(event.target.value)} placeholder={t("One absolute URL per line")} /></Field>
        <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || status.data.configured !== true || throttle.allowed === false}>{action.pending ? t("Queueing…") : t("Queue submission")}</button>
      </form>
    </Card>
    <div className="grid gap-5 xl:grid-cols-2">
      <Card title={t("Recent submissions")}>
        {submissions.length === 0 ? <Empty>{t("No IndexNow submissions have been recorded.")}</Empty> : <div className="overflow-x-auto"><table className="rm-table">
          <thead><tr><th>{t("Created")}</th><th>{t("URLs")}</th><th>{t("Status")}</th><th>{t("Response")}</th><th>{t("Error")}</th></tr></thead>
          <tbody>{submissions.map((row, index) => <tr key={positiveId(row.id) ? Number(row.id) : index}>
            <td>{text(row.created_at)}</td><td>{Array.isArray(row.urls) ? row.urls.length : 0}</td><td>{t(text(row.status) || "queued")}</td><td>{row.response_code == null ? "—" : numberValue(row.response_code)}</td><td className="max-w-xs break-words">{text(row.error)}</td>
          </tr>)}</tbody>
        </table></div>}
      </Card>
      <Card title={t("Recent jobs")}>
        {jobs.length === 0 ? <Empty>{t("No IndexNow jobs are queued.")}</Empty> : <div className="overflow-x-auto"><table className="rm-table">
          <thead><tr><th>{t("Job")}</th><th>{t("Status")}</th><th>{t("Attempts")}</th><th>{t("Next run")}</th><th>{t("Error")}</th></tr></thead>
          <tbody>{jobs.map((row, index) => <tr key={positiveId(row.id) ? Number(row.id) : index}>
            <td>{numberValue(row.id)}</td><td>{t(text(row.status) || "queued")}</td><td>{numberValue(row.attempts)}</td><td>{text(row.next_run_at)}</td><td className="max-w-xs break-words">{text(row.last_error)}</td>
          </tr>)}</tbody>
        </table></div>}
      </Card>
    </div>
  </div>;
}

function botPreview(policy: BotPolicy): string {
  const lines = ["User-agent: *", "Allow: /", "Disallow: /studio", "Disallow: /api/"];
  if (policy.search === "block") lines.push("", "User-agent: Googlebot", "Disallow: /", "", "User-agent: Bingbot", "Disallow: /");
  if (policy.rest === "block") lines.push("", "User-agent: *", "Disallow: /api/");
  const agents: Array<[BotKey, string]> = [["adsbot", "AdsBot-Google"], ["google_extended", "Google-Extended"], ["gptbot", "GPTBot"], ["ccbot", "CCBot"]];
  for (const [key, agent] of agents) lines.push("", `User-agent: ${agent}`, policy[key] === "block" ? "Disallow: /" : "Allow: /");
  return lines.join("\n");
}

function BotPolicyTab({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useI18n();
  const action = useAction();
  const resource = useRemoteData<BotPolicy>("/api/discovery/bot-policy", DEFAULT_BOTS, parseBotPolicy);
  const [policy, setPolicy] = useState<BotPolicy>(DEFAULT_BOTS);
  useEffect(() => setPolicy(resource.data), [resource.data]);
  const labels: Record<BotKey, string> = {
    search: t("Search crawlers"),
    rest: t("REST API"),
    adsbot: t("AdsBot"),
    google_extended: t("Google-Extended"),
    gptbot: t("GPTBot"),
    ccbot: t("CCBot"),
  };
  const descriptions: Record<BotKey, string> = {
    search: t("Controls Googlebot and Bingbot access to public content."),
    rest: t("Controls wildcard access to the REST API paths."),
    adsbot: t("Controls AdsBot-Google crawling for ads."),
    google_extended: t("Controls Google-Extended access for AI training and generation."),
    gptbot: t("Controls GPTBot access to site content."),
    ccbot: t("Controls CCBot access to site content."),
  };

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const result = await action.run(() => api<BotPolicy>("/api/discovery/bot-policy", { method: "POST", body: JSON.stringify(policy) }), t("Bot policy saved."));
    if (result) {
      resource.setData(parseBotPolicy(result));
      resource.reload();
    }
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    {!isAdmin && <Notice type="info">{t("You can review bot policy, but only administrators can change it.")}</Notice>}
    <Card title={t("Bot access policy")}>
      {resource.loading ? <Loading /> : resource.error ? <ErrorState message={resource.error} onRetry={resource.reload} /> : <form className="space-y-4" onSubmit={save}>
        <div className="grid gap-3 lg:grid-cols-2">
          {BOT_KEYS.map((key) => <div key={key} className="rounded-xl border border-rm-border p-4">
            <Field label={labels[key]} hint={descriptions[key]}>
              <select className="rm-input" value={policy[key]} disabled={!isAdmin} onChange={(event) => setPolicy((current) => ({ ...current, [key]: event.target.value }))}>
                <option value="allow">{t("Allow")}</option><option value="block">{t("Block")}</option>
              </select>
            </Field>
          </div>)}
        </div>
        {isAdmin && <div className="flex justify-end"><button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : t("Save bot policy")}</button></div>}
      </form>}
    </Card>
    <Card title={t("Policy preview")}>
      {resource.loading ? <Loading /> : resource.error ? <ErrorState message={resource.error} onRetry={resource.reload} /> : <>
        <p className="text-xs text-rm-muted">{t("This preview shows the bot-specific portion of robots.txt. The public endpoint also includes standard workspace restrictions and sitemap links.")}</p>
        <pre className="mt-4 overflow-auto rounded-xl border border-rm-border bg-[#f6f8f2] p-4 text-xs leading-relaxed text-rm-dark" dir="ltr">{botPreview(policy)}</pre>
        <a href="/robots.txt" target="_blank" rel="noreferrer" className="rm-btn rm-btn-secondary mt-4">{t("Open public robots.txt")}</a>
      </>}
    </Card>
  </div>;
}

function robotsMetaPreview(settings: SettingsData, kind: DefaultKind, t: Translate): string {
  const policy = settings.defaults[kind];
  const directives: string[] = [];
  if (policy.robots_index === "noindex") directives.push("noindex");
  if (!policy.robots_follow) directives.push("nofollow");
  if (policy.robots_index !== "noindex") {
    if (settings.robots.max_snippet >= 0) directives.push(`max-snippet:${settings.robots.max_snippet}`);
    if (settings.robots.max_video_preview >= 0) directives.push(`max-video-preview:${settings.robots.max_video_preview}`);
    directives.push(`max-image-preview:${settings.robots.max_image_preview}`);
  }
  return directives.join(", ") || (policy.robots_index === "inherit" ? t("Inherited site policy") : "index, follow");
}

function DefaultsTab() {
  const { t } = useI18n();
  const action = useAction();
  const settings = useRemoteData<SettingsData>("/api/discovery/settings", INITIAL_SETTINGS, parseSettings);
  const [previewKind, setPreviewKind] = useState<DefaultKind>("post");
  const outputFields: Array<[keyof SettingsData, string]> = [
    ["enabled", t("Enable Search Intelligence")],
    ["redirects_enabled", t("Enable redirects")],
    ["llms_enabled", t("Enable LLMs output")],
    ["schema_aggregation_enabled", t("Enable schema aggregation")],
    ["news_enabled", t("Enable news sitemap")],
    ["video_enabled", t("Enable video sitemap")],
    ["shop_in_sitemap", t("Include the shop in the sitemap")],
    ["inspector_enabled", t("Enable public inspector")],
    ["indexnow_enabled", t("Enable IndexNow")],
  ];

  function update<K extends keyof SettingsData>(key: K, value: SettingsData[K]) {
    settings.setData((current) => ({ ...current, [key]: value }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const result = await action.run(() => api<Dict>("/api/discovery/settings", { method: "POST", body: JSON.stringify(settings.data) }), t("Search Intelligence settings saved."));
    if (result) settings.setData(parseSettings(result));
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    {settings.loading ? <Card title={t("Outputs & defaults")}><Loading /></Card> : settings.error ? <ErrorState message={settings.error} onRetry={settings.reload} /> : <form className="space-y-5" onSubmit={save}>
      <Card title={t("Outputs & defaults")}>
        <p className="text-sm leading-relaxed text-rm-muted">{t("These administrator settings control public discovery outputs, default indexing, analysis targets, and robots preview directives.")}</p>
        <div className="mt-5 grid gap-3 lg:grid-cols-2">
          {outputFields.map(([key, label]) => <div key={key} className="rounded-xl border border-rm-border p-3"><CheckField label={label} checked={Boolean(settings.data[key])} onChange={(value) => update(key, value as SettingsData[typeof key])} /></div>)}
        </div>
        <div className="mt-5 grid gap-3 lg:grid-cols-3">
          <Field label={t("Sitemap page size")} hint={t("Between 100 and 5,000 URLs per page.")}><input className="rm-input" type="number" min="100" max="5000" value={settings.data.sitemap_page_size} onChange={(event) => update("sitemap_page_size", Number(event.target.value))} /></Field>
          <Field label={t("Site representation")}><select className="rm-input" value={settings.data.site_representation} onChange={(event) => update("site_representation", event.target.value as SettingsData["site_representation"])}><option value="organization">{t("Organization")}</option><option value="person">{t("Person")}</option><option value="both">{t("Both")}</option></select></Field>
          <Field label={t("Person user ID")} hint={t("Used for person or combined representation.")}><input className="rm-input" type="number" min="0" value={settings.data.person_user_id} disabled={settings.data.site_representation === "organization"} onChange={(event) => update("person_user_id", Number(event.target.value))} /></Field>
          <Field label={t("Mastodon profile URL")} hint={t("Publishes a rel=me link on the homepage for profile verification.")}><input className="rm-input" type="url" dir="ltr" value={settings.data.organization?.mastodon || ""} onChange={(event) => update("organization", { ...settings.data.organization, mastodon: event.target.value })} placeholder="https://mastodon.social/@example" /></Field>
        </div>
        {settings.data.indexnow_enabled && <div className="mt-4"><Notice type="info">{t("A valid IndexNow key is generated automatically when needed. The public key-file URL is shown in the IndexNow tab.")}</Notice></div>}
      </Card>

      <Card title={t("Default indexing")}>
        <p className="text-xs leading-relaxed text-rm-muted">{t("Entity profiles can override these defaults. Inherit uses the site-wide indexing policy.")}</p>
        <div className="mt-4 overflow-x-auto"><table className="rm-table">
          <thead><tr><th>{t("Content kind")}</th><th>{t("Robots index")}</th><th>{t("Follow links")}</th></tr></thead>
          <tbody>{DEFAULT_KINDS.map((kind) => <tr key={kind}>
            <td>{t(kind)}</td>
            <td><select className="rm-input !min-h-9 !py-1.5" value={settings.data.defaults[kind].robots_index} onChange={(event) => update("defaults", { ...settings.data.defaults, [kind]: { ...settings.data.defaults[kind], robots_index: event.target.value as "inherit" | "index" | "noindex" } })}><option value="inherit">{t("Inherit")}</option><option value="index">{t("Index")}</option><option value="noindex">{t("No index")}</option></select></td>
            <td><input type="checkbox" checked={settings.data.defaults[kind].robots_follow} onChange={(event) => update("defaults", { ...settings.data.defaults, [kind]: { ...settings.data.defaults[kind], robots_follow: event.target.checked } })} aria-label={t("Follow links for {0}", { "0": t(kind) })} /></td>
          </tr>)}</tbody>
        </table></div>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={t("Analysis targets")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Analysis locale")}><input className="rm-input" dir="ltr" value={settings.data.analysis.locale} onChange={(event) => update("analysis", { ...settings.data.analysis, locale: event.target.value })} /></Field>
            <Field label={t("Target words")}><input className="rm-input" type="number" min="30" max="5000" value={settings.data.analysis.target_words} onChange={(event) => update("analysis", { ...settings.data.analysis, target_words: Number(event.target.value) })} /></Field>
            <Field label={t("Cornerstone target words")}><input className="rm-input" type="number" min="100" max="20000" value={settings.data.analysis.cornerstone_target_words} onChange={(event) => update("analysis", { ...settings.data.analysis, cornerstone_target_words: Number(event.target.value) })} /></Field>
            <Field label={t("Meta description target")}><input className="rm-input" type="number" min="40" max="180" value={settings.data.analysis.meta_description_target} onChange={(event) => update("analysis", { ...settings.data.analysis, meta_description_target: Number(event.target.value) })} /></Field>
            <Field label={t("Meta description maximum")}><input className="rm-input" type="number" min="100" max="320" value={settings.data.analysis.meta_description_max} onChange={(event) => update("analysis", { ...settings.data.analysis, meta_description_max: Number(event.target.value) })} /></Field>
            <Field label={t("Maximum keyphrase words")}><input className="rm-input" type="number" min="1" max="10" value={settings.data.analysis.max_keyphrase_words} onChange={(event) => update("analysis", { ...settings.data.analysis, max_keyphrase_words: Number(event.target.value) })} /></Field>
          </div>
        </Card>
        <Card title={t("AI assistance defaults")}>
          <div className="space-y-3">
            <CheckField label={t("Enable AI assistance")} checked={settings.data.ai.enabled} onChange={(enabled) => update("ai", { ...settings.data.ai, enabled })} />
            <Field label={t("Approved translation service ID")} hint={t("Choose an administrator-approved language-model service ID.")}><input className="rm-input" type="number" min="0" value={settings.data.ai.translation_service_id} onChange={(event) => update("ai", { ...settings.data.ai, translation_service_id: Number(event.target.value) })} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Daily proposal limit")}><input className="rm-input" type="number" min="1" max="1000" value={settings.data.ai.daily_limit} onChange={(event) => update("ai", { ...settings.data.ai, daily_limit: Number(event.target.value) })} /></Field>
              <Field label={t("Maximum content characters")}><input className="rm-input" type="number" min="150" max="100000" value={settings.data.ai.max_content_characters} onChange={(event) => update("ai", { ...settings.data.ai, max_content_characters: Number(event.target.value) })} /></Field>
            </div>
          </div>
        </Card>
      </div>

      <Card title={t("Robots preview controls")}>
        <p className="text-xs leading-relaxed text-rm-muted">{t("These limits appear in indexable page metadata. A value of -1 omits the snippet or video limit.")}</p>
        <div className="mt-4 grid gap-3 lg:grid-cols-3">
          <Field label={t("Maximum snippet")}><input className="rm-input" type="number" min="-1" max="10000" value={settings.data.robots.max_snippet} onChange={(event) => update("robots", { ...settings.data.robots, max_snippet: Number(event.target.value) })} /></Field>
          <Field label={t("Maximum video preview")}><input className="rm-input" type="number" min="-1" max="10000" value={settings.data.robots.max_video_preview} onChange={(event) => update("robots", { ...settings.data.robots, max_video_preview: Number(event.target.value) })} /></Field>
          <Field label={t("Maximum image preview")}><select className="rm-input" value={typeof settings.data.robots.max_image_preview === "string" ? settings.data.robots.max_image_preview : "custom"} onChange={(event) => update("robots", { ...settings.data.robots, max_image_preview: event.target.value === "custom" ? 0 : event.target.value as "large" | "none" })}><option value="large">{t("Large")}</option><option value="none">{t("None")}</option><option value="custom">{t("Custom size")}</option></select></Field>
          {typeof settings.data.robots.max_image_preview === "number" && <Field label={t("Custom image preview size")}><input className="rm-input" type="number" min="0" max="1" step="0.1" value={settings.data.robots.max_image_preview} onChange={(event) => update("robots", { ...settings.data.robots, max_image_preview: Number(event.target.value) })} /></Field>}
        </div>
        <div className="mt-5 rounded-xl border border-rm-border p-4">
          <Field label={t("Preview content kind")} className="max-w-xs"><select className="rm-input" value={previewKind} onChange={(event) => setPreviewKind(event.target.value as DefaultKind)}>{DEFAULT_KINDS.map((kind) => <option key={kind} value={kind}>{t(kind)}</option>)}</select></Field>
          <p className="mt-4 text-xs font-medium text-rm-muted">{t("Meta robots preview")}</p>
          <pre className="mt-2 rounded-lg bg-[#f6f8f2] p-3 text-xs text-rm-dark" dir="ltr">{robotsMetaPreview(settings.data, previewKind, t)}</pre>
        </div>
      </Card>
      <div className="flex justify-end"><button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : t("Save settings")}</button></div>
    </form>}
  </div>;
}

interface PlanDraft {
  id: number | null;
  title: string;
  brief: string;
  lang: string;
  status: "draft" | "ready" | "archived";
  target_date: string;
  items: string;
}

function PlansTab() {
  const { t, locale } = useI18n();
  const action = useAction();
  const plans = useRemoteData<Dict[]>("/api/discovery/plans", EMPTY_ROWS, parseRows);
  const blank = (): PlanDraft => ({ id: null, title: "", brief: "", lang: locale === "fa" ? "fa" : "en", status: "draft", target_date: "", items: "[]" });
  const [draft, setDraft] = useState<PlanDraft>(blank);

  function update<K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function edit(row: Dict) {
    setDraft({
      id: positiveId(row.id) ? Number(row.id) : null,
      title: text(row.title),
      brief: text(row.brief),
      lang: text(row.lang),
      status: ["draft", "ready", "archived"].includes(row.status) ? row.status : "draft",
      target_date: text(row.target_date),
      items: safeJson(Array.isArray(row.items) ? row.items : [], t),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.title.trim()) return action.setError(t("A plan title is required."));
    try {
      const items = parseJsonText(draft.items, t, "array");
      const payload = { title: draft.title.trim(), brief: draft.brief, lang: draft.lang, status: draft.status, target_date: draft.target_date || null, items };
      const result = await action.run(() => api<Dict>(draft.id ? `/api/discovery/plans/${draft.id}` : "/api/discovery/plans", { method: draft.id ? "PATCH" : "POST", body: JSON.stringify(payload) }), draft.id ? t("Content plan updated.") : t("Content plan created."));
      if (result) {
        setDraft(blank());
        plans.reload();
      }
    } catch (error) {
      action.setError(errorMessage(error, "Check the plan items JSON.", t));
    }
  }

  async function remove(row: Dict) {
    if (!positiveId(row.id) || !window.confirm(t("Delete this content plan permanently?"))) return;
    const result = await action.run(() => api<Dict>(`/api/discovery/plans/${row.id}`, { method: "DELETE" }), t("Content plan deleted."));
    if (result) {
      if (draft.id === Number(row.id)) setDraft(blank());
      plans.reload();
    }
  }

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={draft.id ? t("Edit content plan") : t("Create content plan")}>
      <form className="space-y-4" onSubmit={save}>
        <div className="grid gap-3 lg:grid-cols-2">
          <Field label={t("Plan title")}><input className="rm-input" value={draft.title} onChange={(event) => update("title", event.target.value)} /></Field>
          <Field label={t("Language")}><input className="rm-input" dir="ltr" value={draft.lang} onChange={(event) => update("lang", event.target.value)} /></Field>
          <Field label={t("Status")}><select className="rm-input" value={draft.status} onChange={(event) => update("status", event.target.value as PlanDraft["status"])}><option value="draft">{t("Draft")}</option><option value="ready">{t("Ready")}</option><option value="archived">{t("Archived")}</option></select></Field>
          <Field label={t("Target date")}><input className="rm-input" type="date" value={draft.target_date} onChange={(event) => update("target_date", event.target.value)} /></Field>
        </div>
        <Field label={t("Brief")}><textarea className="rm-input" rows={4} value={draft.brief} onChange={(event) => update("brief", event.target.value)} /></Field>
        <JsonInput label={t("Plan items JSON")} value={draft.items} onChange={(value) => update("items", value)} error={jsonProblem(draft.items, t, "array")} rows={12} placeholder={t("JSON array of title, intent, keyphrases, outline, and internal links.")} />
        <div className="flex flex-wrap justify-end gap-2">
          {draft.id && <button type="button" className="rm-btn rm-btn-ghost" onClick={() => setDraft(blank())}>{t("Cancel edit")}</button>}
          <button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || Boolean(jsonProblem(draft.items, t, "array"))}>{action.pending ? t("Saving…") : draft.id ? t("Update plan") : t("Create plan")}</button>
        </div>
      </form>
    </Card>
    <Card title={t("Content plans")}>
      {plans.loading ? <Loading /> : plans.error ? <ErrorState message={plans.error} onRetry={plans.reload} /> : plans.data.length === 0 ? <Empty>{t("No content plans have been created yet.")}</Empty> : <div className="space-y-3">
        {plans.data.map((row, index) => <article key={positiveId(row.id) ? Number(row.id) : index} className="rounded-xl border border-rm-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h3 className="font-semibold text-rm-dark">{text(row.title)}</h3><p className="mt-1 text-xs text-rm-muted">{t(text(row.status) || "draft")} · {text(row.lang) || "—"} · {text(row.target_date) || t("No target date")} · {t("{0} items", { "0": Array.isArray(row.items) ? row.items.length : 0 })}</p></div>
            <div className="flex gap-2"><button type="button" className="rm-btn rm-btn-secondary !px-3 !py-1 !text-xs" onClick={() => edit(row)}>{t("Edit")}</button><button type="button" className="rm-btn rm-btn-danger !px-3 !py-1 !text-xs" disabled={action.pending} onClick={() => void remove(row)}>{t("Delete")}</button></div>
          </div>
          {text(row.brief) && <p className="mt-3 whitespace-pre-wrap text-sm text-rm-muted">{text(row.brief)}</p>}
        </article>)}
      </div>}
    </Card>
  </div>;
}

interface RepresentationDraft extends Dict {
  id: number | null;
  entity_kind: string;
  entity_id: string;
  kind: string;
  data: string;
  enabled: boolean;
}

interface ConnectionDraft extends Dict {
  id: number | null;
  name: string;
  kind: string;
  base_url: string;
  api_key: string;
  headers: string;
  config: string;
  enabled: boolean;
}

function RepresentationsTab() {
  const { t } = useI18n();
  const action = useAction();
  const blankPerson = () => ({ user_id: "", honorific: "", job_title: "", employer: "", same_as: "", knows_about: "", awards: "", languages: "", birth_date: "", gender: "" });
  const [person, setPerson] = useState(blankPerson);
  const representations = useRemoteData<Dict[]>("/api/discovery/representations", EMPTY_ROWS, parseRows);
  const connections = useRemoteData<Dict[]>("/api/discovery/connections", EMPTY_ROWS, parseRows);
  const blankRepresentation = (): RepresentationDraft => ({ id: null, entity_kind: "site", entity_id: "0", kind: "organization", data: "{}", enabled: true });
  const blankConnection = (): ConnectionDraft => ({ id: null, name: "", kind: "search_console", base_url: "", api_key: "", headers: "{}", config: "{}", enabled: true });
  const [representation, setRepresentation] = useState<RepresentationDraft>(blankRepresentation);
  const [connection, setConnection] = useState<ConnectionDraft>(blankConnection);
  const representationProblem = jsonProblem(representation.data, t, "object");
  const headersProblem = jsonProblem(connection.headers, t, "object");
  const configProblem = jsonProblem(connection.config, t, "object");

  function updatePerson(key: keyof ReturnType<typeof blankPerson>, value: string) {
    setPerson((current) => ({ ...current, [key]: value }));
  }

  async function loadPerson() {
    const id = Number(person.user_id);
    if (!positiveId(id)) return action.setError(t("Enter a valid user ID."));
    try {
      const result = await action.run(() => api<Dict>(`/api/discovery/people/${id}`), t("Person profile loaded."));
      const row = isObject(result) ? result : {};
      setPerson({
        user_id: String(id), honorific: text(row.honorific), job_title: text(row.job_title),
        employer: text(row.employer), same_as: textList(row.same_as), knows_about: textList(row.knows_about),
        awards: textList(row.awards), languages: textList(row.languages), birth_date: text(row.birth_date), gender: text(row.gender),
      });
    } catch (error) {
      action.setError(errorMessage(error, "Unable to load person profile.", t));
    }
  }

  async function savePerson(event: React.FormEvent) {
    event.preventDefault();
    const id = Number(person.user_id);
    if (!positiveId(id)) return action.setError(t("Enter a valid user ID."));
    const values = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);
    const payload = {
      user_id: id, honorific: person.honorific.trim(), job_title: person.job_title.trim(),
      employer: person.employer.trim(), same_as: values(person.same_as), knows_about: values(person.knows_about),
      awards: values(person.awards), languages: values(person.languages), birth_date: person.birth_date, gender: person.gender.trim(),
    };
    const result = await action.run(() => api<Dict>(`/api/discovery/people/${id}`, { method: "POST", body: JSON.stringify(payload) }), t("Person profile saved."));
    if (result) setPerson((current) => ({ ...current, user_id: String(id) }));
  }

  function updateRepresentation<K extends keyof RepresentationDraft>(key: K, value: RepresentationDraft[K]) {
    setRepresentation((current) => ({ ...current, [key]: value }));
  }

  function updateConnection<K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) {
    setConnection((current) => ({ ...current, [key]: value }));
  }

  function editRepresentation(row: Dict) {
    setRepresentation({
      id: positiveId(row.id) ? Number(row.id) : null,
      entity_kind: text(row.entity_kind) || "site",
      entity_id: String(numberValue(row.entity_id)),
      kind: text(row.kind) || "organization",
      data: safeJson(isObject(row.data) ? row.data : {}, t),
      enabled: row.enabled !== false,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function editConnection(row: Dict) {
    setConnection({
      id: positiveId(row.id) ? Number(row.id) : null,
      name: text(row.name),
      kind: text(row.kind) || "custom",
      base_url: text(row.base_url),
      api_key: "",
      headers: safeJson(isObject(row.headers) ? row.headers : {}, t),
      config: safeJson(isObject(row.config) ? row.config : {}, t),
      enabled: row.enabled !== false,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveRepresentation(event: React.FormEvent) {
    event.preventDefault();
    try {
      const data = parseJsonText(representation.data, t, "object");
      const fixedEntity = representation.entity_kind === "site" || representation.entity_kind === "location";
      const entityId = fixedEntity ? 0 : Number(representation.entity_id);
      if (!fixedEntity && !positiveId(entityId)) throw new Error(t("Enter a valid entity ID."));
      const payload: Dict = { entity_kind: representation.entity_kind, entity_id: entityId, kind: representation.kind, data, enabled: representation.enabled };
      if (representation.id) payload.id = representation.id;
      const result = await action.run(() => api<Dict>("/api/discovery/representations", { method: "POST", body: JSON.stringify(payload) }), t("Representation saved."));
      if (result) {
        setRepresentation(blankRepresentation());
        representations.reload();
      }
    } catch (error) {
      action.setError(errorMessage(error, "Check the representation data.", t));
    }
  }

  async function saveConnection(event: React.FormEvent) {
    event.preventDefault();
    if (!connection.name.trim()) return action.setError(t("A connection name is required."));
    try {
      const headers = parseJsonText(connection.headers, t, "object");
      const config = parseJsonText(connection.config, t, "object");
      const payload: Dict = { name: connection.name.trim(), kind: connection.kind, base_url: connection.base_url, headers, config, enabled: connection.enabled };
      if (connection.id) payload.id = connection.id;
      if (connection.api_key) payload.api_key = connection.api_key;
      const result = await action.run(() => api<Dict>("/api/discovery/connections", { method: "POST", body: JSON.stringify(payload) }), t("Connection saved."));
      if (result) {
        setConnection((current) => ({ ...current, id: positiveId(result.id) ? Number(result.id) : current.id, api_key: "" }));
        connections.reload();
      }
    } catch (error) {
      action.setError(errorMessage(error, "Check the connection JSON.", t));
    }
  }

  async function deleteRepresentation(row: Dict) {
    if (!positiveId(row.id) || !window.confirm(t("Delete this representation permanently?"))) return;
    const result = await action.run(() => api<Dict>(`/api/discovery/representations/${row.id}`, { method: "DELETE" }), t("Representation deleted."));
    if (result) representations.reload();
  }

  async function deleteConnection(row: Dict) {
    if (!positiveId(row.id) || !window.confirm(t("Delete this connection permanently?"))) return;
    const result = await action.run(() => api<Dict>(`/api/discovery/connections/${row.id}`, { method: "DELETE" }), t("Connection deleted."));
    if (result) connections.reload();
  }

  const representationPlaceholders: Record<string, string> = {
    organization: t("Organization name, URL, logo, and contact details as JSON."),
    local: t("Local business name, address, opening hours, and coordinates as JSON."),
    video: t("Video name, description, thumbnail URL, content URL, and upload date as JSON."),
    news: t("News headline, description, publication date, and image as JSON."),
  };

  return <div className="space-y-5">
    <ActionNotices error={action.error} success={action.success} />
    <Card title={t("Person profile")}>
      <p className="text-sm leading-relaxed text-rm-muted">{t("Public person details enrich author nodes and the site person representation. Separate list values with commas.")}</p>
      <form className="mt-4 space-y-4" onSubmit={savePerson}>
        <div className="grid gap-3 lg:grid-cols-3">
          <Field label={t("User ID")}><input className="rm-input" type="number" min="1" value={person.user_id} onChange={(event) => updatePerson("user_id", event.target.value)} /></Field>
          <Field label={t("Honorific")}><input className="rm-input" value={person.honorific} onChange={(event) => updatePerson("honorific", event.target.value)} /></Field>
          <Field label={t("Job title")}><input className="rm-input" value={person.job_title} onChange={(event) => updatePerson("job_title", event.target.value)} /></Field>
          <Field label={t("Employer")}><input className="rm-input" value={person.employer} onChange={(event) => updatePerson("employer", event.target.value)} /></Field>
          <Field label={t("Birth date")}><input className="rm-input" type="date" value={person.birth_date} onChange={(event) => updatePerson("birth_date", event.target.value)} /></Field>
          <Field label={t("Gender")}><input className="rm-input" value={person.gender} onChange={(event) => updatePerson("gender", event.target.value)} /></Field>
          <Field label={t("Same as URLs")} hint={t("Separate list values with commas.")}><input className="rm-input" dir="ltr" value={person.same_as} onChange={(event) => updatePerson("same_as", event.target.value)} /></Field>
          <Field label={t("Knows about")} hint={t("Separate list values with commas.")}><input className="rm-input" value={person.knows_about} onChange={(event) => updatePerson("knows_about", event.target.value)} /></Field>
          <Field label={t("Awards")} hint={t("Separate list values with commas.")}><input className="rm-input" value={person.awards} onChange={(event) => updatePerson("awards", event.target.value)} /></Field>
          <Field label={t("Languages")} hint={t("Separate list values with commas.")}><input className="rm-input" value={person.languages} onChange={(event) => updatePerson("languages", event.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap justify-end gap-2"><button type="button" className="rm-btn rm-btn-secondary" disabled={action.pending} onClick={() => void loadPerson()}>{t("Load person profile")}</button><button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending}>{action.pending ? t("Saving…") : t("Save person profile")}</button></div>
      </form>
    </Card>

    <Card title={representation.id ? t("Edit representation") : t("Create representation")}>
      <p className="text-sm leading-relaxed text-rm-muted">{t("Representations add organization, local business, video, or news data to the native knowledge graph.")}</p>
      <form className="mt-4 space-y-4" onSubmit={saveRepresentation}>
        <div className="grid gap-3 lg:grid-cols-3">
          <Field label={t("Entity kind")}><select className="rm-input" value={representation.entity_kind} onChange={(event) => updateRepresentation("entity_kind", event.target.value)}>{["site", "post", "page", "product", "term", "location"].map((kind) => <option key={kind} value={kind}>{t(kind)}</option>)}</select></Field>
          <Field label={t("Entity ID")}><input className="rm-input" type="number" min="0" disabled={representation.entity_kind === "site" || representation.entity_kind === "location"} value={representation.entity_id} onChange={(event) => updateRepresentation("entity_id", event.target.value)} /></Field>
          <Field label={t("Representation type")}><select className="rm-input" value={representation.kind} onChange={(event) => updateRepresentation("kind", event.target.value)}>{["organization", "local", "video", "news"].map((kind) => <option key={kind} value={kind}>{t(kind)}</option>)}</select></Field>
        </div>
        <JsonInput label={t("Representation data JSON")} value={representation.data} onChange={(value) => updateRepresentation("data", value)} error={representationProblem} rows={10} placeholder={representationPlaceholders[representation.kind]} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CheckField label={t("Enable representation")} checked={representation.enabled} onChange={(enabled) => updateRepresentation("enabled", enabled)} />
          <div className="flex gap-2">{representation.id && <button type="button" className="rm-btn rm-btn-ghost" onClick={() => setRepresentation(blankRepresentation())}>{t("Cancel edit")}</button>}<button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || Boolean(representationProblem)}>{action.pending ? t("Saving…") : t("Save representation")}</button></div>
        </div>
      </form>
      <div className="mt-6">
        {representations.loading ? <Loading /> : representations.error ? <ErrorState message={representations.error} onRetry={representations.reload} /> : representations.data.length === 0 ? <Empty>{t("No representations have been created yet.")}</Empty> : <div className="space-y-3">
          {representations.data.map((row, index) => <article key={positiveId(row.id) ? Number(row.id) : index} className="rounded-xl border border-rm-border p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold text-rm-dark">{t(text(row.kind) || "organization")}</h3><p className="text-xs text-rm-muted">{text(row.entity_kind)}:{numberValue(row.entity_id)} · {row.enabled ? t("Enabled") : t("Disabled")}</p></div><div className="flex gap-2"><button type="button" className="rm-btn rm-btn-secondary !px-3 !py-1 !text-xs" onClick={() => editRepresentation(row)}>{t("Edit")}</button><button type="button" className="rm-btn rm-btn-danger !px-3 !py-1 !text-xs" disabled={action.pending} onClick={() => void deleteRepresentation(row)}>{t("Delete")}</button></div></div>
            <JsonBlock value={row.data} />
          </article>)}
        </div>}
      </div>
    </Card>

    <Card title={connection.id ? t("Edit connection") : t("Create connection")}>
      <Notice type="info">{t("API keys are write-only. Existing keys are never loaded into this form or displayed. Leave the key blank when editing to keep the stored key.")}</Notice>
      <form className="mt-4 space-y-4" onSubmit={saveConnection}>
        <div className="grid gap-3 lg:grid-cols-2">
          <Field label={t("Connection name")}><input className="rm-input" value={connection.name} onChange={(event) => updateConnection("name", event.target.value)} /></Field>
          <Field label={t("Connection type")}><select className="rm-input" value={connection.kind} onChange={(event) => updateConnection("kind", event.target.value)}>{["keywords", "ranking", "search_console", "analytics", "pagespeed", "mastodon", "algolia", "custom"].map((kind) => <option key={kind} value={kind}>{t(kind)}</option>)}</select></Field>
          <Field label={t("Base URL")}><input className="rm-input" type="url" dir="ltr" value={connection.base_url} onChange={(event) => updateConnection("base_url", event.target.value)} placeholder="https://example.com" /></Field>
          <Field label={t("API key")} hint={t("Write-only. Blank keeps the existing key when editing.")}><input className="rm-input" type="password" dir="ltr" autoComplete="new-password" value={connection.api_key} onChange={(event) => updateConnection("api_key", event.target.value)} /></Field>
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <JsonInput label={t("Headers JSON")} value={connection.headers} onChange={(value) => updateConnection("headers", value)} error={headersProblem} rows={7} />
          <JsonInput label={t("Configuration JSON")} value={connection.config} onChange={(value) => updateConnection("config", value)} error={configProblem} rows={7} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CheckField label={t("Enable connection")} checked={connection.enabled} onChange={(enabled) => updateConnection("enabled", enabled)} />
          <div className="flex gap-2">{connection.id && <button type="button" className="rm-btn rm-btn-ghost" onClick={() => setConnection(blankConnection())}>{t("Cancel edit")}</button>}<button type="submit" className="rm-btn rm-btn-primary" disabled={action.pending || Boolean(headersProblem) || Boolean(configProblem)}>{action.pending ? t("Saving…") : t("Save connection")}</button></div>
        </div>
      </form>
      <div className="mt-6">
        {connections.loading ? <Loading /> : connections.error ? <ErrorState message={connections.error} onRetry={connections.reload} /> : connections.data.length === 0 ? <Empty>{t("No connections have been created yet.")}</Empty> : <div className="overflow-x-auto"><table className="rm-table">
          <thead><tr><th>{t("Name")}</th><th>{t("Type")}</th><th>{t("Base URL")}</th><th>{t("API key")}</th><th>{t("Enabled")}</th><th>{t("Actions")}</th></tr></thead>
          <tbody>{connections.data.map((row, index) => <tr key={positiveId(row.id) ? Number(row.id) : index}>
            <td>{text(row.name)}</td><td>{t(text(row.kind) || "custom")}</td><td className="max-w-xs break-all" dir="ltr">{text(row.base_url) || "—"}</td><td>{row.has_key ? t("Stored") : t("Not set")}</td><td>{row.enabled ? t("Yes") : t("No")}</td>
            <td><div className="flex gap-2"><button type="button" className="rm-btn rm-btn-secondary !px-3 !py-1 !text-xs" onClick={() => editConnection(row)}>{t("Edit")}</button><button type="button" className="rm-btn rm-btn-danger !px-3 !py-1 !text-xs" disabled={action.pending} onClick={() => void deleteConnection(row)}>{t("Delete")}</button></div></td>
          </tr>)}</tbody>
        </table></div>}
      </div>
    </Card>
  </div>;
}

const TABS: Array<{ id: TabId; label: string; adminOnly?: boolean }> = [
  { id: "overview", label: "Overview" },
  { id: "profiles", label: "Profiles & bulk" },
  { id: "redirects", label: "Redirects" },
  { id: "links", label: "Links & workouts" },
  { id: "schema", label: "Schema" },
  { id: "ai", label: "AI proposals" },
  { id: "indexnow", label: "IndexNow" },
  { id: "bots", label: "Bot policy" },
  { id: "defaults", label: "Outputs & defaults", adminOnly: true },
  { id: "plans", label: "Content plans" },
  { id: "representations", label: "Representations & connections", adminOnly: true },
];

export default function DiscoveryStudio() {
  const { t } = useI18n();
  const user = useAdminUser();
  const isAdmin = user?.role === "administrator";
  const canEdit = user?.role === "administrator" || user?.role === "editor";
  const [tab, setTab] = useState<TabId>("overview");

  useEffect(() => {
    if (TABS.find((item) => item.id === tab)?.adminOnly && !isAdmin) setTab("overview");
  }, [isAdmin, tab]);

  return <div className="space-y-5">
    <PageHeader title={t("Search Intelligence")} action={<a href="/sitemap.xml" target="_blank" rel="noreferrer" className="rm-btn rm-btn-secondary">{t("Open sitemap")}</a>} />
    <p className="max-w-3xl text-sm leading-relaxed text-rm-muted">{t("A native console for search profiles, redirects, internal links, structured data, submissions, bot policy, and public discovery outputs.")}</p>
    {!isAdmin && <Notice type="info">{t("Outputs & defaults and Representations & connections are available to administrators only. Other tools respect each API’s role and per-entity permissions.")}</Notice>}
    <div className="overflow-x-auto border-b border-rm-border" role="tablist" aria-label={t("Search Intelligence sections")}>
      <div className="flex min-w-max gap-1 pb-2">
        {TABS.map((item) => <button
          key={item.id}
          id={`search-tab-${item.id}`}
          type="button"
          role="tab"
          aria-selected={tab === item.id}
          aria-controls={`search-panel-${item.id}`}
          aria-disabled={item.adminOnly && !isAdmin}
          disabled={item.adminOnly && !isAdmin}
          className={`rm-btn ${tab === item.id ? "rm-btn-primary" : "rm-btn-ghost"}`}
          onClick={() => setTab(item.id)}
        >{t(item.label)}{item.adminOnly && !isAdmin ? ` · ${t("Admin")}` : ""}</button>)}
      </div>
    </div>
    <div id={`search-panel-${tab}`} role="tabpanel" aria-labelledby={`search-tab-${tab}`} className="min-w-0">
      {tab === "overview" && <OverviewTab isAdmin={Boolean(isAdmin)} canEdit={canEdit} onOpen={setTab} />}
      {tab === "profiles" && <ProfilesTab />}
      {tab === "redirects" && <RedirectsTab isAdmin={Boolean(isAdmin)} />}
      {tab === "links" && <LinksTab />}
      {tab === "schema" && <SchemaTab isAdmin={Boolean(isAdmin)} />}
      {tab === "ai" && <AiTab />}
      {tab === "indexnow" && <IndexNowTab />}
      {tab === "bots" && <BotPolicyTab isAdmin={Boolean(isAdmin)} />}
      {tab === "defaults" && (isAdmin ? <DefaultsTab /> : <AdminOnly />)}
      {tab === "plans" && <PlansTab />}
      {tab === "representations" && (isAdmin ? <RepresentationsTab /> : <AdminOnly />)}
    </div>
    <div className="pt-2 text-center text-[11px] text-rm-muted"><Link href="/studio" className="hover:underline">{t("Back to studio")}</Link></div>
  </div>;
}
