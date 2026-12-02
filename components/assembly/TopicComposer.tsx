"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";
import type { AssemblyPrefix } from "@/lib/assembly/prefixes";
import AttachmentUploader, { type PendingAttachment } from "./AttachmentUploader";

export default function TopicComposer({ forumId, canPost, allowGuest = false, canAttach = false, attachmentMax = 5 }: { forumId: number; canPost: boolean; allowGuest?: boolean; canAttach?: boolean; attachmentMax?: number }) {
  const { t: tr } = useI18n();
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [topicType, setTopicType] = useState("normal");
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [prefixes, setPrefixes] = useState<AssemblyPrefix[]>([]);
  const [selectedPrefixId, setSelectedPrefixId] = useState("");
  const [prefixesLoading, setPrefixesLoading] = useState(true);
  const [prefixError, setPrefixError] = useState("");
  const [prefixReload, setPrefixReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setPrefixes([]);
    setSelectedPrefixId("");
    setPrefixError("");
    if (!canPost && !allowGuest) {
      setPrefixesLoading(false);
      return;
    }
    const controller = new AbortController();
    setPrefixesLoading(true);
    void api<{ prefixes: AssemblyPrefix[] }>(`/api/assembly/prefixes?forumId=${encodeURIComponent(String(forumId))}`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        const available = (Array.isArray(data.prefixes) ? data.prefixes : [])
          .filter((prefix) => prefix.active && (prefix.forumId === null || prefix.forumId === forumId));
        setPrefixes(available);
        setSelectedPrefixId((current) => available.some((prefix) => String(prefix.id) === current) ? current : "");
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setPrefixError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPrefixesLoading(false);
      });
    return () => controller.abort();
  }, [allowGuest, canPost, forumId, prefixReload]);

  if (!canPost && !allowGuest) return <div className="ry-assembly-card">{tr("Sign in to start a discussion.")}</div>;
  const guest = allowGuest && !canPost;
  const prefixRequired = prefixes.some((prefix) => prefix.required);
  const activePrefix = prefixes.find((prefix) => String(prefix.id) === selectedPrefixId);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const topic = await api<any>("/api/assembly/topics", {
        method: "POST", body: JSON.stringify({
          action: "create-topic", forumId, title, body, topicType,
          prefix: activePrefix?.label || "", prefixSlug: activePrefix?.slug || "", prefixId: activePrefix?.id,
          tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
          attachmentIds: attachments.map((file) => file.id),
          guestName: guest ? guestName : undefined, guestEmail: guest ? guestEmail : undefined,
        }),
      });
      router.push(`/assembly/t/${topic.slug}`);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return (
    <form className="ry-assembly-composer" onSubmit={submit} data-testid="topic-composer">
      <h2>{tr("Start a discussion")}</h2>
      <label>{tr("Title")}<input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={250} /></label>
      <label>{tr("Type")}
        <select value={topicType} onChange={(e) => setTopicType(e.target.value)}>
          <option value="normal">{tr("Discussion")}</option>
          <option value="question">{tr("Question")}</option>
        </select>
      </label>
      {prefixesLoading ? <p className="text-xs text-rm-muted">{tr("Loading prefixes…")}</p> : null}
      {prefixError ? <div>
        <p className="ry-assembly-error" role="alert">{tr(prefixError)}</p>
        <button type="button" className="rm-btn small" onClick={() => setPrefixReload((current) => current + 1)}>{tr("Retry")}</button>
      </div> : null}
      {!prefixesLoading && !prefixError && prefixes.length ? <label>{tr("Topic prefix")}
        <select data-testid="topic-prefix" value={selectedPrefixId} required={prefixRequired} onChange={(event) => setSelectedPrefixId(event.target.value)}>
          <option value="">{prefixRequired ? tr("Choose a prefix") : tr("No prefix")}</option>
          {prefixes.map((prefix) => <option key={prefix.id} value={String(prefix.id)}>{prefix.label}</option>)}
        </select>
      </label> : null}
      {!prefixesLoading && !prefixError && prefixRequired && !prefixes.length ? <p className="ry-assembly-error" role="alert">{tr("No topic prefixes are available.")}</p> : null}
      {guest ? <label>{tr("Your name")}<input value={guestName} onChange={(e) => setGuestName(e.target.value)} required maxLength={120} /></label> : null}
      {guest ? <label>{tr("Email (optional)")}<input type="email" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} /></label> : null}
      <label>{tr("Tags")}<input value={tags} onChange={(e) => setTags(e.target.value)} placeholder={tr("comma, separated")} /></label>
      <label>{tr("Message")}<textarea value={body} onChange={(e) => setBody(e.target.value)} rows={8} required /></label>
      {!guest && canAttach ? <AttachmentUploader forumId={forumId} maxFiles={attachmentMax} onChange={setAttachments} /> : null}
      {error && <p className="ry-assembly-error" role="alert">{error}</p>}
      <button className="rm-btn primary" disabled={busy || prefixesLoading || !!prefixError}>{busy ? tr("Posting…") : tr("Post discussion")}</button>
    </form>
  );
}
