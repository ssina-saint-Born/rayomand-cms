import type { Block } from "@/lib/types";
import { isStructuredBlockType, structuredBlockPlainText } from "@/lib/structured-blocks";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function blocksToHtml(blocks: Block[]): string {
  const chunks: string[] = [];
  for (const block of blocks || []) {
    const attrs = block.attrs || {};
    if (isStructuredBlockType(block.type)) {
      const text = structuredBlockPlainText(block);
      if (text) chunks.push(`<p>${escapeHtml(text)}</p>`);
      if (block.type === "video" && attrs.url) chunks.push(`<p><a href="${escapeHtml(String(attrs.url))}">${escapeHtml(String(attrs.title || attrs.url))}</a></p>`);
      if (block.type === "related" && Array.isArray(attrs.items)) {
        for (const item of attrs.items) {
          if (item?.kind === "link" && item.url) chunks.push(`<p><a href="${escapeHtml(String(item.url))}">${escapeHtml(String(item.title || item.url))}</a></p>`);
        }
      }
      continue;
    }
    switch (block.type) {
      case "heading": {
        const level = Math.max(2, Math.min(6, Number(attrs.level) || 2));
        chunks.push(`<h${level}>${escapeHtml(String(attrs.text || ""))}</h${level}>`);
        break;
      }
      case "paragraph":
      case "quote":
      case "pullquote":
      case "code":
      case "verse":
      case "cover":
        chunks.push(`<p>${escapeHtml(String(attrs.text || ""))}</p>`);
        break;
      case "list":
        chunks.push(`<ul>${(attrs.items || []).map((item: any) => `<li>${escapeHtml(String(item))}</li>`).join("")}</ul>`);
        break;
      case "image":
        if (attrs.src || attrs.url) chunks.push(`<img src="${escapeHtml(String(attrs.src || attrs.url))}" alt="${escapeHtml(String(attrs.alt || ""))}">`);
        break;
      case "gallery":
        for (const image of attrs.images || []) chunks.push(`<img src="${escapeHtml(String(image.src || image.url || ""))}" alt="${escapeHtml(String(image.alt || ""))}">`);
        break;
      case "buttons":
        for (const button of attrs.buttons || []) chunks.push(`<p><a href="${escapeHtml(String(button.url || button.href || ""))}">${escapeHtml(String(button.text || ""))}</a></p>`);
        break;
      case "embed":
        chunks.push(`<p><a href="${escapeHtml(String(attrs.url || ""))}">${escapeHtml(String(attrs.caption || attrs.title || attrs.url || ""))}</a></p>`);
        break;
      case "html":
        chunks.push(String(attrs.html || ""));
        break;
      case "layout":
      case "section":
        chunks.push(blocksToHtml(Array.isArray(attrs.blocks) ? attrs.blocks : []));
        break;
      default:
        break;
    }
  }
  return chunks.join("\n\n");
}

function parseBlocks(value: unknown): Block[] {
  if (Array.isArray(value)) return value as Block[];
  if (typeof value === "string") {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  return [];
}

export function discoveryContentFromBlocks(value: unknown): string {
  return blocksToHtml(parseBlocks(value));
}
