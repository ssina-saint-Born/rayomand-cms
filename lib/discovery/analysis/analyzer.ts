import type {
  DiscoveryAnalyzeInput,
  DiscoveryAnalysisResult,
  DiscoveryAssessment,
  DiscoveryAssessmentSeverity,
} from "../types";

const VERSION = "1.2.0";
const FULL_READABILITY_LOCALES = new Set(["en", "de", "es", "fr", "it", "nl", "pt", "ru", "tr", "fa"]);
const INCLUSIVE_TERMS: Record<string, Record<string, string[]>> = {
  en: {
    he_or_she: [" he/she", " his/her", " s/he", " he or she", " his or her", " man or woman", " chairman", " manpower", " salesmen", " fireman", " policeman", " mailman", " freshmen", " craftsmen"],
    disability: [" crippled", " handicapped", " disabled person", " the blind", " the deaf", " mentally ill", " crazy", " lame", " dumb", " retarded"],
    age: [" elderly", " senior citizen", " old people", " young people", " kids"],
    ethnicity: [" black community", " white community", " arab people", " asian people", " latino people", " native americans"],
  },
  fa: {
    he_or_she: [" او (مذکر)", " او (مونث)", " وی (مذکر)", " وی (مونث)", " مردمش", " زنمش", " کارمندمرد", " کارمندزن", " رئیسمرد", " رئیسزن", " نیروی انسانی مرد"],
    disability: [" معلول", " نابینا", " ناشنوا", " دیوانه", " لنگ", " کودن", " عقبمانده", " فلج"],
    age: [" سالمند", " پیرمرد", " پیرزن", " افراد مسن", " جوانان", " بچهها"],
    ethnicity: [" جامعه سیاهپوستان", " جامعه سفیدپوستان", " اقوام عرب", " اقوام آسیایی", " اقوام لاتین"],
  },
};
const INCLUSIVE_ALTERNATIVES: Record<string, string> = {
  he_or_she: "they", disability: "person with a disability", age: "older adults / young people", ethnicity: "the named community",
};

function inclusiveSuggestion(text: string, locale: string): { label: string; count: number; alternative: string; details?: Record<string, any> }[] {
  const groups = INCLUSIVE_TERMS[locale.startsWith("fa") ? "fa" : "en"] || {};
  const haystack = ` ${normalizeText(text)} `;
  const found: Array<{ label: string; count: number; alternative: string; details?: Record<string, any> }> = [];
  for (const [group, terms] of Object.entries(groups)) {
    let count = 0;
    for (const term of terms) {
      const needle = normalizeText(term);
      let offset = 0;
      while ((offset = haystack.indexOf(needle, offset)) !== -1) {
        count++;
        offset += Math.max(1, needle.length);
      }
    }
    if (count) found.push({ label: group.replace(/_/g, " "), count, alternative: INCLUSIVE_ALTERNATIVES[group] || "a neutral term" });
  }
  return found;
}

function normalizeText(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeEntities(value: string): string {
  const entities: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘",
    ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    return entities[entity.toLowerCase()] ?? whole;
  });
}

function countWords(value: string): number {
  return value.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function occurrenceCount(value: string, phrase: string): number {
  const haystack = normalizeText(value);
  const needle = normalizeText(phrase);
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while ((offset = haystack.indexOf(needle, offset)) !== -1) {
    count++;
    offset += Math.max(1, needle.length);
  }
  return count;
}

function includesPhrase(value: string, phrase: string): boolean {
  return !!phrase && normalizeText(value).includes(normalizeText(phrase));
}

function languageCode(input: Pick<DiscoveryAnalyzeInput, "language" | "locale">): string {
  return String(input.language || input.locale || "en").toLowerCase().split(/[-_]/)[0];
}

function phraseVariants(phrase: string, synonyms: string[] = []): string[] {
  const output: string[] = [];
  const seen = new Set<string>();
  for (const item of [phrase, ...synonyms]) {
    const value = String(item || "").trim();
    const normalized = normalizeText(value);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      output.push(value);
    }
  }
  return output;
}

function includesAnyPhrase(value: string, phrase: string, synonyms: string[] = []): boolean {
  return phraseVariants(phrase, synonyms).some((variant) => includesPhrase(value, variant));
}

function occurrencesOfAny(value: string, phrase: string, synonyms: string[] = []): number {
  return phraseVariants(phrase, synonyms).reduce((total, variant) => total + occurrenceCount(value, variant), 0);
}

function sentenceFirstWord(sentence: string): string {
  return normalizeText(sentence).match(/[\p{L}\p{N}]+/u)?.[0] || "";
}

function sentenceBeginningStats(sentences: string[]): { repeated: number; ratio: number; consecutive: number; lowestRun: number } {
  const counts = new Map<string, number>();
  let consecutive = 0;
  let current = "";
  let run = 0;
  let lowestRun = 0;
  for (const sentence of sentences) {
    const word = sentenceFirstWord(sentence);
    if (!word) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
    if (word === current) run++;
    else { current = word; run = 1; }
    if (run >= 3) {
      consecutive++;
      lowestRun = lowestRun ? Math.min(lowestRun, run) : run;
    }
  }
  const repeated = Array.from(counts.values()).filter((count) => count > 1).length;
  return { repeated, ratio: sentences.length ? repeated / sentences.length : 0, consecutive, lowestRun };
}

function complexWordStats(text: string, locale: string, variants: string[]): { count: number; percentage: number } {
  const protectedWords = new Set(variants.flatMap((variant) => normalizeText(variant).split(/[\s،,]+/)).filter(Boolean));
  const tokens = normalizeText(text).match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu) || [];
  let count = 0;
  for (const token of tokens) {
    if (protectedWords.has(token)) continue;
    const syllables = locale === "fa"
      ? Array.from(token).filter((char) => /[aeiouAEIOUآاؤایَُِِِə]/u.test(char)).length
      : (token.match(/[aeiouy]+/gi) || []).length;
    const longWord = locale === "fa" ? Array.from(token).length >= 9 : token.length >= 8;
    if (longWord && syllables >= (locale === "fa" ? 2 : 3)) count++;
  }
  return { count, percentage: tokens.length ? Number(((count / tokens.length) * 100).toFixed(2)) : 0 };
}

function centerAlignedSections(html: string): number {
  return Array.from(html.matchAll(/<(p|h[1-6]|div)\b([^>]*)>([\s\S]*?)<\/\1>/gi), (match) => {
    if (!/text-align\s*:\s*center/i.test(match[2] || "")) return 0;
    return countWords(stripHtml(match[3])) > 50 ? 1 : 0;
  }).reduce<number>((sum, value) => sum + value, 0);
}

function stripHtml(value: string): string {
  return decodeEntities(value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|section|article|h[1-6]|li|blockquote|tr)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitSentences(value: string): string[] {
  return value.split(/(?<=[.!?؟؛])\s+|\n+/).map((part) => part.trim()).filter((part) => countWords(part) > 0);
}

function headingTexts(content: string): string[] {
  return Array.from(content.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi), (match) => stripHtml(match[2])).filter(Boolean);
}

function imageData(content: string): Array<{ src: string; alt: string }> {
  return Array.from(content.matchAll(/<img\b([^>]*)>/gi), (match) => {
    const alt = match[1].match(/\balt\s*=\s*(["'])(.*?)\1/i)?.[2] ?? "";
    const src = match[1].match(/\bsrc\s*=\s*(["'])(.*?)\1/i)?.[2] ?? "";
    return { src, alt: decodeEntities(alt) };
  });
}

function linkData(content: string, internalHost = ""): { internal: number; external: number; competing: number } {
  let internal = 0;
  let external = 0;
  let competing = 0;
  for (const match of content.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = decodeEntities(match[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2] ?? "").trim();
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) continue;
    if (/^https?:\/\//i.test(href)) {
      if (internalHost && (() => { try { return new URL(href).hostname === internalHost; } catch { return false; } })()) internal++;
      else external++;
      if (/(wikipedia|facebook|instagram|youtube|x\.com|twitter\.com|linkedin)/i.test(href)) competing++;
    } else if (href.startsWith("/") || !/^[a-z]+:/i.test(href)) internal++;
    else external++;
  }
  return { internal, external, competing };
}

function paragraphs(value: string): string[] {
  return value.split(/\n{2,}/).map((part) => part.trim()).filter((part) => countWords(part) > 0);
}

function sectionLengths(value: string): number[] {
  return value.split(/\n{2,}/).map((part) => countWords(part)).filter((length) => length > 0);
}

function visualWidth(value: string): number {
  let width = 0;
  for (const char of value) {
    if (/[ilI1.,'’|:;]/.test(char)) width += 3;
    else if (/[MWmw@%]/.test(char)) width += 10;
    else if (/[\u0600-\u06FF]/.test(char)) width += 7;
    else if (/\s/.test(char)) width += 4;
    else width += 7.5;
  }
  return width;
}

function truncateByWidth(value: string, maxWidth: number): string {
  if (visualWidth(value) <= maxWidth) return value;
  const characters = Array.from(value);
  while (characters.length && visualWidth(characters.join("")) > maxWidth - 18) characters.pop();
  return `${characters.join("").replace(/[\s,;:.!?\-–—]+$/u, "")} ...`;
}

function truncateDescription(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const slice = clean.slice(0, max + 1);
  const boundary = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("\n"));
  return `${slice.slice(0, boundary > max * 0.65 ? boundary : max).trim()}...`;
}

function assessment(
  id: string,
  group: DiscoveryAssessment["group"],
  label: string,
  severity: DiscoveryAssessmentSeverity,
  score: number,
  message: string,
  details?: Record<string, any>,
): DiscoveryAssessment {
  return { id, group, label, severity, score, max_score: 9, message, details };
}

function rankFor(score: number, available = true): DiscoveryAnalysisResult["rank"] {
  if (!available || score <= 0) return "unavailable";
  if (score <= 40) return "needs-improvement";
  if (score <= 70) return "ok";
  return "good";
}

function scorePercent(assessments: DiscoveryAssessment[], group?: DiscoveryAssessment["group"]): number {
  const valid = assessments.filter((item) => item.severity !== "unavailable" && (!group || item.group === group));
  if (!valid.length) return 0;
  return Math.round((100 * valid.reduce((sum, item) => sum + item.score, 0)) / (9 * valid.length));
}

function readabilityScore(assessments: DiscoveryAssessment[], fullLocale: boolean): number {
  const valid = assessments.filter((item) => item.severity !== "unavailable");
  if (valid.length < 2) return 0;
  const penalty = valid.reduce((sum, item) => {
    if (item.severity === "good") return sum;
    if (item.severity === "ok") return sum + 2;
    return sum + (fullLocale ? 3 : 4);
  }, 0);
  const threshold = fullLocale ? 4 : 2;
  if (penalty <= threshold) return 90;
  if (penalty <= threshold + 2) return 60;
  return 30;
}

function readabilityAssessment(id: string, label: string, severity: DiscoveryAssessmentSeverity, message: string, details?: Record<string, any>): DiscoveryAssessment {
  return assessment(id, "readability", label, severity, severity === "good" ? 9 : severity === "ok" ? 6 : severity === "bad" ? 3 : 0, message, details);
}

function runSingle(input: DiscoveryAnalyzeInput, focusPhrase: string, internalLinks?: number): DiscoveryAnalysisResult {
  const html = input.content || "";
  const text = stripHtml(html);
  const title = input.seo_title?.trim() || input.title?.trim() || "";
  const description = input.meta_description?.trim() || "";
  const slug = input.slug || input.permalink || input.url || "";
  const words = countWords(text);
  const characters = text.length;
  const sentenceList = splitSentences(text);
  const paragraphList = paragraphs(text);
  const headings = headingTexts(html);
  const images = imageData(html);
  const links = linkData(html);
  const intro = paragraphList[0] ?? sentenceList.slice(0, 3).join(" ");
  const phraseWords = countWords(focusPhrase);
  const variants = phraseVariants(focusPhrase, input.synonyms);
  const phraseOccurrences = occurrencesOfAny(text, focusPhrase, input.synonyms);
  const density = words ? (phraseOccurrences / words) * 100 : 0;
  const targetWords = input.cornerstone ? 900 : 300;
  const titleWidth = visualWidth(title);
  const descriptionLength = description.length;
  const hasFocus = phraseWords > 0;
  const locale = languageCode(input);
  const supported = (input.supported_locales || [...FULL_READABILITY_LOCALES]).includes(locale);
  const assessments: DiscoveryAssessment[] = [];
  const unavailable = (id: string, label: string, message: string) => assessments.push(assessment(id, "seo", label, "unavailable", 0, message));

  if (!hasFocus) {
    unavailable("keyphrase-distribution", "Keyphrase distribution", "Add a focus keyphrase and content to enable keyphrase distribution analysis.");
    unavailable("keyphrase-introduction", "Keyphrase in introduction", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("keyphrase-length", "Keyphrase length", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("keyphrase-density", "Keyphrase density", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("meta-description-keyphrase", "Keyphrase in meta description", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("subheading-keyphrase", "Keyphrase in subheading", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("image-keyphrase", "Keyphrase in image alt text", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("seo-title-keyphrase", "Keyphrase in SEO title", "Add a focus keyphrase to enable keyphrase checks.");
    unavailable("slug-keyphrase", "Keyphrase in slug", "Add a focus keyphrase to enable keyphrase checks.");
  } else {
    const scoredSentences = sentenceList.map((sentence) => variants.some((variant) => includesPhrase(sentence, variant)));
    const hitCount = scoredSentences.filter(Boolean).length;
    const gap = sentenceList.length >= 15
      ? (() => {
        const positions = scoredSentences.map((hit, index) => hit ? index : -1).filter((index) => index >= 0);
        let largest = 0;
        const boundaries = [-1, ...positions, sentenceList.length];
        for (let index = 1; index < boundaries.length; index++) largest = Math.max(largest, boundaries[index] - boundaries[index - 1] - 1);
        return (largest / sentenceList.length) * 100;
      })()
      : hitCount > 0 ? 10 : 100;
    const distributionSeverity = gap <= 30 ? "good" : gap <= 50 ? "ok" : "bad";
    assessments.push(assessment("keyphrase-distribution", "seo", "Keyphrase distribution", distributionSeverity, distributionSeverity === "good" ? 9 : distributionSeverity === "ok" ? 6 : 1,
      distributionSeverity === "good" ? "The keyphrase and its synonyms are distributed evenly." : distributionSeverity === "ok" ? "Some parts of the text do not contain the keyphrase or its synonyms. Distribute them more evenly." : "Large parts of the text do not contain the keyphrase or its synonyms. Distribute them more evenly.",
      { distraction_percentage: Number(gap.toFixed(1)), sentences_with_keyphrase: hitCount }));
    assessments.push(assessment("keyphrase-introduction", "seo", "Keyphrase in introduction", includesAnyPhrase(intro, focusPhrase, input.synonyms) ? "good" : "ok", includesAnyPhrase(intro, focusPhrase, input.synonyms) ? 9 : 3,
      includesAnyPhrase(intro, focusPhrase, input.synonyms) ? "The focus keyphrase or a synonym appears in the introduction." : "Add the focus keyphrase or a synonym to the introduction."));
    const lengthGood = phraseWords >= 1 && phraseWords <= 4;
    assessments.push(assessment("keyphrase-length", "seo", "Keyphrase length", lengthGood ? "good" : phraseWords <= 8 ? "ok" : "bad", lengthGood ? 9 : phraseWords <= 8 ? 6 : 3,
      lengthGood ? "The focus keyphrase has a useful length." : "Prefer a focus keyphrase of one to four words.", { words: phraseWords }));
    const densityGood = density >= 0.5 && density <= 3;
    assessments.push(assessment("keyphrase-density", "seo", "Keyphrase density", densityGood ? "good" : density > 0 ? "ok" : "bad", densityGood ? 9 : density > 0 ? 6 : 1,
      densityGood ? "The focus keyphrase is used at a natural density." : "Use the focus keyphrase naturally without repeating it excessively.", { density: Number(density.toFixed(2)), occurrences: phraseOccurrences }));
    assessments.push(assessment("meta-description-keyphrase", "seo", "Keyphrase in meta description", includesAnyPhrase(description, focusPhrase, input.synonyms) ? "good" : "ok", includesAnyPhrase(description, focusPhrase, input.synonyms) ? 9 : 3,
      includesAnyPhrase(description, focusPhrase, input.synonyms) ? "The meta description contains the focus keyphrase or a synonym." : "Include the focus keyphrase or a synonym in the meta description."));
    const subheadings = headings.slice(1).join(" ");
    assessments.push(assessment("subheading-keyphrase", "seo", "Keyphrase in subheading", includesAnyPhrase(subheadings, focusPhrase, input.synonyms) ? "good" : "ok", includesAnyPhrase(subheadings, focusPhrase, input.synonyms) ? 9 : 3,
      includesAnyPhrase(subheadings, focusPhrase, input.synonyms) ? "A subheading contains the focus keyphrase or a synonym." : "Add the focus keyphrase or a synonym to a relevant subheading."));
    const imagePhrase = images.some((image) => includesAnyPhrase(image.alt, focusPhrase, input.synonyms));
    assessments.push(assessment("image-keyphrase", "seo", "Keyphrase in image alt text", imagePhrase ? "good" : images.length ? "ok" : "bad", imagePhrase ? 9 : images.length ? 6 : 3,
      imagePhrase ? "An image alt attribute contains the focus keyphrase or a synonym." : "Add descriptive alt text containing the focus keyphrase or a synonym to an image."));
    assessments.push(assessment("seo-title-keyphrase", "seo", "Keyphrase in SEO title", includesAnyPhrase(title, focusPhrase, input.synonyms) ? "good" : "ok", includesAnyPhrase(title, focusPhrase, input.synonyms) ? 9 : 3,
      includesAnyPhrase(title, focusPhrase, input.synonyms) ? "The SEO title contains the focus keyphrase or a synonym." : "Include the focus keyphrase or a synonym near the start of the SEO title."));
    assessments.push(assessment("slug-keyphrase", "seo", "Keyphrase in slug", includesAnyPhrase(slug, focusPhrase, input.synonyms) ? "good" : "ok", includesAnyPhrase(slug, focusPhrase, input.synonyms) ? 9 : 3,
      includesAnyPhrase(slug, focusPhrase, input.synonyms) ? "The URL contains the focus keyphrase or a synonym." : "Use a concise URL that reflects the focus keyphrase or a synonym."));
  }

  const metaLengthGood = descriptionLength > 0 && descriptionLength <= 120;
  const metaLengthAcceptable = descriptionLength > 0 && descriptionLength <= 156;
  assessments.push(assessment("meta-description-length", "seo", "Meta description length", metaLengthGood ? "good" : metaLengthAcceptable ? "ok" : "bad", !description ? 1 : metaLengthGood ? 9 : metaLengthAcceptable ? 6 : 3,
    metaLengthGood ? "The meta description has a useful length." : metaLengthAcceptable ? "The meta description is close to the recommended length." : "Write a meta description of about 120 characters.", { characters: descriptionLength }));

  const competing = input.competitor_links ?? links.competing;
  assessments.push(assessment("competing-links", "seo", "Competing links", competing === 0 ? "good" : competing === 1 ? "ok" : "bad", competing === 0 ? 9 : competing === 1 ? 6 : 3,
    competing === 0 ? "There are no competing outbound links." : "Review outbound links that compete with this page's purpose.", { links: competing }));
  assessments.push(assessment("image-count", "seo", "Image count", images.length || input.image_count ? "good" : "ok", images.length || input.image_count ? 9 : 6,
    images.length || input.image_count ? "The content includes visual media." : "Add a relevant image to make the content easier to understand.", { images: images.length || input.image_count || 0 }));
  const textGood = words >= targetWords;
  const textAcceptable = words >= targetWords * 0.7;
  assessments.push(assessment("text-length", "seo", "Text length", textGood ? "good" : textAcceptable ? "ok" : "bad", textGood ? 9 : textAcceptable ? 6 : 3,
    textGood ? "The content meets the recommended length." : `Aim for at least ${targetWords} words of useful content.`, { words, target: targetWords }));
  const external = input.external_links ?? links.external;
  assessments.push(assessment("outbound-links", "seo", "Outbound links", external > 0 ? "good" : "ok", external > 0 ? 9 : 3,
    external > 0 ? "The content includes an authoritative outbound reference." : "Link to a relevant authoritative source where appropriate.", { links: external }));
  const internal = internalLinks ?? input.internal_links ?? links.internal;
  assessments.push(assessment("internal-links", "seo", "Internal links", internal > 0 ? "good" : "ok", internal > 0 ? 9 : 3,
    internal > 0 ? "The content links to related pages." : "Add a contextual link to a related page.", { links: internal }));
  const widthGood = titleWidth > 0 && titleWidth <= 600;
  const widthAcceptable = titleWidth > 0 && titleWidth <= 700;
  assessments.push(assessment("title-width", "seo", "SEO title width", widthGood ? "good" : widthAcceptable ? "ok" : "bad", widthGood ? 9 : widthAcceptable ? 6 : title ? 3 : 1,
    widthGood ? "The SEO title fits comfortably in search results." : "Shorten the SEO title to avoid truncation.", { pixels: Math.round(titleWidth) }));
  const h1Count = headings.filter((heading, index) => {
    const tags = Array.from(html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi));
    return tags[index]?.[1] !== undefined && stripHtml(tags[index][1]) === heading;
  }).length || Array.from(html.matchAll(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi)).length;
  assessments.push(assessment("single-h1", "seo", "Single H1 heading", h1Count === 1 ? "good" : h1Count === 0 ? "ok" : "bad", h1Count === 1 ? 9 : h1Count === 0 ? 6 : 3,
    h1Count === 1 ? "The content has one clear H1 heading." : "Use one H1 heading and organize the remaining headings by level.", { h1: h1Count }));

  const titlePresence = title.trim().length > 0;
  assessments.push(assessment("text-title", "seo", "Title presence", titlePresence ? "good" : "bad", titlePresence ? 9 : 3,
    titlePresence ? "The content has a title." : "Add a title so readers and search engines can identify the content."));

  if (input.entity_type === "product") {
    const sku = String(input.product_sku || "").trim();
    const identifier = String(input.product_identifier || "").trim();
    assessments.push(assessment("product-sku", "seo", "Product SKU", sku ? "good" : "ok", sku ? 9 : 6,
      sku ? "The product has a SKU." : "Add a SKU to help identify this product."));
    assessments.push(assessment("product-identifier", "seo", "Product identifier", identifier ? "good" : "ok", identifier ? 9 : 6,
      identifier ? "The product has a unique identifier." : "Add a unique product identifier where applicable."));
  }

  const normalizedFocus = normalizeText(focusPhrase);
  const usedCount = normalizedFocus ? Number(input.used_keyphrase_counts?.[focusPhrase] ?? input.used_keyphrase_counts?.[normalizedFocus] ?? 0) : 0;
  const usedSeverity = usedCount === 0 ? "good" : usedCount === 1 ? "ok" : "bad";
  assessments.push(assessment("previously-used-keyphrase", "seo", "Previously used keyphrase", usedSeverity, usedCount === 0 ? 9 : usedCount === 1 ? 6 : 1,
    !hasFocus ? "Add a focus keyphrase to check whether it was used before."
      : usedCount === 0 ? "This keyphrase has not been used on other content."
      : usedCount === 1 ? "This keyphrase was used once before. Do not use your keyphrase more than once."
      : `This keyphrase was used ${usedCount} times before. Do not use your keyphrase more than once.`,
    { previous_uses: usedCount, items: input.used_keyphrase_details || [] }));

  if (locale === "en" || locale === "fa") {
    const functionWords = new Set(locale === "fa"
      ? ["از", "با", "به", "بر", "برای", "در", "را", "و", "یا", "که", "این", "آن", "است", "بود", "شد", "های", "ها", "یک", "دیگر", "هم", "نیز", "اما", "چون", "زیرا"]
      : ["a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "is", "it", "of", "on", "or", "that", "the", "to", "was", "were", "with"]);
    const keyphraseTokens = normalizeText(focusPhrase).split(" ").filter(Boolean);
    const onlyFunctionWords = keyphraseTokens.length > 0 && keyphraseTokens.every((token) => functionWords.has(token));
    assessments.push(assessment("function-words-keyphrase", "seo", "Function words in keyphrase", onlyFunctionWords ? "bad" : "good", onlyFunctionWords ? 1 : 9,
      onlyFunctionWords ? `Your keyphrase “${focusPhrase}” contains function words only. Use a more specific keyphrase.` : "The keyphrase contains content words, not only function words."));
    const tokens = normalizeText(text).split(" ").filter(Boolean);
    const functionRatio = tokens.length ? (tokens.filter((token) => functionWords.has(token)).length / tokens.length) * 100 : 0;
    const good = functionRatio >= 15 && functionRatio <= 40;
    assessments.push(assessment("function-words", "seo", "Function words", good ? "good" : "ok", good ? 9 : 6,
      good ? "The writing uses a natural proportion of function words." : "Review sentence structure to keep the writing natural.", { percentage: Number(functionRatio.toFixed(1)) }));
  } else {
    unavailable("function-words", "Function words", "This assessment is not available for the selected language.");
  }

  const longSentences = sentenceList.filter((sentence) => countWords(sentence) > 20);
  const paragraphLong = paragraphList.filter((paragraph) => countWords(paragraph) > (supported ? 150 : 120));
  assessments.push(readabilityAssessment("readability-paragraphs", "Paragraph length", paragraphLong.length === 0 ? "good" : paragraphLong.length <= paragraphList.length / 2 ? "ok" : "bad",
    paragraphLong.length === 0 ? "Paragraphs are easy to scan." : "Split long paragraphs into smaller focused paragraphs.", { long: paragraphLong.length }));
  const longRatio = sentenceList.length ? longSentences.length / sentenceList.length : 0;
  assessments.push(readabilityAssessment("readability-sentences", "Sentence length", longRatio <= 0.25 ? "good" : longRatio <= 0.3 ? "ok" : "bad",
    longRatio <= 0.25 ? "Most sentences are easy to read." : "Shorten some of the longer sentences.", { percentage: Number((longRatio * 100).toFixed(1)) }));

  if (locale === "en" || locale === "fa") {
    const passivePattern = locale === "fa"
      ? /(?:شده|شدند|شدم|شدهاند|گرفته|گرفتند|نوشته|نوشتند|دیده|دیدند|انجام\s+شده|توسط)\b/u
      : /\b(am|is|are|was|were|be|been|being)\s+[\w'-]+(?:ed|en)\b/i;
    const passive = sentenceList.filter((sentence) => passivePattern.test(sentence));
    const passiveRatio = sentenceList.length ? passive.length / sentenceList.length : 0;
    assessments.push(readabilityAssessment("readability-passive", "Passive voice", passiveRatio <= 0.1 ? "good" : passiveRatio <= 0.15 ? "ok" : "bad",
      passiveRatio <= 0.1 ? "The writing mostly uses active voice." : "Use active voice where it makes the meaning clearer.", { percentage: Number((passiveRatio * 100).toFixed(1)) }));
  } else {
    assessments.push(readabilityAssessment("readability-passive", "Passive voice", "unavailable", "Passive-voice analysis is not available for the selected language."));
  }

  const transitions = new Set(["however", "therefore", "moreover", "furthermore", "because", "although", "meanwhile", "consequently", "for example", "in addition", "finally", "first", "second", "then", "also", "but", "yet", "thus", "hence", "otherwise", "بنابراین", "اما", "همچنین", "بعلاوه", "مثلاً", "مثلا", "ابتدا", "سپس", "درنتیجه", "بااینحال", "البته", "زیرا", "چون"]);
  const transitionSentences = sentenceList.filter((sentence) => {
    const start = normalizeText(sentence).split(" ").slice(0, 3).join(" ");
    return [...transitions].some((word) => start === normalizeText(word) || start.startsWith(`${normalizeText(word)} `));
  });
  const transitionRatio = sentenceList.length ? transitionSentences.length / sentenceList.length : 0;
  assessments.push(readabilityAssessment("readability-transitions", "Transition words", transitionRatio >= 0.2 ? "good" : transitionRatio >= 0.1 ? "ok" : "bad",
    transitionRatio >= 0.2 ? "The text uses transitions to connect ideas." : "Add transition words to improve the flow between ideas.", { percentage: Number((transitionRatio * 100).toFixed(1)) }));

  const longSections = sectionLengths(text).filter((length) => length > 300);
  assessments.push(readabilityAssessment("readability-subheadings", "Subheading distribution", longSections.length === 0 ? "good" : longSections.length <= 2 ? "ok" : "bad",
    longSections.length === 0 ? "Subheadings break the content into manageable sections." : "Add subheadings before long sections of text.", { longSections: longSections.length }));

  const beginningStats = sentenceBeginningStats(sentenceList);
  assessments.push(readabilityAssessment("consecutive-sentences", "Consecutive sentences", beginningStats.consecutive === 0 ? "good" : "bad",
    beginningStats.consecutive === 0 ? "There are no repetitive sentence beginnings." : `The text contains ${beginningStats.consecutive} instance(s) where three or more consecutive sentences start with the same word.`,
    { groups: beginningStats.consecutive, lowest_run: beginningStats.lowestRun }));
  assessments.push(readabilityAssessment("sentence-beginnings", "Sentence beginnings", beginningStats.ratio <= 0.2 ? "good" : beginningStats.ratio <= 0.3 ? "ok" : "bad",
    beginningStats.ratio <= 0.2 ? "Sentence beginnings vary enough to keep the text engaging." : "Vary the words that begin your sentences.",
    { repeated: beginningStats.repeated, percentage: Number((beginningStats.ratio * 100).toFixed(1)) }));

  const complexity = complexWordStats(text, locale, variants);
  assessments.push(readabilityAssessment("word-complexity", "Word complexity", complexity.percentage < 10 ? "good" : "ok",
    complexity.percentage < 10 ? "You are not using too many complex words, which makes your text easy to read."
      : `${complexity.percentage}% of the words are considered complex. Try to use shorter and more familiar words.`,
    { complex_words: complexity.count, percentage: complexity.percentage }));

  const aligned = centerAlignedSections(html);
  const alignment = input.alignment || (locale === "fa" ? "right" : "left");
  assessments.push(readabilityAssessment("text-alignment", "Text alignment", aligned === 0 || alignment !== "center" ? "good" : "bad",
    aligned === 0 ? "No long center-aligned sections were found." : `There ${aligned === 1 ? "is a long section" : `are ${aligned} long sections`} of center-aligned text. Use ${locale === "fa" ? "right" : "left"} alignment instead.`,
    { long_sections: aligned, preferred: locale === "fa" ? "right" : "left" }));

  assessments.push(assessment("content-depth", "content", "Useful content depth", textGood ? "good" : textAcceptable ? "ok" : "bad", textGood ? 9 : textAcceptable ? 6 : 3,
    textGood ? "The content provides substantial detail." : "Expand the content with practical, original detail.", { words, target: targetWords }));
  const h2Count = Array.from(html.matchAll(/<h[23]\b[^>]*>[\s\S]*?<\/h[23]>/gi)).length;
  assessments.push(assessment("content-structure", "content", "Content structure", h2Count >= 2 ? "good" : h2Count === 1 ? "ok" : "bad", h2Count >= 2 ? 9 : h2Count === 1 ? 6 : 3,
    h2Count >= 2 ? "The hierarchy makes the content easy to scan." : "Use descriptive subheadings to organize the main ideas.", { subheadings: h2Count }));
  const mediaCount = images.length + Array.from(html.matchAll(/<(video|audio|iframe)\b/gi)).length + (input.image_count || 0);
  assessments.push(assessment("content-media", "content", "Supporting media", mediaCount > 0 ? "good" : "ok", mediaCount > 0 ? 9 : 6,
    mediaCount > 0 ? "Supporting media enriches the content." : "Add useful media when it supports the explanation.", { media: mediaCount }));
  const hasList = /<(ul|ol)\b[^>]*>[\s\S]*?<li\b/i.test(html);
  const scannable = paragraphList.some((paragraph) => countWords(paragraph) <= 150) || hasList;
  assessments.push(assessment("content-scannability", "content", "Scannability", scannable ? "good" : "bad", scannable ? 9 : 3,
    scannable ? "Short paragraphs or lists make the content scannable." : "Use shorter paragraphs or lists to improve scannability."));
  assessments.push(assessment("lists-presence", "content", "Lists", hasList ? "good" : "bad", hasList ? 9 : 3,
    hasList ? "The content uses a list to present information clearly." : "Add a list where it helps readers scan the information."));

  const totalImages = images.length || input.image_count || 0;
  const missingAlt = images.filter((image) => !String(image.alt || "").trim()).length;
  const altSeverity = totalImages === 0 ? "bad" : missingAlt === 0 ? "good" : "bad";
  assessments.push(assessment("image-alt-tags", "content", "Image alt attributes", altSeverity, altSeverity === "good" ? 9 : 3,
    totalImages === 0 ? "No images were found in the content." : missingAlt === 0 ? "All images have descriptive alt attributes." : `${missingAlt} of ${totalImages} image(s) are missing alt text.`,
    { images: totalImages, missing_alt: missingAlt }));

  const inclusiveLanguage = inclusiveSuggestion(text, input.language || input.locale || "en");
  const inclusiveCount = inclusiveLanguage.reduce((sum, item) => sum + item.count, 0);
  const inclusiveScore = inclusiveCount === 0 ? 100 : Math.max(20, 100 - inclusiveCount * 15);
  for (const item of inclusiveLanguage) {
    assessments.push(assessment(`inclusive-${item.label}`, "content", `Inclusive language: ${item.label}`,
      item.count === 1 ? "ok" : "bad", item.count === 1 ? 6 : 3,
      `Replace ${item.count} potentially non-inclusive term${item.count > 1 ? "s" : ""} with “${item.alternative}”.`,
      { occurrences: item.count, alternative: item.alternative }));
  }
  if (!inclusiveLanguage.length) {
    assessments.push(assessment("inclusive-language", "content", "Inclusive language", "good", 9,
      "No potentially non-inclusive terms were detected."));
  }

  const seoScore = scorePercent(assessments, "seo");
  const contentScore = scorePercent(assessments, "content");
  const readability = readabilityScore(assessments.filter((item) => item.group === "readability"), supported);
  const overall = hasFocus ? scorePercent(assessments) : 0;
  const descriptionScore = !description ? 1 : metaLengthGood ? 9 : metaLengthAcceptable ? 6 : 3;
  const titleScore = widthGood ? 9 : widthAcceptable ? 6 : title ? 3 : 1;
  const previewUrl = input.permalink || input.url || (slug ? `/${String(slug).replace(/^\//, "")}` : "");
  const previewDescription = truncateDescription(description, 156);
  const socialTitle = input.social_title?.trim() || title;
  const socialDescription = truncateDescription(input.social_description?.trim() || description, 200);
  const twitterTitle = input.twitter_title?.trim() || input.social_title?.trim() || title;
  const twitterDescription = truncateDescription(input.twitter_description?.trim() || input.social_description?.trim() || description, 200);
  return {
    version: VERSION,
    score: overall,
    seo_score: seoScore,
    content_score: contentScore,
    readability_score: readability,
    inclusive_score: inclusiveScore,
    title_score: titleScore,
    description_score: descriptionScore,
    rank: rankFor(overall, hasFocus),
    keyphrases: [{ phrase: focusPhrase, score: overall, rank: rankFor(overall, hasFocus) }],
    assessments,
    metrics: {
      words,
      characters,
      paragraphs: paragraphList.length,
      sentences: sentenceList.length,
      headings: headings.length,
      h1_count: h1Count,
      images: images.length || input.image_count || 0,
      internal_links: internal,
      external_links: external,
      reading_minutes: words ? Math.max(1, Math.ceil(words / 200)) : 0,
      passive_sentences: sentenceList.filter((sentence) => locale === "fa"
        ? /(?:شده|شدند|شدم|گرفته|نوشته|دیده|توسط)\b/u.test(sentence)
        : /\b(am|is|are|was|were|be|been|being)\s+[\w'-]+(?:ed|en)\b/i.test(sentence)).length,
      transition_sentences: transitionSentences.length,
      long_sentences: longSentences.length,
      complex_words: complexity.count,
      complex_percentage: complexity.percentage,
      consecutive_sentence_groups: beginningStats.consecutive,
      language: input.language || input.locale || "en",
    },
    preview: {
      mobile: { title: truncateByWidth(title, 460), description: previewDescription, url: previewUrl },
      desktop: { title: truncateByWidth(title, 600), description: previewDescription, url: previewUrl },
      social: {
        facebook: { title: truncateByWidth(socialTitle, 600), description: socialDescription, url: previewUrl, image: input.social_image || "" },
        twitter: { title: truncateByWidth(twitterTitle, 600), description: twitterDescription, url: previewUrl, image: input.twitter_image || input.social_image || "", card: "summary_large_image" },
      },
    },
  };
}

export function analyzeDiscoveryContent(input: DiscoveryAnalyzeInput): DiscoveryAnalysisResult {
  const focus = input.keyphrase?.trim() || input.related_keyphrases?.[0]?.trim() || "";
  const result = runSingle(input, focus, input.internal_links);
  if (focus && input.related_keyphrases?.length) {
    const seen = new Set([normalizeText(focus)]);
    for (const related of input.related_keyphrases.slice(0, 4)) {
      const phrase = related.trim();
      const normalized = normalizeText(phrase);
      if (!phrase || seen.has(normalized)) continue;
      seen.add(normalized);
      const relatedResult = runSingle({ ...input, keyphrase: phrase }, phrase, input.internal_links);
      result.keyphrases.push({ phrase, score: relatedResult.score, rank: relatedResult.rank });
    }
  }
  return result;
}
