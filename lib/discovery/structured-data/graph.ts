import type { SiteSettings } from "@/lib/options";
import type { Block } from "@/lib/types";
import type { DiscoveryPerson, DiscoveryProfile, DiscoverySettings } from "../types";
import { isIsoDuration, safeMediaUrlValue } from "@/lib/structured-blocks";

export interface DiscoveryGraphInput {
  origin: string;
  path: string;
  canonical?: string;
  title: string;
  description?: string;
  image?: string | null;
  locale?: string;
  type: "article" | "website" | "collection" | "product";
  publishedTime?: string | null;
  modifiedTime?: string | null;
  authors?: Array<Partial<DiscoveryPerson> & { id?: number; name: string; url?: string }>;
  section?: string;
  tags?: string[];
  wordCount?: number;
  commentCount?: number;
  breadcrumbs?: Array<{ name: string; path: string }>;
  passwordProtected?: boolean;
  blocks?: Block[];
  personName?: string;
  person?: DiscoveryPerson | null;
  product?: {
    name: string;
    sku?: string;
    price?: number | null;
    currency?: string;
    inStock?: boolean;
    ratingValue?: number;
    reviewCount?: number;
  };
}

function absolute(origin: string, value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  return new URL(value.startsWith("/") ? value : `/${value}`, origin).toString();
}

function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean).filter((item) => item !== undefined) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null && item !== "").map(([key, item]) => [key, clean(item)])) as T;
  }
  return value;
}

function sameAs(value: string): string[] {
  return value.split(/[\n,]/).map((item) => item.trim()).filter((item) => /^https?:\/\//i.test(item));
}

function localeCode(value?: string): string {
  const locale = value || "en";
  if (locale === "fa") return "fa-IR";
  if (locale === "en") return "en";
  return locale.replace("_", "-");
}

function faqPieces(blocks: Block[] = []): Record<string, any>[] {
  const output: Record<string, any>[] = [];
  for (const block of blocks) {
    if (block.type !== "faq") continue;
    const items = (Array.isArray(block.attrs?.items) ? block.attrs.items : []).filter((item: unknown): item is Record<string, any> => !!item && typeof item === "object" && !Array.isArray(item));
    const entities = items.map((item) => ({
      "@type": "Question",
      name: String(item.question || ""),
      acceptedAnswer: { "@type": "Answer", text: String(item.answer || "") },
    })).filter((item: any) => item.name);
    if (entities.length) output.push({ "@type": "FAQPage", mainEntity: entities });
  }
  return output;
}

function howToPieces(blocks: Block[] = [], origin = ""): Record<string, any>[] {
  const output: Record<string, any>[] = [];
  for (const block of blocks) {
    if (block.type !== "howto") continue;
    const steps = (Array.isArray(block.attrs?.steps) ? block.attrs.steps : [])
      .filter((step: unknown): step is Record<string, any> => !!step && typeof step === "object" && !Array.isArray(step))
      .map((step, index) => {
      const image = safeMediaUrlValue(step?.image);
      return {
        "@type": "HowToStep", position: index + 1, name: String(step.title || step.name || `Step ${index + 1}`),
        text: String(step.text || step.description || ""),
        ...(image ? { image: origin ? absolute(origin, image) : image } : {}),
      };
    });
    if (!steps.length) continue;
    output.push(clean({
      "@type": "HowTo", name: String(block.attrs?.title || ""), description: block.attrs?.description || undefined,
      totalTime: isIsoDuration(block.attrs?.duration) ? block.attrs.duration : undefined, step: steps,
    }));
  }
  return output;
}

export function buildDiscoveryGraph(
  input: DiscoveryGraphInput,
  discovery: DiscoverySettings,
  site: SiteSettings,
): Record<string, any> {
  const origin = input.origin.replace(/\/$/, "");
  const canonical = input.canonical || absolute(origin, input.path);
  const siteName = site.site_title || "Rayomand CMS";
  const websiteId = `${origin}/#website`;
  const representationId = `${origin}/#${discovery.site_representation === "person" ? "person" : "organization"}`;
  const graph: Record<string, any>[] = [];
  const profiles = sameAs(site.social_profiles || "");
  const personProfiles = discovery.organization.mastodon ? [...profiles, discovery.organization.mastodon] : profiles;
  const person = discovery.site_representation === "person" || discovery.site_representation === "both";
  const organization = discovery.site_representation !== "person";

  graph.push({
    "@type": "WebSite", "@id": websiteId, url: `${origin}/`, name: siteName,
    description: site.tagline || undefined, inLanguage: localeCode(input.locale),
    publisher: { "@id": representationId },
    potentialAction: { "@type": "SearchAction", target: { "@type": "EntryPoint", urlTemplate: `${origin}/search?s={search_term_string}` }, "query-input": "required name=search_term_string" },
  });

  if (organization) {
    const config = discovery.organization;
    graph.push(clean({
      "@type": "Organization", "@id": representationId,
      name: config.name || site.organization_name || siteName,
      legalName: config.legal_name || undefined,
      url: config.url || `${origin}/`,
      logo: config.logo || site.organization_logo ? absolute(origin, config.logo || site.organization_logo) : undefined,
      description: site.tagline || undefined,
      sameAs: personProfiles.length ? personProfiles : undefined,
      email: config.contact_email || site.admin_email || undefined,
      telephone: config.contact_phone || undefined,
      foundingDate: config.founding_date || undefined,
      taxID: config.tax_id || undefined,
      founder: config.founders.length ? config.founders.map((name) => ({ "@type": "Person", name })) : undefined,
      employee: config.employees.length ? config.employees.map((name) => ({ "@type": "Person", name })) : undefined,
      identifier: config.identifiers.length ? config.identifiers : undefined,
      address: config.address || config.locality || config.country ? {
        "@type": "PostalAddress", streetAddress: config.address || undefined, addressLocality: config.locality || undefined,
        addressRegion: config.region || undefined, postalCode: config.postal_code || undefined, addressCountry: config.country || undefined,
      } : undefined,
      contactPoint: config.contact_email || config.contact_phone ? {
        "@type": "ContactPoint", contactType: "customer support", email: config.contact_email || undefined, telephone: config.contact_phone || undefined,
      } : undefined,
      publishingPrinciples: Object.values(config.policies).some(Boolean)
        ? `${origin}/publishing-principles`
        : undefined,
    }));
  }

  if (person) {
    graph.push(clean({
      "@type": "Person", "@id": representationId, name: input.personName || site.site_title || siteName,
      url: `${origin}/`, sameAs: input.person?.same_as?.length ? input.person.same_as : personProfiles.length ? personProfiles : undefined,
      honorific: input.person?.honorific || undefined, jobTitle: input.person?.job_title || undefined,
      worksFor: input.person?.employer ? { "@type": "Organization", name: input.person.employer } : undefined,
      knowsAbout: input.person?.knows_about?.length ? input.person.knows_about : undefined,
      award: input.person?.awards?.length ? input.person.awards : undefined,
      knowsLanguage: input.person?.languages?.length ? input.person.languages : undefined,
      birthDate: input.person?.birth_date || undefined, gender: input.person?.gender || undefined,
    }));
  }

  const webpageId = `${canonical}#webpage`;
  const webPage: Record<string, any> = {
    "@type": input.type === "collection" ? "CollectionPage" : "WebPage",
    "@id": webpageId, url: canonical, name: input.title, description: input.description || undefined,
    isPartOf: { "@id": websiteId }, inLanguage: localeCode(input.locale),
    about: { "@id": representationId },
    ...(input.image ? { primaryImageOfPage: { "@id": `${canonical}#primaryimage` } } : {}),
    ...(input.passwordProtected ? { hasPart: { "@type": "WebPageElement", cssSelector: ".protected-content", description: "Password protected content" } } : {}),
  };
  if (input.type !== "collection") {
    webPage.potentialAction = {
      "@type": "ReadAction", target: { "@type": "EntryPoint", urlTemplate: canonical },
    };
  }
  if (input.publishedTime) webPage.datePublished = input.publishedTime;
  if (input.modifiedTime) webPage.dateModified = input.modifiedTime;
  graph.push(webPage);

  if (input.image) {
    graph.push({ "@type": "ImageObject", "@id": `${canonical}#primaryimage`, url: absolute(origin, input.image), contentUrl: absolute(origin, input.image) });
  }

  if (input.breadcrumbs?.length) {
    graph.push({
      "@type": "BreadcrumbList", "@id": `${canonical}#breadcrumb`,
      itemListElement: input.breadcrumbs.map((item, index) => ({
        "@type": "ListItem", position: index + 1, name: item.name, item: absolute(origin, item.path),
      })),
    });
    webPage.breadcrumb = { "@id": `${canonical}#breadcrumb` };
  }

  if (!input.passwordProtected && input.type === "article") {
    const author = input.authors?.[0];
    if (author) {
      graph.push(clean({
        "@type": "Person", "@id": `${canonical}#author`, name: author.name,
        ...(author.url ? { url: absolute(origin, author.url) } : {}),
        honorific: author.honorific || undefined, jobTitle: author.job_title || undefined,
        worksFor: author.employer ? { "@type": "Organization", name: author.employer } : undefined,
        sameAs: author.same_as?.length ? author.same_as : undefined,
        knowsAbout: author.knows_about?.length ? author.knows_about : undefined,
        award: author.awards?.length ? author.awards : undefined,
        knowsLanguage: author.languages?.length ? author.languages : undefined,
        birthDate: author.birth_date || undefined, gender: author.gender || undefined,
      }));
    }
    graph.push(clean({
      "@type": "Article", "@id": `${canonical}#article`, headline: input.title.slice(0, 110),
      description: input.description || undefined, image: input.image ? absolute(origin, input.image) : undefined,
      datePublished: input.publishedTime || undefined, dateModified: input.modifiedTime || undefined,
      author: author ? { "@id": `${canonical}#author` } : { "@id": representationId },
      publisher: { "@id": representationId }, mainEntityOfPage: { "@id": webpageId },
      articleSection: input.section || undefined, keywords: input.tags?.length ? input.tags.join(", ") : undefined,
      wordCount: input.wordCount || undefined, commentCount: input.commentCount || undefined,
      inLanguage: localeCode(input.locale),
    }));
  }

  if (!input.passwordProtected && input.type === "product" && input.product) {
    graph.push(clean({
      "@type": "Product", "@id": `${canonical}#product`, name: input.product.name,
      description: input.description || undefined, image: input.image ? absolute(origin, input.image) : undefined,
      sku: input.product.sku || undefined,
      brand: { "@type": "Brand", name: discovery.organization.name || site.organization_name || siteName },
      offers: {
        "@type": "Offer", url: canonical, price: input.product.price ?? undefined,
        priceCurrency: input.product.currency || "USD",
        availability: input.product.inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      },
      aggregateRating: input.product.ratingValue && input.product.reviewCount ? {
        "@type": "AggregateRating", ratingValue: input.product.ratingValue, reviewCount: input.product.reviewCount,
      } : undefined,
    }));
  }

  if (!input.passwordProtected) graph.push(...faqPieces(input.blocks), ...howToPieces(input.blocks, origin));
  return clean({ "@context": "https://schema.org", "@graph": graph });
}

export function applyProfileSchema(graph: Record<string, any>, profile?: DiscoveryProfile | null, canonical?: string): Record<string, any> {
  if (!profile?.schema_type || !profile.schema_json || !Object.keys(profile.schema_json).length) return graph;
  const extra: Record<string, any> = { "@type": profile.schema_type, ...profile.schema_json };
  const pageUrl = canonical || graph["@graph"]?.find((node: Record<string, any>) => node["@type"] === "WebPage" || node["@type"] === "CollectionPage")?.url || "";
  if (!extra["@id"] && pageUrl) extra["@id"] = `${pageUrl.replace(/\/$/, "")}#${profile.schema_type.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
  return { ...graph, "@graph": [...(graph["@graph"] || []), extra] };
}
