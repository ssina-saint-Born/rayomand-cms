"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { socialSafeUrl } from "@/lib/social-feed/types";

export interface SocialFeedPayload {
  feed: any;
  items: any[];
  total: number;
}

function shortCaption(text: string, length: number): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!length || clean.length <= length) return clean;
  return `${clean.slice(0, Math.max(0, length - 1)).trimEnd()}…`;
}

function itemStyle(item: any): React.CSSProperties {
  const extra = item.extra && typeof item.extra === "object" ? item.extra : {};
  const tone = /^[0-9a-f]{6}$/i.test(String(extra.tone || "")) ? extra.tone : "7c9c8d";
  return {
    backgroundImage: item.thumbnail_url || item.media_url ? `url("${socialSafeUrl(item.thumbnail_url || item.media_url)}")` : `linear-gradient(135deg, #${tone}, #334d43)`,
    backgroundSize: "cover",
    backgroundPosition: "center",
  };
}

export default function SocialFeedView({ slug, initial, nonce }: { slug: string; initial?: SocialFeedPayload; nonce?: string }) {
  const [payload, setPayload] = useState<SocialFeedPayload | null>(initial || null);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [consented, setConsented] = useState(false);
  const [active, setActive] = useState<any | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const feed = payload?.feed;

  useEffect(() => {
    if (initial) return;
    let alive = true;
    fetch(`/api/socialfeeds/public?slug=${encodeURIComponent(slug)}`)
      .then((r) => r.json())
      .then((data) => { if (alive) { setPayload(data); if (data.error) setError(data.error); } })
      .catch(() => { if (alive) setError("Unable to load this gallery."); });
    return () => { alive = false; };
  }, [slug, initial]);

  useEffect(() => {
    if (!feed?.requireConsent) return;
    try { setConsented(document.cookie.split("; ").some((line) => line.startsWith("rm_gallery_consent=accept"))); } catch { setConsented(false); }
  }, [feed?.requireConsent]);

  const items = useMemo(() => payload?.items || [], [payload]);
  const canShow = !feed?.requireConsent || consented;
  const acceptedCss = feed?.customCss && typeof feed.customCss === "string" && !feed.customCss.includes("<") ? feed.customCss : "";

  function acceptConsent() {
    setConsented(true);
    try { document.cookie = `rm_gallery_consent=accept; path=/; max-age=${Math.max(1, Number(feed.consentCookieDays || 30)) * 86400}; SameSite=Lax`; } catch { /* storage disabled */ }
  }

  async function loadMore() {
    const next = offset + Number(feed.limit || 12);
    const response = await fetch(`/api/socialfeeds/public?slug=${encodeURIComponent(slug)}&offset=${next}&limit=${Number(feed.limit || 12)}`).then((r) => r.json());
    const incoming = Array.isArray(response.items) ? response.items : [];
    setOffset(next);
    setPayload((current) => current ? { ...current, items: [...current.items, ...incoming] } : current);
  }

  if (error) return <div className="rm-socialfeed-empty">{error}</div>;
  if (!payload || !feed) return <div className="rm-socialfeed-empty">Loading gallery…</div>;

  return (
    <div ref={root} className={`rm-socialfeed rm-socialfeed-${feed.layout} rm-socialfeed-theme-${feed.theme}`} style={{ background: feed.background, ["--rm-social-gap" as any]: `${Number(feed.spacing || 12)}px`, ["--rm-social-columns" as any]: Number(feed.columns || 3) }}>
      {acceptedCss && <style nonce={nonce}>{`${root.current ? ".rm-socialfeed" : ""}{${acceptedCss}}`}</style>}
      {feed.showHeader ? (
        <header className="rm-socialfeed-head">
          <div><h2>{feed.title}</h2>{feed.description && <p>{feed.description}</p>}</div>
          {feed.showFollowButton && <a className="rm-btn small" href={socialSafeUrl(items[0]?.permalink) || "#"} target="_blank" rel="nofollow noopener noreferrer">Follow</a>}
        </header>
      ) : null}

      {!canShow ? (
        <div className="rm-socialfeed-consent"><p>{feed.consentLabel}</p><button className="rm-btn primary small" onClick={acceptConsent}>Accept</button></div>
      ) : (
        <>
          <div className="rm-socialfeed-grid">
            {items.map((item) => {
              const media = socialSafeUrl(item.media_url || item.thumbnail_url);
              const link = socialSafeUrl(item.permalink);
              const video = socialSafeUrl(item.video_url);
              return (
                <article key={item.id} className="rm-socialfeed-item" role={feed.showLightbox ? "button" : undefined} tabIndex={feed.showLightbox ? 0 : undefined} onClick={() => feed.showLightbox && setActive(item)} onKeyDown={(e) => { if (feed.showLightbox && (e.key === "Enter" || e.key === " ")) setActive(item); }}>
                  <div className="rm-socialfeed-media" style={itemStyle(item)} aria-label={item.alt_text || item.caption}>
                    {item.kind === "video" && video && <span className="rm-socialfeed-play" aria-hidden="true">▶</span>}
                    {item.kind === "carousel" && <span className="rm-socialfeed-carousel" aria-hidden="true">❖</span>}
                  </div>
                  {feed.showCaption && <p className="rm-socialfeed-caption">{shortCaption(item.caption, Number(feed.captionLength || 140))}</p>}
                  <div className="rm-socialfeed-meta">
                    {feed.showLikes && <span>♥ {Number(item.likes || 0)}</span>}
                    {feed.showComments && <span>◌ {Number(item.comments || 0)}</span>}
                    {link && <a href={link} target="_blank" rel="nofollow noopener noreferrer" onClick={(e) => e.stopPropagation()}>View</a>}
                    {item.product_url && socialSafeUrl(item.product_url) && <a href={socialSafeUrl(item.product_url)} target="_blank" rel="nofollow noopener noreferrer" onClick={(e) => e.stopPropagation()}>{item.product_price || "Shop"}</a>}
                  </div>
                </article>
              );
            })}
          </div>
          {feed.showLoadMore && offset + items.length < Number(payload.total || 0) && <button className="rm-btn small" onClick={() => void loadMore()}>Load more</button>}
        </>
      )}

      {active && (
        <div className="rm-socialfeed-lightbox" role="dialog" aria-modal="true" aria-label="Media viewer" onClick={() => setActive(null)}>
          <button className="rm-socialfeed-close" aria-label="Close" onClick={() => setActive(null)}>×</button>
          <div className="rm-socialfeed-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div className="rm-socialfeed-lightbox-media" style={itemStyle(active)} />
            <div><p>{shortCaption(active.caption, Number(feed.hoverCaptionLength || 180))}</p><p className="text-xs">♥ {Number(active.likes || 0)} · ◌ {Number(active.comments || 0)}</p>
              {socialSafeUrl(active.permalink) && <a href={socialSafeUrl(active.permalink)} target="_blank" rel="nofollow noopener noreferrer">Open original</a>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
