import type { DiscoveryRedirect } from "../types";

export function parseDiscoveryCsv(input: string): DiscoveryRedirect[] {
  if (input.length > 1024 * 1024) throw new Error("CSV file is too large.");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (char !== "\r") field += char;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field.");
  row.push(field);
  rows.push(row);
  const nonEmpty = rows.filter((cells) => cells.some((cell) => cell.trim()));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map((cell) => cell.trim().toLowerCase());
  if (header.length !== 4 || header[0] !== "origin" || header[1] !== "target" || header[2] !== "type" || header[3] !== "format") {
    throw new Error("CSV must contain exactly: origin,target,type,format");
  }
  if (nonEmpty.length > 5001) throw new Error("CSV may contain at most 5,000 redirects.");
  return nonEmpty.slice(1).map((cells, index) => {
    if (cells.length !== 4) throw new Error(`CSV row ${index + 2} must contain exactly four columns.`);
    return {
      origin: cells[0].trim(), target: cells[1].trim(), status_code: Number(cells[2]) as DiscoveryRedirect["status_code"],
      format: cells[3].trim().toLowerCase() === "regex" ? "regex" : "exact",
      query_policy: "preserve", append_query: "", lang: "", priority: 0, enabled: true, hits: 0,
    };
  });
}

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function serializeDiscoveryCsv(redirects: DiscoveryRedirect[]): string {
  const lines = ["origin,target,type,format"];
  for (const redirect of redirects) {
    lines.push([redirect.origin, redirect.target, String(redirect.status_code), redirect.format].map(csvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
