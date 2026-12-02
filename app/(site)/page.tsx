import { getTranslator, getContentLanguage, getContentLanguageObject } from "@/lib/i18n-server";
import Link from "next/link";
import type { Metadata } from "next";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { listPosts, getPost } from "@/lib/posts";
import { listTerms } from "@/lib/terms";
import { RenderBlocks } from "@/lib/blocks";
import { resolveBlockReferences } from "@/lib/block-references";
import { listLayouts } from "@/lib/modeling/layouts";
import HomeSections from "@/components/site/theme/HomeSections";
import ThemePostCard from "@/components/site/theme/ThemePostCard";
import JsonLd from "@/components/seo/JsonLd";
import { getUrlContext, hreflangFor } from "@/lib/languages";
import { resolveOrigin } from "@/lib/seo";
import { getPerson, getProfile } from "@/lib/discovery/store";
import { discoveryMetadata, resolveDiscoveryPageSeo, type DiscoveryPageInput } from "@/lib/discovery/metadata";
import { buildDiscoveryGraph } from "@/lib/discovery/structured-data/graph";
import { applySchemaBindings } from "@/lib/discovery/structured-data/bindings";
import { applyEntityRepresentations } from "@/lib/discovery/structured-data/representations";
import { currentUser } from "@/lib/auth";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import type { User } from "@/lib/types";
export const dynamic = "force-dynamic";

async function canReadPublishedPost(post: { id: number; status: string } | null, viewer: User | null): Promise<boolean> {
    if (!post || post.status !== "publish") return false;
    const context = await getEntityAccessContext("posts", post.id);
    return !!context.row && canViewEntity(viewer, context);
}

export async function generateMetadata({ searchParams }: { searchParams: { page?: string } }): Promise<Metadata> {
    const settings = await getSettings();
    const origin = await resolveOrigin();
    const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);
    const lang = await getContentLanguage();
    const url = await getUrlContext(lang);
    const viewer = await currentUser();
    const frontPage = settings.show_on_front === "page" && settings.page_on_front ? await getPost(Number(settings.page_on_front)) : null;
    const front = await canReadPublishedPost(frontPage, viewer) ? frontPage : null;
    const languages = await hreflangFor({
        defaultLang: url.defaultLang,
        hideDefault: url.hideDefault,
        pathFor: (l) => "/",
    });
    const profile = front ? await getProfile("page", front.id) : null;
    const input: DiscoveryPageInput = {
        kind: "page", id: front?.id || 0, title: front?.title || settings.site_title,
        description: front?.excerpt || settings.tagline, path: url.href("/"),
        image: settings.default_og_image || null, type: page > 1 ? "collection" : "website",
        locale: lang, languages,
    };
    const seo = await resolveDiscoveryPageSeo(input, profile, origin);
    const metadata = discoveryMetadata(seo, input);
    return page > 1 ? { ...metadata, robots: { index: false, follow: seo.follow } } : metadata;
}

export default async function Home({ searchParams }: { searchParams: { page?: string } }) {
    const tr = getTranslator();
    const settings = (await getSettings());
    const { theme } = await resolveActiveTheme(settings.theme);
    const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);
    const origin = await resolveOrigin();
    const lang = await getContentLanguage();
    const url = await getUrlContext(lang);
    const viewer = await currentUser();

    const selected = settings.show_on_front === "page" && settings.page_on_front
        ? await getPost(Number(settings.page_on_front)) : null;
    const front = await canReadPublishedPost(selected, viewer) ? selected : null;
    const profile = front ? await getProfile("page", front.id) : null;
    const seo = await resolveDiscoveryPageSeo({
        kind: "page", id: front?.id || 0, title: front?.title || settings.site_title,
        description: front?.excerpt || settings.tagline, path: url.href("/"),
        image: settings.default_og_image || null, type: page > 1 ? "collection" : "website",
        locale: lang,
    }, profile, origin);
    const person = seo.discovery.person_user_id ? await getPerson(seo.discovery.person_user_id) : null;
    let jsonLd = buildDiscoveryGraph({
        origin: seo.origin, path: url.href("/"), canonical: seo.canonical,
        title: front?.title || settings.site_title, description: front?.excerpt || settings.tagline,
        image: seo.image, locale: lang, type: page > 1 ? "collection" : "website",
        person, blocks: front?.content,
    }, seo.discovery, seo.site);
    if (front) jsonLd = await applySchemaBindings(jsonLd, "page", front.id, seo.canonical);
    jsonLd = await applyEntityRepresentations(jsonLd, "site", 0, seo.canonical);

    if (front) {
            const contentLanguage = await getContentLanguageObject();
            const layouts = await listLayouts(lang);
            const resolvedLinks = await resolveBlockReferences(front.content, { post: front, viewer, currentLang: lang, layouts });
            return (<div>
          <JsonLd data={jsonLd}/>
          <article className="rm-theme-article" lang={front.lang || contentLanguage?.slug || undefined} dir={Number(contentLanguage?.is_rtl) === 1 ? "rtl" : "ltr"}>
            <h1>{front.title}</h1>
            <RenderBlocks blocks={front.content} layouts={layouts} resolvedLinks={resolvedLinks} title={front.title}/>
          </article>
        </div>);
    }

    // Archive pagination (page >= 2) bypasses the declarative section list so a
    // "latest" section can't loop on itself.
    if (page > 1) {
        const { items, total } = (await listPosts({ type: "post", status: "publish", page, perPage: settings.posts_per_page, lang, viewer }));
        const totalPages = Math.max(1, Math.ceil(total / settings.posts_per_page));
        return (<div>
          <JsonLd data={jsonLd}/>
          <h1 className="sr-only">{settings.site_title} — {tr("Page")} {page}</h1>
          {items.map((p) => <ThemePostCard key={p.id} post={p} theme={theme} />)}
          <nav className="rm-theme-pagination" aria-label={tr("Pagination")}>
            {page > 1 ? <Link href={`${url.href("/")}?page=${page - 1}`} rel="prev">← {tr("Newer posts")}</Link> : <span />}
            <span>{tr("Page")} {page} {tr("of")} {totalPages}</span>
            {page < totalPages ? <Link href={`${url.href("/")}?page=${page + 1}`} rel="next">{tr("Older posts →")}</Link> : <span />}
          </nav>
        </div>);
    }

    const wantsFeatured = theme.home.some((s) => s.type === "featured");
    const wantsCategories = theme.home.some((s) => s.type === "categories");
    const maxLatest = Math.max(10, ...theme.home.map((s) => (s.type === "latest" ? s.count : 0)));
    const maxFeatured = Math.max(3, ...theme.home.map((s) => (s.type === "featured" ? s.count : 0)));

    const latest = (await listPosts({ type: "post", status: "publish", page: 1, perPage: maxLatest, lang, viewer })).items;
    const featured = wantsFeatured
        ? (await listPosts({ type: "post", status: "publish", perPage: maxFeatured, sticky: true, lang, viewer })).items
        : [];
    const categories = wantsCategories ? (await listTerms("category", lang)) : [];

    return (<div>
      <JsonLd data={jsonLd}/>
      {/* The hero section renders its own <h1>; only add a visually-hidden
          heading when the theme's section list has no hero, so the page always
          has exactly one top-level heading. */}
      {!theme.home.some((s) => s.type === "hero") && <h1 className="sr-only">{settings.site_title}</h1>}
      <HomeSections theme={theme} settings={settings} sections={theme.home} data={{ featured, latest, categories }}/>
    </div>);
}
