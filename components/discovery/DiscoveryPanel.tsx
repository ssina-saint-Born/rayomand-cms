"use client";

import React, { useEffect, useState } from "react";
import { useI18n } from "@/components/LanguageProvider";
import MediaPicker from "@/components/admin/MediaPicker";
import { api } from "@/lib/client";
import type { Media } from "@/lib/types";
import type {
  DiscoveryAnalysisResult,
  DiscoveryEntityKind,
  DiscoveryProfilePatch,
} from "@/lib/discovery/types";

export interface DiscoveryKeyphraseInput {
  phrase: string;
  synonyms: string[];
  related_to?: number | null;
}

export interface DiscoveryPanelValue {
  profile: DiscoveryProfilePatch;
  keyphrases: DiscoveryKeyphraseInput[];
}

export function emptyDiscoveryValue(): DiscoveryPanelValue {
  return {
    profile: {
      robots_index: "inherit",
      robots_follow: true,
      robots_advanced: {},
      cornerstone: false,
      stale_after_days: 180,
      schema_json: {},
    },
    keyphrases: [],
  };
}

export function discoveryValueFrom(input?: {
  profile?: DiscoveryProfilePatch | null;
  keyphrases?: DiscoveryKeyphraseInput[];
} | null): DiscoveryPanelValue {
  const empty = emptyDiscoveryValue();
  return {
    profile: {
      ...empty.profile,
      ...(input?.profile || {}),
      robots_advanced: { ...(empty.profile.robots_advanced || {}), ...(input?.profile?.robots_advanced || {}) },
      schema_json: input?.profile?.schema_json || {},
    },
    keyphrases: Array.isArray(input?.keyphrases)
      ? input.keyphrases.map((item) => ({
        phrase: String(item.phrase || ""),
        synonyms: Array.isArray(item.synonyms) ? item.synonyms.map(String) : [],
        related_to: item.related_to ?? null,
      }))
      : [],
  };
}

type PanelSection = "analysis" | "search" | "social" | "advanced" | "schema";
type ImageTarget = "social_image" | "twitter_image" | null;

const SECTIONS: Array<{ id: PanelSection; label: string }> = [
  { id: "analysis", label: "Analysis" },
  { id: "search", label: "Search appearance" },
  { id: "social", label: "Social sharing" },
  { id: "advanced", label: "Advanced" },
  { id: "schema", label: "Structured data" },
];

function rankLabel(rank: DiscoveryAnalysisResult["rank"], tr: (text: string) => string): string {
  if (rank === "good") return tr("Good");
  if (rank === "ok") return tr("OK");
  if (rank === "needs-improvement") return tr("Poor");
  return tr("Not available");
}

export default function DiscoveryPanel({
  kind,
  id,
  value,
  onChange,
  title,
  content,
  description = "",
  slug = "",
  locale = "en",
  productSku = "",
}: {
  kind: Exclude<DiscoveryEntityKind, "term" | "user">;
  id?: number;
  value: DiscoveryPanelValue;
  onChange: (value: DiscoveryPanelValue) => void;
  title: string;
  content: string;
  description?: string;
  slug?: string;
  locale?: string;
  productSku?: string;
}) {
  const { t: tr } = useI18n();
  const [section, setSection] = useState<PanelSection>("analysis");
  const [analysis, setAnalysis] = useState<DiscoveryAnalysisResult | null>(null);
  const [previewDevice, setPreviewDevice] = useState<"mobile" | "desktop">("mobile");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [imageTarget, setImageTarget] = useState<ImageTarget>(null);
  const [schemaText, setSchemaText] = useState(JSON.stringify(value.profile.schema_json || {}, null, 2));
  const [schemaError, setSchemaError] = useState("");
  const [schemaPreview, setSchemaPreview] = useState<any>(null);
  const [linkSuggestions, setLinkSuggestions] = useState<any[] | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [rewriteMode, setRewriteMode] = useState<"rewrite" | "summarize" | null>(null);
  const [rewriteText, setRewriteText] = useState("");
  const [aiStatus, setAiStatus] = useState<{ enabled: boolean; consent: boolean; provider: boolean } | null>(null);
  const profile = value.profile;
  const primary = value.keyphrases.find((item) => item.phrase.trim())?.phrase || "";
  const path = kind === "product" ? `/collection/items/${slug}` : `/read/${slug}`;

  useEffect(() => {
    setSchemaText(JSON.stringify(value.profile.schema_json || {}, null, 2));
    setSchemaError("");
  }, [value.profile.schema_json]);

  useEffect(() => {
    let cancelled = false;
    api<{ enabled?: boolean; consent?: boolean; provider?: { configured?: boolean } }>("/api/discovery/ai/status")
      .then((status) => {
        if (cancelled) return;
        setAiStatus({ enabled: status?.enabled === true, consent: status?.consent === true, provider: status?.provider?.configured === true });
      })
      .catch(() => { if (!cancelled) setAiStatus({ enabled: false, consent: false, provider: false }); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setAnalysis(null);
    setSchemaPreview(null);
  }, [title, content, slug, primary]);

  function setProfile(patch: DiscoveryProfilePatch) {
    onChange({ ...value, profile: { ...profile, ...patch } });
  }

  function setAdvanced(patch: NonNullable<DiscoveryProfilePatch["robots_advanced"]>) {
    setProfile({ robots_advanced: { ...(profile.robots_advanced || {}), ...patch } });
  }

  function setKeyphrase(index: number, patch: Partial<DiscoveryKeyphraseInput>) {
    onChange({
      ...value,
      keyphrases: value.keyphrases.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
    });
  }

  async function analyze() {
    setBusy(true);
    setError("");
    try {
      if (content.length > 150000) throw new Error("Content is too large to analyze.");
      const result = await api<DiscoveryAnalysisResult>("/api/discovery/analyze", {
        method: "POST",
        body: JSON.stringify({
          title,
          seo_title: profile.seo_title || title,
          meta_description: profile.meta_description || description,
          content,
          slug,
          url: path,
          permalink: profile.canonical_url || path,
          locale,
          language: locale,
          keyphrase: primary,
          related_keyphrases: value.keyphrases.filter((item) => item.phrase.trim() && item.phrase !== primary).map((item) => item.phrase),
          synonyms: value.keyphrases.find((item) => item.phrase === primary)?.synonyms || [],
          social_title: profile.social_title || "",
          social_description: profile.social_description || "",
          social_image: profile.social_image || "",
          twitter_title: profile.twitter_title || "",
          twitter_description: profile.twitter_description || "",
          twitter_image: profile.twitter_image || "",
          alignment: locale === "fa" ? "right" : "left",
          cornerstone: !!profile.cornerstone,
          noindex: profile.robots_index === "noindex",
          entity_type: kind,
          product_sku: productSku,
          product_identifier: productSku,
        }),
      });
      setAnalysis(result);
    } catch (caught: any) {
      setError(caught?.message || "Unable to analyze content.");
    } finally {
      setBusy(false);
    }
  }

  async function suggestLinks() {
    if (!id) return;
    setLinkBusy(true);
    setError("");
    try {
      const result = await api<{ items: any[] }>("/api/discovery/links/suggestions", {
        method: "POST",
        body: JSON.stringify({ kind, id, limit: 5 }),
      });
      setLinkSuggestions(result.items || []);
    } catch (caught: any) {
      setError(caught?.message || tr("Unable to suggest internal links."));
    } finally {
      setLinkBusy(false);
    }
  }

  async function requestRewrite(mode: "rewrite" | "summarize") {
    if (!id) return;
    setRewriteMode(mode);
    setRewriteText("");
    setError("");
    try {
      const status = await api<{ enabled?: boolean; consent?: boolean; provider?: { configured?: boolean } }>("/api/discovery/ai/status");
      const current = { enabled: status?.enabled === true, consent: status?.consent === true, provider: status?.provider?.configured === true };
      setAiStatus(current);
      if (!current.enabled) throw new Error("An administrator must enable AI assistance before proposals can be generated.");
      if (!current.consent) throw new Error("AI consent is required. Grant consent in Search Intelligence.");
      if (!current.provider) throw new Error("An administrator must configure an approved provider first.");
      const result = await api<{ text: string }>("/api/discovery/ai/rewrite", {
        method: "POST",
        body: JSON.stringify({ kind, id, mode, consent: true }),
      });
      setRewriteText(result.text || "");
    } catch (caught: any) {
      setError(caught?.message || tr("Unable to generate advisory text."));
    } finally {
      setRewriteMode(null);
    }
  }

  function applySchemaText() {
    try {
      const parsed = JSON.parse(schemaText || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Schema must be a JSON object.");
      setSchemaError("");
      setProfile({ schema_json: parsed });
    } catch (caught: any) {
      setSchemaError(caught?.message || "Invalid JSON.");
    }
  }

  async function previewSchema() {
    if (!id) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<any>(`/api/discovery/entities/${kind}/${id}/schema/preview`);
      setSchemaPreview(result);
    } catch (caught: any) {
      setError(caught?.message || "Unable to preview structured data.");
    } finally {
      setBusy(false);
    }
  }

  function selectImage(media: Media) {
    if (imageTarget) setProfile({ [imageTarget]: media.url });
  }

  const activePreview = analysis?.preview[previewDevice];
  const previewTitle = activePreview?.title || profile.seo_title || title;
  const previewDescription = activePreview?.description || profile.meta_description || description;
  const previewUrl = profile.canonical_url || (slug ? path : "");

  return (
    <div className="rm-admin-card overflow-hidden">
      <div className="px-4 py-3 border-b border-rm-border flex items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-sm text-rm-dark">{tr("Search Intelligence")}</h3>
          <p className="text-[11px] text-rm-muted mt-0.5">{tr("Native search metadata and content analysis")}</p>
        </div>
        {analysis && <span className="text-xs font-semibold rounded-full px-2.5 py-1 bg-rm-gray text-rm-dark">{analysis.score}/100</span>}
      </div>
      <div className="ry-tab-strip overflow-x-auto" aria-label={tr("Search Intelligence sections")}>
        {SECTIONS.map((item) => (
          <button key={item.id} type="button" className="ry-tab whitespace-nowrap" aria-pressed={section === item.id} onClick={() => setSection(item.id)}>
            {tr(item.label)}
          </button>
        ))}
      </div>
      <div className="p-4 space-y-4">
        {error && <p role="alert" className="text-sm text-rm-red rounded border border-red-200 bg-red-50 p-2">{tr(error)}</p>}

        {section === "analysis" && <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-rm-muted">{tr("Search preview")}</span>
            <div className="flex gap-1" aria-label={tr("Preview device")}>
              {(["mobile", "desktop"] as const).map((device) => (
                <button key={device} type="button" className={`rm-btn rm-btn-ghost text-xs ${previewDevice === device ? "bg-rm-gray" : ""}`} aria-pressed={previewDevice === device} onClick={() => setPreviewDevice(device)}>{tr(device === "mobile" ? "Mobile" : "Desktop")}</button>
              ))}
            </div>
          </div>
          <div className={`rounded-lg border border-rm-border bg-white p-3 space-y-2 ${previewDevice === "mobile" ? "max-w-sm mx-auto" : ""}`}>
            <p className="text-xs text-rm-muted break-all" dir="ltr">{previewUrl || tr("auto")}</p>
            <p className="text-[17px] leading-snug text-blue-700 line-clamp-2" dir="auto">{previewTitle || tr("Untitled")}</p>
            <p className="text-[13px] leading-relaxed text-slate-600 line-clamp-3" dir="auto">{previewDescription || tr("Add a meta description to improve this preview.")}</p>
          </div>
          {analysis?.preview.social && <div className="grid sm:grid-cols-2 gap-2">
            {(["facebook", "twitter"] as const).map((network) => {
              const social = analysis.preview.social[network];
              return <div key={network} className="rounded-lg border border-rm-border bg-white p-3 space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-rm-muted">{network === "facebook" ? tr("Facebook preview") : tr("Twitter preview")}</p>
                {social.image ? <img src={social.image} alt="" className="w-full h-24 object-cover rounded"/> : null}
                <p className="text-xs text-rm-muted break-all" dir="ltr">{social.url || tr("auto")}</p>
                <p className="text-sm leading-snug text-blue-700 line-clamp-2" dir="auto">{social.title || tr("Untitled")}</p>
                <p className="text-xs leading-relaxed text-slate-600 line-clamp-3" dir="auto">{social.description || tr("Add a meta description to improve this preview.")}</p>
              </div>;
            })}
          </div>}
          <div className="flex items-center gap-3">
            <button type="button" className="rm-btn rm-btn-primary" disabled={busy} onClick={analyze}>{busy ? tr("Analyzing…") : tr("Analyze content")}</button>
            {analysis && <span className="text-sm text-rm-muted">{tr("Score")}: <strong className="text-rm-dark">{analysis.score}</strong> · {rankLabel(analysis.rank, tr)}</span>}
          </div>
          {!primary && <p className="text-xs rounded px-3 py-2 bg-amber-50 text-amber-800">{tr("Add a focus keyphrase in Search appearance to enable keyphrase analysis.")}</p>}
          {analysis && <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2 text-center">
              {[["SEO", analysis.seo_score], ["Readability", analysis.readability_score], ["Content", analysis.content_score], ["Inclusive", analysis.inclusive_score]].map(([label, score]) => (
                <div key={label} className="rounded border border-rm-border p-2">
                  <div className="text-lg font-semibold text-rm-dark">{score}</div>
                  <div className="text-[11px] text-rm-muted">{tr(String(label))}</div>
                </div>
              ))}
            </div>
            {analysis.keyphrases.length > 0 && <div className="rounded border border-rm-border p-3 space-y-2">
              <h4 className="text-xs font-semibold text-rm-dark">{tr("Keyphrase results")}</h4>
              {analysis.keyphrases.map((item, index) => <div key={`${item.phrase}-${index}`} className="flex items-center justify-between gap-3 text-xs">
                <span className="min-w-0 truncate" dir="auto">{item.phrase}</span>
                <span className="shrink-0 text-rm-muted">{item.score}/100 · {rankLabel(item.rank, tr)}</span>
              </div>)}
            </div>}
            {analysis.assessments.map((assessment) => (
              <div key={assessment.id} className="flex items-start gap-2 border-b border-rm-border pb-2 last:border-0">
                <span aria-hidden="true" className={`mt-1 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${assessment.severity === "good" ? "bg-emerald-500" : assessment.severity === "bad" ? "bg-red-500" : assessment.severity === "ok" ? "bg-amber-500" : "bg-slate-300"}`}/>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-rm-dark">{tr(assessment.label)}</p>
                  <p className="text-[11px] leading-relaxed text-rm-muted">{tr(assessment.message)}</p>
                </div>
              </div>
            ))}
          </div>}
          <div className="rounded border border-rm-border p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-rm-dark">{tr("Internal link suggestions")}</h4>
              <button type="button" className="rm-btn rm-btn-secondary" disabled={!id || linkBusy} onClick={() => void suggestLinks()}>
                {linkBusy ? tr("Suggesting…") : tr("Suggest links")}
              </button>
            </div>
            {!id && <p className="text-[11px] text-rm-muted">{tr("Save the content before requesting link suggestions.")}</p>}
            {linkSuggestions && (linkSuggestions.length === 0
              ? <p className="text-[11px] text-rm-muted">{tr("No related content was found for this article.")}</p>
              : <ul className="space-y-1">
                {linkSuggestions.map((item, index) => <li key={index} className="text-[11px] text-rm-muted">
                  <strong dir="auto">{String(item.anchor || item.target?.title || "—")}</strong> — {String(item.reason || "")}
                </li>)}
              </ul>)}
            <p className="text-[11px] text-rm-muted">{tr("Suggestions are advisory. Add links manually in the content editor.")}</p>
          </div>
          <div className="rounded border border-rm-border p-3 space-y-2">
            <h4 className="text-xs font-semibold text-rm-dark">{tr("AI writing assistance")}</h4>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="rm-btn rm-btn-secondary" disabled={!id || !!rewriteMode} onClick={() => void requestRewrite("rewrite")}>
                {rewriteMode === "rewrite" ? tr("Rewriting…") : tr("Suggest a rewrite")}
              </button>
              <button type="button" className="rm-btn rm-btn-secondary" disabled={!id || !!rewriteMode} onClick={() => void requestRewrite("summarize")}>
                {rewriteMode === "summarize" ? tr("Summarizing…") : tr("Suggest a summary")}
              </button>
            </div>
            {!id && <p className="text-[11px] text-rm-muted">{tr("Save the content before requesting AI writing assistance.")}</p>}
            {aiStatus && (!aiStatus.enabled || !aiStatus.consent || !aiStatus.provider) && <p role="status" className="text-[11px] rounded px-3 py-2 bg-amber-50 text-amber-800">
              {!aiStatus.enabled ? tr("An administrator must enable AI assistance before proposals can be generated.") : !aiStatus.consent ? tr("AI consent is required. Grant consent in Search Intelligence.") : tr("An administrator must configure an approved provider first.")}{" "}
              <a href="/studio/discovery" className="underline">{tr("Search Intelligence")}</a>
            </p>}
            {rewriteText && <textarea className="rm-input min-h-[160px]" readOnly dir="auto" value={rewriteText}/>}
            <p className="text-[11px] text-rm-muted">{tr("Advisory only. Review the text and apply changes manually; nothing is saved or published automatically. Requires saved content, consent, and an approved provider.")}</p>
          </div>
        </>}

        {section === "search" && <>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-rm-dark">{tr("Focus and related keyphrases")}</h4>
              <button type="button" className="rm-btn rm-btn-ghost text-xs" disabled={value.keyphrases.length >= 5} onClick={() => onChange({ ...value, keyphrases: [...value.keyphrases, { phrase: "", synonyms: [] }] })}>{tr("Add keyphrase")}</button>
            </div>
            {value.keyphrases.map((item, index) => (
              <div key={index} className="rounded border border-rm-border p-3 space-y-2">
                <div className="flex gap-2 items-center">
                  <span className="text-[11px] text-rm-muted shrink-0">{index === 0 ? tr("Focus") : tr("Related")}</span>
                  <input className="rm-input min-w-0" dir="auto" maxLength={191} value={item.phrase} placeholder={tr("Keyphrase")} onChange={(event) => setKeyphrase(index, { phrase: event.target.value })}/>
                  <button type="button" className="rm-btn rm-btn-ghost" aria-label={tr("Remove keyphrase")} onClick={() => onChange({ ...value, keyphrases: value.keyphrases.filter((_, itemIndex) => itemIndex !== index) })}>×</button>
                </div>
                <input className="rm-input" dir="auto" value={item.synonyms.join(", ")} placeholder={tr("Synonyms, separated by commas")} onChange={(event) => setKeyphrase(index, { synonyms: event.target.value.split(",").map((synonym) => synonym.trim()).filter(Boolean).slice(0, 20) })}/>
              </div>
            ))}
            {!value.keyphrases.length && <p className="text-xs text-rm-muted">{tr("Add up to five keyphrases. The first is the focus keyphrase.")}</p>}
          </div>
          <label className="block text-xs text-rm-muted">
            {tr("SEO title")}
            <input className="rm-input mt-1" dir="auto" maxLength={300} value={profile.seo_title || ""} placeholder={title || tr("Uses the content title")} onChange={(event) => setProfile({ seo_title: event.target.value })}/>
            <span className="text-[11px]">{(profile.seo_title || "").length}/300</span>
          </label>
          <label className="block text-xs text-rm-muted">
            {tr("Meta description")}
            <textarea className="rm-input mt-1 min-h-[90px]" dir="auto" maxLength={1000} value={profile.meta_description || ""} placeholder={description || tr("Uses the content description")} onChange={(event) => setProfile({ meta_description: event.target.value })}/>
            <span className="text-[11px]">{tr("Recommended length: {0}; maximum: {1}", { "0": 120, "1": 156 })} · {(profile.meta_description || "").length}/1000</span>
          </label>
          <label className="block text-xs text-rm-muted">
            {tr("Canonical URL")}
            <input className="rm-input mt-1" dir="ltr" maxLength={2048} value={profile.canonical_url || ""} placeholder={path || tr("auto")} onChange={(event) => setProfile({ canonical_url: event.target.value })}/>
          </label>
          <label className="block text-xs text-rm-muted">
            {tr("Breadcrumb title")}
            <input className="rm-input mt-1" dir="auto" maxLength={300} value={profile.breadcrumb_title || ""} placeholder={title} onChange={(event) => setProfile({ breadcrumb_title: event.target.value })}/>
          </label>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block text-xs text-rm-muted">
              {tr("Search visibility")}
              <select className="rm-input mt-1" value={profile.robots_index || "inherit"} onChange={(event) => setProfile({ robots_index: event.target.value as DiscoveryProfilePatch["robots_index"] })}>
                <option value="inherit">{tr("Inherit from content type")}</option>
                <option value="index">{tr("Index")}</option>
                <option value="noindex">{tr("Noindex")}</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted mt-5">
              <input type="checkbox" checked={profile.robots_follow !== false} onChange={(event) => setProfile({ robots_follow: event.target.checked })}/> {tr("Follow links")}
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm text-rm-dark">
            <input type="checkbox" checked={!!profile.cornerstone} onChange={(event) => setProfile({ cornerstone: event.target.checked })}/> {tr("Cornerstone content")}
          </label>
        </>}

        {section === "social" && <>
          <SocialImageField label={tr("Social share image")} value={profile.social_image || ""} onChoose={() => setImageTarget("social_image")} onClear={() => setProfile({ social_image: "" })} tr={tr}/>
          <label className="block text-xs text-rm-muted">
            {tr("Social title")}
            <input className="rm-input mt-1" dir="auto" maxLength={300} value={profile.social_title || ""} placeholder={profile.seo_title || title} onChange={(event) => setProfile({ social_title: event.target.value })}/>
          </label>
          <label className="block text-xs text-rm-muted">
            {tr("Social description")}
            <textarea className="rm-input mt-1 min-h-[70px]" dir="auto" maxLength={1000} value={profile.social_description || ""} placeholder={profile.meta_description || description} onChange={(event) => setProfile({ social_description: event.target.value })}/>
          </label>
          <div className="border-t border-rm-border pt-4 space-y-4">
            <SocialImageField label={tr("Twitter share image")} value={profile.twitter_image || ""} onChoose={() => setImageTarget("twitter_image")} onClear={() => setProfile({ twitter_image: "" })} tr={tr}/>
            <label className="block text-xs text-rm-muted">
              {tr("Twitter title")}
              <input className="rm-input mt-1" dir="auto" maxLength={300} value={profile.twitter_title || ""} placeholder={profile.social_title || profile.seo_title || title} onChange={(event) => setProfile({ twitter_title: event.target.value })}/>
            </label>
            <label className="block text-xs text-rm-muted">
              {tr("Twitter description")}
              <textarea className="rm-input mt-1 min-h-[70px]" dir="auto" maxLength={1000} value={profile.twitter_description || ""} placeholder={profile.social_description || profile.meta_description || description} onChange={(event) => setProfile({ twitter_description: event.target.value })}/>
            </label>
          </div>
        </>}

        {section === "advanced" && <>
          <div className="space-y-2">
            {([
              ["noimageindex", "Prevent image indexing"],
              ["noarchive", "Prevent cached copies"],
              ["nosnippet", "Prevent search snippets"],
            ] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-sm text-rm-dark">
                <input type="checkbox" checked={!!profile.robots_advanced?.[key]} onChange={(event) => setAdvanced({ [key]: event.target.checked })}/> {tr(label)}
              </label>
            ))}
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block text-xs text-rm-muted">
              {tr("Maximum snippet length")}
              <input className="rm-input mt-1" type="number" min="-1" max="10000" value={profile.robots_advanced?.max_snippet ?? ""} onChange={(event) => setAdvanced({ max_snippet: event.target.value === "" ? undefined : Number(event.target.value) })}/>
            </label>
            <label className="block text-xs text-rm-muted">
              {tr("Maximum video preview")}
              <input className="rm-input mt-1" type="number" min="-1" max="10000" value={profile.robots_advanced?.max_video_preview ?? ""} onChange={(event) => setAdvanced({ max_video_preview: event.target.value === "" ? undefined : Number(event.target.value) })}/>
            </label>
          </div>
          <label className="block text-xs text-rm-muted">
            {tr("Maximum image preview")}
            <select className="rm-input mt-1" value={profile.robots_advanced?.max_image_preview ?? ""} onChange={(event) => {
              const raw = event.target.value;
              setAdvanced({ max_image_preview: raw === "" ? undefined : raw === "none" || raw === "large" ? raw : Number(raw) });
            }}>
              <option value="">{tr("Site default")}</option>
              <option value="none">{tr("None")}</option>
              <option value="large">{tr("Large")}</option>
              <option value="0.5">{tr("Standard")}</option>
            </select>
          </label>
          <label className="block text-xs text-rm-muted">
            {tr("Stale after (days)")}
            <input className="rm-input mt-1" type="number" min="1" max="3650" value={profile.stale_after_days ?? 180} onChange={(event) => setProfile({ stale_after_days: Number(event.target.value) || 180 })}/>
          </label>
          <p className="text-xs text-rm-muted">{tr("Noindex pages remain accessible. They are omitted from search indexes and sitemaps, not blocked by robots.txt.")}</p>
        </>}

        {section === "schema" && <>
          <label className="block text-xs text-rm-muted">
            {tr("Schema type")}
            <input className="rm-input mt-1" dir="ltr" maxLength={100} value={profile.schema_type || ""} placeholder="Article" onChange={(event) => setProfile({ schema_type: event.target.value })}/>
          </label>
          <label className="block text-xs text-rm-muted">
            {tr("Schema properties (JSON)")}
            <textarea className="rm-input mt-1 min-h-[180px] font-mono text-xs" dir="ltr" value={schemaText} onChange={(event) => setSchemaText(event.target.value)} onBlur={applySchemaText}/>
          </label>
          {schemaError && <p role="alert" className="text-xs text-rm-red">{tr(schemaError)}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rm-btn rm-btn-secondary" onClick={applySchemaText}>{tr("Apply JSON")}</button>
            <button type="button" className="rm-btn rm-btn-secondary" disabled={!id || busy} onClick={previewSchema}>{tr("Preview saved graph")}</button>
          </div>
          {!id && <p className="text-xs text-rm-muted">{tr("Save the content before previewing its structured data graph.")}</p>}
          {schemaPreview && <pre className="max-h-80 overflow-auto rounded border border-rm-border bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100" dir="ltr">{JSON.stringify(schemaPreview.graph || schemaPreview, null, 2)}</pre>}
          <p className="text-xs text-rm-muted">{tr("Template bindings can be managed in Search Intelligence → Structured data.")}</p>
        </>}
      </div>
      <MediaPicker open={!!imageTarget} onClose={() => setImageTarget(null)} onSelect={selectImage}/>
    </div>
  );
}

function SocialImageField({ label, value, onChoose, onClear, tr }: {
  label: string;
  value: string;
  onChoose: () => void;
  onClear: () => void;
  tr: (text: string) => string;
}) {
  return <div>
    <div className="text-xs text-rm-muted mb-1">{label}</div>
    {value ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={value} alt="" className="w-full h-28 object-cover rounded border border-rm-border mb-2"/>
    ) : null}
    <div className="flex gap-2">
      <button type="button" className="rm-btn rm-btn-secondary" onClick={onChoose}>{value ? tr("Replace") : tr("Choose image")}</button>
      {value && <button type="button" className="rm-btn rm-btn-ghost" onClick={onClear}>{tr("Remove")}</button>}
    </div>
  </div>;
}
