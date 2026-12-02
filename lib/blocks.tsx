import React from "react";
import sanitize from "sanitize-html";
import type { Block } from "./types";
import { resolveMediaUrl } from "./media-references";
import type { LayoutDefinition, LayoutRegion } from "./modeling/layouts";
import {
  estimateReadingMinutes, formatIsoDuration, formatReadingTime, isIsoDuration,
  locationMapUrl, normalizeLocation, safeBlockUrl, safeHttpsUrl, safeMediaUrlValue,
  safeWebUrl, structuredBlockPlainText, videoEmbedUrl, type ResolvedBlockLinks,
} from "./structured-blocks";

const HTML_OPTIONS: sanitize.IOptions = {
  allowedTags: [
    "p", "br", "hr", "h2", "h3", "h4", "h5", "h6", "strong", "em", "b", "i", "u", "s",
    "del", "ins", "a", "img", "ul", "ol", "li", "blockquote", "pre", "code", "figure",
    "figcaption", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "div", "span",
  ],
  allowedAttributes: {
    "*": ["dir", "lang", "title"],
    a: ["href"],
    img: ["src", "alt", "width", "height", "loading"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan", "scope"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesByTag: { img: ["http", "https"] },
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  nonTextTags: ["script", "style", "textarea", "option", "iframe", "object", "embed", "form"],
  parseStyleAttributes: false,
  nestingLimit: 100,
};

/** Custom HTML is untrusted: parse it with a maintained allowlist, never regexes. */
export function sanitizeHtml(html: string): string {
  return sanitize(html || "", HTML_OPTIONS);
}

function safeMediaUrl(reference: unknown): string | null {
  if (!reference || typeof reference !== "object" || Array.isArray(reference)) return null;
  return safeBlockUrl(resolveMediaUrl(reference as Parameters<typeof resolveMediaUrl>[0]), true);
}

interface LayoutTarget {
  layout: LayoutDefinition;
  region: LayoutRegion | null;
  reference: string;
}

function wholeLayoutReference(layoutId: number): string {
  return `layout:${layoutId}`;
}

function hasLayoutAncestor(visited: Set<string>, layoutId: number): boolean {
  const whole = wholeLayoutReference(layoutId);
  if (visited.has(whole)) return true;
  const regionPrefix = `${whole}:region:`;
  for (const reference of visited) {
    if (reference.startsWith(regionPrefix)) return true;
  }
  return false;
}

function resolveLayoutTarget(block: Block, layouts: LayoutDefinition[]): LayoutTarget | null {
  if (block.type !== "layout" && block.type !== "section") return null;
  const id = Number(block.attrs?.layout_id);
  const layout = (Number.isInteger(id) && id > 0 ? layouts.find((item) => item.id === id) : null)
    || layouts.find((item) => item.machine_name === block.attrs?.machine_name);
  if (!layout) return null;
  if (block.type === "layout") return { layout, region: null, reference: wholeLayoutReference(layout.id) };
  const region = layout.regions.find((item) => item.id === block.attrs?.section_id)
    || layout.regions.find((item) => item.machine_name === block.attrs?.section_machine_name);
  return region ? { layout, region, reference: `layout:${layout.id}:region:${region.id}` } : null;
}

export function blocksToPlainText(blocks: Block[], layouts: LayoutDefinition[] = []): string {
  const parts: string[] = [];
  function walk(list: Block[], visited: Set<string>): void {
    for (const b of Array.isArray(list) ? list : []) {
      if (!b || typeof b !== "object") continue;
      const a = b.attrs || {};
      const target = resolveLayoutTarget(b, layouts);
      if (target) {
        const repeated = target.region
          ? visited.has(target.reference) || visited.has(wholeLayoutReference(target.layout.id))
          : hasLayoutAncestor(visited, target.layout.id);
        if (repeated) continue;
        const nextVisited = new Set(visited).add(target.reference);
        const regions = target.region ? [target.region] : target.layout.regions;
        for (const region of regions) walk(region.blocks, nextVisited);
        continue;
      }
      switch (b.type) {
        case "paragraph":
        case "heading":
        case "quote":
        case "code":
        case "verse":
        case "pullquote":
          parts.push(String(a.text || ""));
          break;
        case "list":
          parts.push(Array.isArray(a.items) ? a.items.join(" ") : "");
          break;
        case "html":
          parts.push(String(a.html || "").replace(/<[^>]+>/g, " "));
          break;
        case "buttons":
          parts.push(Array.isArray(a.buttons) ? a.buttons.map((x: any) => x?.text || "").join(" ") : "");
          break;
        case "cover":
          parts.push(String(a.text || ""));
          break;
        default:
          parts.push(structuredBlockPlainText(b));
          break;
      }
    }
  }
  walk(blocks, new Set());
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function alignClass(align?: string): string {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  return "";
}

function RenderBlock({ block, layouts, visited, resolvedLinks, readingMinutes }: {
  block: Block;
  layouts: LayoutDefinition[];
  visited: Set<string>;
  resolvedLinks?: ResolvedBlockLinks;
  readingMinutes: number;
}) {
  const a = block.attrs || {};
  switch (block.type) {
    case "paragraph":
      return (
        <p className={`rm-paragraph ${alignClass(a.align)}`}>
          {String(a.text || "")}
        </p>
      );
    case "heading": {
      // Every render context already has a page <h1>, so block headings are
      // clamped to h2+ to keep a single, SEO-correct heading hierarchy.
      const level = Math.min(6, Math.max(2, Number(a.level) || 2));
      const Tag = (`h${level}` as unknown) as keyof JSX.IntrinsicElements;
      return (
        <Tag className={`rm-heading ${alignClass(a.align)}`}>
          {String(a.text || "")}
        </Tag>
      );
    }
    case "image": {
      const src = safeMediaUrl(a);
      return (
        <figure className="rm-image">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src || undefined} alt={String(a.alt || "")} loading="lazy" decoding="async" />
          {a.caption ? <figcaption>{String(a.caption)}</figcaption> : null}
        </figure>
      );
    }
    case "gallery":
      return (
        <div className="rm-gallery">
          {(Array.isArray(a.images) ? a.images : []).map((img: any, i: number) => {
            const src = safeMediaUrl(img);
            // eslint-disable-next-line @next/next/no-img-element
            return src ? <img key={i} src={src} alt={String(img?.alt || "")} loading="lazy" decoding="async" /> : null;
          })}
        </div>
      );
    case "list": {
      const items = Array.isArray(a.items) ? a.items : [];
      return a.ordered ? (
        <ol className="rm-list">{items.map((it, i) => <li key={i}>{it}</li>)}</ol>
      ) : (
        <ul className="rm-list">{items.map((it, i) => <li key={i}>{it}</li>)}</ul>
      );
    }
    case "quote":
      return (
        <blockquote className="rm-quote">
          <p>{String(a.text || "")}</p>
          {a.citation ? <cite>{String(a.citation)}</cite> : null}
        </blockquote>
      );
    case "pullquote":
      return (
        <blockquote className="rm-pullquote">
          <p>{String(a.text || "")}</p>
        </blockquote>
      );
    case "code":
      return (
        <pre className="rm-code"><code>{String(a.text || "")}</code></pre>
      );
    case "verse":
      return <pre className="rm-verse">{String(a.text || "")}</pre>;
    case "separator":
      return <hr className="rm-separator" />;
    case "spacer":
      return <div style={{ height: Number(a.height) || 40 }} />;
    case "html":
      return (
        <div
          className="rm-html"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(String(a.html || "")) }}
        />
      );
    case "buttons":
      return (
        <div className="rm-buttons">
          {(Array.isArray(a.buttons) ? a.buttons : []).map((b: any, i: number) => (
            <a key={i} className="rm-button" href={safeBlockUrl(b?.url) || "#"}>
              {String(b?.text || "Button")}
            </a>
          ))}
        </div>
      );
    case "cover": {
      const backgroundImage = safeMediaUrl(a);
      return (
        <div
          className="rm-cover"
          style={backgroundImage ? { backgroundImage: `url(${JSON.stringify(backgroundImage)})` } : undefined}
        >
          <div className="rm-cover-inner">
            <p>{String(a.text || "")}</p>
          </div>
        </div>
      );
    }
    case "embed": {
      const href = safeBlockUrl(a.url, true);
      if (!href) return null;
      return (
        <div className="rm-embed">
          <a href={href} target="_blank" rel="noopener noreferrer">
            {String(a.url || "")}
          </a>
        </div>
      );
    }
    case "faq": {
      const items = (Array.isArray(a.items) ? a.items : []).filter((item: any) => item && typeof item === "object"
        && typeof item.question === "string" && item.question.trim()
        && typeof item.answer === "string" && item.answer.trim());
      if (!items.length) return null;
      const title = typeof a.title === "string" && a.title.trim() ? a.title : "Frequently asked questions";
      return (
        <section className="rm-faq" aria-label={title}>
          {a.title ? <h2 className="rm-heading">{title}</h2> : null}
          {items.map((item: any, index: number) => (
            <details key={index}>
              <summary>{item.question}</summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </section>
      );
    }
    case "howto": {
      const steps = (Array.isArray(a.steps) ? a.steps : []).filter((step: any) => step && typeof step === "object"
        && ((typeof step.title === "string" && step.title.trim()) || (typeof step.text === "string" && step.text.trim())));
      if (!steps.length) return null;
      return (
        <section className="rm-howto">
          {a.title ? <h2 className="rm-heading">{String(a.title)}</h2> : null}
          {a.description ? <p>{String(a.description)}</p> : null}
          {isIsoDuration(a.duration) ? <p className="rm-howto-duration">Duration: {formatIsoDuration(a.duration)}</p> : null}
          <ol className="rm-howto-steps">
            {steps.map((step: any, index: number) => {
              const image = safeMediaUrlValue(step.image);
              return (
                <li key={index}>
                  {step.title ? <h3>{String(step.title)}</h3> : null}
                  {step.text ? <p>{String(step.text)}</p> : null}
                  {image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={image} alt={typeof step.title === "string" ? step.title : ""} loading="lazy" decoding="async" />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      );
    }
    case "related": {
      const items = Array.isArray(a.items) ? a.items : [];
      const links = items.map((item: any, index: number) => {
        if (!item || typeof item !== "object") return null;
        const kind = item.kind || (item.entity_id != null ? "entity" : "link");
        if (kind === "entity") {
          const resolved = resolvedLinks?.[block.id]?.[index];
          const url = resolved ? safeWebUrl(resolved.url) : null;
          return resolved && url ? { title: resolved.title, url } : null;
        }
        const url = safeWebUrl(item.url);
        const title = typeof item.title === "string" ? item.title.trim() : "";
        return title && url ? { title, url } : null;
      }).filter((link): link is { title: string; url: string } => !!link);
      if (!links.length) return null;
      const title = typeof a.title === "string" && a.title.trim() ? a.title : "Related content";
      return (
        <section className="rm-related">
          {a.title ? <h2 className="rm-heading">{title}</h2> : null}
          <ul>{links.map((link, index) => <li key={index}><a href={link.url}>{link.title}</a></li>)}</ul>
        </section>
      );
    }
    case "siblings": {
      const links = (resolvedLinks?.[block.id] || []).filter((link): link is { title: string; url: string } => !!link && !!safeWebUrl(link.url));
      if (!links.length) return null;
      const title = typeof a.title === "string" && a.title.trim() ? a.title : "Siblings & subpages";
      return (
        <nav className="rm-related" aria-label={title}>
          <h2 className="rm-heading">{title}</h2>
          <ul>{links.map((link, index) => <li key={index}><a href={safeWebUrl(link.url) || "#"}>{link.title}</a></li>)}</ul>
        </nav>
      );
    }
    case "reading_time":
      return readingMinutes > 0 ? <p className="rm-reading-time">{formatReadingTime(readingMinutes)}</p> : null;
    case "video": {
      const href = safeHttpsUrl(a.url);
      if (!href) return null;
      const embed = videoEmbedUrl(href);
      const title = typeof a.title === "string" && a.title.trim() ? a.title : "Video";
      if (!embed) {
        return (
          <div className="rm-embed">
            <a href={href} target="_blank" rel="noopener noreferrer">{title}</a>
            {a.caption ? <p>{String(a.caption)}</p> : null}
          </div>
        );
      }
      return (
        <figure className="rm-video">
          <div className="rm-video-frame">
            <iframe
              src={embed.src}
              title={title}
              loading="lazy"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-presentation"
            />
          </div>
          {a.caption ? <figcaption>{String(a.caption)}</figcaption> : null}
        </figure>
      );
    }
    case "location": {
      const location = normalizeLocation(a);
      if (!location) return null;
      const localityLine = [location.locality, location.region, location.postal_code].filter(Boolean).join(", ");
      return (
        <section className="rm-location">
          <h2 className="rm-heading">{location.name}</h2>
          <address>
            <span>{location.address}</span><br />
            {localityLine ? <><span>{localityLine}</span><br /></> : null}
            {location.country ? <span>{location.country}</span> : null}
          </address>
          {location.latitude != null && location.longitude != null ? <p className="rm-location-coordinates">{location.latitude}, {location.longitude}</p> : null}
          <a href={locationMapUrl(location)} target="_blank" rel="noopener noreferrer">Open map</a>
        </section>
      );
    }
    case "layout": {
      const target = resolveLayoutTarget(block, layouts);
      if (!target || hasLayoutAncestor(visited, target.layout.id)) return null;
      const nextVisited = new Set(visited).add(target.reference);
      return (
        <div className="rm-layout" data-layout={target.layout.machine_name}>
          {target.layout.regions.map((region) => (
            <section key={region.id} className="rm-layout-region" data-region={region.machine_name} aria-label={region.label}>
              <RenderBlocks blocks={region.blocks} layouts={layouts} visited={nextVisited} resolvedLinks={resolvedLinks} readingMinutes={readingMinutes}/>
            </section>
          ))}
        </div>
      );
    }
    case "section": {
      const target = resolveLayoutTarget(block, layouts);
      if (!target?.region || visited.has(target.reference) || visited.has(wholeLayoutReference(target.layout.id))) return null;
      const region = target.region;
      return (
        <section className="rm-layout-region" data-layout={target.layout.machine_name} data-region={region.machine_name} aria-label={region.label}>
          <RenderBlocks blocks={region.blocks} layouts={layouts} visited={new Set(visited).add(target.reference)} resolvedLinks={resolvedLinks} readingMinutes={readingMinutes}/>
        </section>
      );
    }
    default:
      return null;
  }
}

export function RenderBlocks({ blocks, layouts = [], visited = new Set<string>(), resolvedLinks, title, readingMinutes }: {
  blocks: Block[];
  layouts?: LayoutDefinition[];
  visited?: Set<string>;
  resolvedLinks?: ResolvedBlockLinks;
  title?: string;
  readingMinutes?: number;
}) {
  const minutes = readingMinutes ?? estimateReadingMinutes(`${title ? `${title} ` : ""}${blocksToPlainText(blocks, layouts)}`);
  return (
    <div className="rm-blocks">
      {(blocks || []).map((b) => (
        <RenderBlock key={b.id} block={b} layouts={layouts} visited={visited} resolvedLinks={resolvedLinks} readingMinutes={minutes}/>
      ))}
    </div>
  );
}