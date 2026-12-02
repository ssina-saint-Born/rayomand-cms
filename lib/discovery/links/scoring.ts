export const DEFAULT_SUGGESTION_LIMIT = 5;
export const MAX_SUGGESTION_LIMIT = 20;
export const MAX_DISCOVERY_TEXT_CHARACTERS = 200000;

export interface DiscoveryProminentTerm {
  term: string;
  weight: number;
  count: number;
}

export interface DiscoveryTermInput {
  title?: string;
  content?: string;
  seo_title?: string;
  meta_description?: string;
  keyphrases?: string[];
  synonyms?: string[];
  limit?: number;
}

export type DiscoveryTermVector = ReadonlyMap<string, number>;

export interface DiscoveryTfIdfModel {
  document_count: number;
  document_frequency: ReadonlyMap<string, number>;
  idf: DiscoveryTermVector;
  vectors: DiscoveryTermVector[];
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "for", "from",
  "had", "has", "have", "he", "her", "his", "i", "if", "in", "into", "is", "it",
  "its", "me", "my", "not", "of", "on", "or", "our", "she", "so", "than", "that",
  "the", "their", "them", "there", "these", "they", "this", "to", "us", "was", "we",
  "were", "what", "when", "where", "which", "who", "will", "with", "you", "your",
  "و", "در", "به", "از", "که", "این", "آن", "را", "با", "است", "هست", "برای", "یا",
  "هم", "ما", "شما", "او", "آنها", "کرد", "شد", "می", "همه", "نیز", "ها", "های", "هایی",
]);

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘",
  ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
};

export function decodeDiscoveryEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith("#x")) {
      const point = parseInt(entity.slice(2), 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    }
    if (entity.startsWith("#")) {
      const point = parseInt(entity.slice(1), 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    }
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

export function discoveryPlainText(value: string): string {
  assertDiscoveryTextSize(value);
  return decodeDiscoveryEntities(value
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|section|article|h[1-6]|li|blockquote|tr)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function assertDiscoveryTextSize(value: string): void {
  if (value.length > MAX_DISCOVERY_TEXT_CHARACTERS) {
    throw new Error("Discovery content is too large.");
  }
}

export function normalizeDiscoveryText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/[\u064A\u0649]/g, "ی")
    .replace(/\u0643/g, "ک")
    .replace(/[\u0623\u0625\u0622\u0671]/g, "ا")
    .replace(/\u0629/g, "ه")
    .replace(/[\u200C\u200D]/g, "")
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function stemDiscoveryTerm(value: string): string {
  const normalized = normalizeDiscoveryText(value).replace(/[^\p{L}\p{N}]+/gu, "");
  if (!normalized) return "";
  if (/^[\u0600-\u06ff]+$/.test(normalized)) {
    for (const suffix of ["هایی", "های", "ها"]) {
      if (normalized.length > suffix.length + 2 && normalized.endsWith(suffix)) {
        return normalized.slice(0, -suffix.length);
      }
    }
    return normalized;
  }
  if (normalized.length > 4 && normalized.endsWith("ies")) return `${normalized.slice(0, -3)}y`;
  for (const suffix of ["ing", "ed", "es", "s"]) {
    const minimum = suffix === "s" ? 4 : 5;
    if (normalized.length >= minimum && normalized.endsWith(suffix) && !normalized.endsWith("ss")) {
      return normalized.slice(0, -suffix.length);
    }
  }
  return normalized;
}

export function normalizeDiscoveryTerm(value: string): string {
  return stemDiscoveryTerm(value);
}

export function extractProminentTerms(input: DiscoveryTermInput): DiscoveryProminentTerm[] {
  const pieces = [input.title, input.content, input.seo_title, input.meta_description];
  const size = pieces.reduce((total, piece) => total + (piece?.length ?? 0), 0)
    + (input.keyphrases ?? []).reduce((total, phrase) => total + phrase.length, 0)
    + (input.synonyms ?? []).reduce((total, phrase) => total + phrase.length, 0);
  if (size > MAX_DISCOVERY_TEXT_CHARACTERS) throw new Error("Discovery content is too large.");
  const counts = new Map<string, number>();
  const add = (value: string | undefined, multiplier: number) => {
    if (!value) return;
    const text = discoveryPlainText(value);
    for (const token of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
      const term = normalizeDiscoveryTerm(token);
      if (term.length < 2 || STOPWORDS.has(term)) continue;
      counts.set(term, (counts.get(term) ?? 0) + multiplier);
    }
  };
  add(input.title, 3);
  add(input.content, 1);
  add(input.seo_title, 2);
  add(input.meta_description, 1);
  for (const phrase of input.keyphrases ?? []) add(phrase, 6);
  for (const phrase of input.synonyms ?? []) add(phrase, 3);
  const total = Array.from(counts.values()).reduce((sum, count) => sum + count, 0);
  if (!total) return [];
  const requested = Math.trunc(Number(input.limit) || 100);
  const limit = Math.max(1, Math.min(200, requested));
  return Array.from(counts, ([term, count]) => ({ term, count, weight: count / total }))
    .sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term))
    .slice(0, limit);
}

export function buildTfIdfModel(documents: ReadonlyArray<readonly DiscoveryProminentTerm[]>): DiscoveryTfIdfModel {
  const frequency = new Map<string, number>();
  for (const document of documents) {
    for (const term of new Set(document.map((item) => item.term))) {
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
    }
  }
  const documentCount = documents.length;
  const idf = new Map<string, number>();
  for (const [term, count] of frequency) {
    idf.set(term, Math.log((documentCount + 1) / (count + 1)) + 1);
  }
  return {
    document_count: documentCount,
    document_frequency: frequency,
    idf,
    vectors: documents.map((document) => vectorizeTerms(document, { document_count: documentCount, document_frequency: frequency, idf, vectors: [] })),
  };
}

export function vectorizeTerms(terms: readonly DiscoveryProminentTerm[], model: DiscoveryTfIdfModel): DiscoveryTermVector {
  const vector = new Map<string, number>();
  for (const item of terms) {
    const weight = (model.idf.get(item.term) ?? 0) * item.weight;
    if (weight > 0) vector.set(item.term, (vector.get(item.term) ?? 0) + weight);
  }
  return vector;
}

export function dotProduct(a: DiscoveryTermVector, b: DiscoveryTermVector): number {
  const smaller = a.size <= b.size ? a : b;
  const larger = smaller === a ? b : a;
  let sum = 0;
  for (const [term, weight] of smaller) sum += weight * (larger.get(term) ?? 0);
  return sum;
}

export function vectorMagnitude(vector: DiscoveryTermVector): number {
  let sum = 0;
  for (const weight of vector.values()) sum += weight * weight;
  return Math.sqrt(sum);
}

export function cosineSimilarity(a: DiscoveryTermVector, b: DiscoveryTermVector): number {
  const denominator = vectorMagnitude(a) * vectorMagnitude(b);
  if (!denominator) return 0;
  return Math.max(0, Math.min(1, dotProduct(a, b) / denominator));
}

export function cornerstoneFirst<T extends { cornerstone: boolean; score: number }>(items: readonly T[]): T[] {
  return items.map((item, index) => ({ item, index }))
    .sort((a, b) => Number(b.item.cornerstone) - Number(a.item.cornerstone)
      || b.item.score - a.item.score
      || a.index - b.index)
    .map(({ item }) => item);
}

export function rankDiscoveryCandidates<T extends { cornerstone: boolean; score: number }>(
  candidates: readonly T[],
  limit = DEFAULT_SUGGESTION_LIMIT,
): T[] {
  const bounded = Math.max(1, Math.min(MAX_SUGGESTION_LIMIT, Math.trunc(Number(limit) || DEFAULT_SUGGESTION_LIMIT)));
  return cornerstoneFirst(candidates).slice(0, bounded);
}

export function isOrphanCandidate(incomingLinks: number | null | undefined): boolean {
  return (incomingLinks ?? 0) <= 2;
}

export function isOrphan(incomingLinks: number | null | undefined): boolean {
  return incomingLinks == null || incomingLinks === 0;
}

export function isStaleCornerstone(
  profile: { cornerstone: boolean; updated_at?: string | null; stale_after_days?: number | null },
  currentTime = Date.now(),
): boolean {
  if (!profile.cornerstone || !profile.updated_at) return false;
  const updated = Date.parse(profile.updated_at);
  const requestedDays = Number(profile.stale_after_days);
  const days = Number.isFinite(requestedDays) && requestedDays > 0 ? requestedDays : 180;
  if (!Number.isFinite(updated)) return false;
  return updated <= currentTime - days * 86400000;
}
