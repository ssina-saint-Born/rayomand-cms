import { getTranslator, getContentLanguage } from "@/lib/i18n-server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTermBySlug } from "@/lib/terms";
import { listPosts } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { decodeSlug } from "@/lib/slug";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import Archive from "@/components/site/Archive";
import JsonLd from "@/components/seo/JsonLd";
import { getUrlContext, hreflangFor, getTermTranslations } from "@/lib/languages";
import { collectionPageJsonLd, breadcrumbJsonLd, resolveOrigin } from "@/lib/seo";
import { getProfile } from "@/lib/discovery/store";
import { discoveryMetadata, resolveDiscoveryPageSeo, type DiscoveryPageInput } from "@/lib/discovery/metadata";
import { currentUser } from "@/lib/auth";
export const dynamic = "force-dynamic";

type Props = { params: { slug: string }; searchParams: { page?: string } };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
    const lang = await getContentLanguage();
    const term = await getTermBySlug("category", decodeSlug(params.slug), lang);
    if (!term) return { title: getTranslator()("Not found"), robots: { index: false, follow: false } };
    const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);
    const origin = await resolveOrigin();
    const url = await getUrlContext(lang);
    const siblings = await getTermTranslations(term.id);
    const languages = await hreflangFor({
        defaultLang: url.defaultLang,
        hideDefault: url.hideDefault,
        pathFor: (language) => {
            const sibling = siblings.find((item) => item.lang === language);
            return sibling ? `/topics/${sibling.slug}` : null;
        },
    });
    const profile = await getProfile("term", term.id);
    const input: DiscoveryPageInput = {
        kind: "term",
        id: term.id,
        title: term.name,
        description: term.description || getTranslator()("Articles filed under {0}.", { "0": term.name }),
        path: url.href(`/topics/${term.slug}`),
        locale: term.lang || lang,
        languages,
        type: "collection",
    };
    const seo = await resolveDiscoveryPageSeo(input, profile, origin);
    const metadata = discoveryMetadata(seo, input);
    if (page <= 1) return metadata;
    const robots = typeof metadata.robots === "object" && metadata.robots ? metadata.robots : {};
    const googleBot = typeof robots.googleBot === "object" && robots.googleBot ? robots.googleBot : {};
    return {
        ...metadata,
        alternates: { ...metadata.alternates, canonical: seo.canonical || `${seo.origin}${input.path}` },
        robots: { ...robots, index: false, googleBot: { ...googleBot, index: false } },
    };
}

export default async function CategoryArchive({ params, searchParams }: Props) {
    const tr = getTranslator();
    const lang = await getContentLanguage();
    const url = await getUrlContext(lang);
    const term = (await getTermBySlug("category", decodeSlug(params.slug), lang));
    if (!term)
        notFound();
    const settings = (await getSettings());
    const { theme } = await resolveActiveTheme(settings.theme);
    const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);
    const viewer = await currentUser();
    const { items, total } = (await listPosts({ type: "post", status: "publish", category: term.id, page, perPage: settings.posts_per_page, lang, viewer }));
    const origin = await resolveOrigin();
    const jsonLd = [
        collectionPageJsonLd({ origin, name: term.name, description: term.description, path: url.href(`/topics/${term.slug}`) }),
        breadcrumbJsonLd(origin, [
            { name: settings.site_title, path: url.href("/") },
            { name: term.name, path: url.href(`/topics/${term.slug}`) },
        ]),
    ];
    return (<>
      <JsonLd data={jsonLd}/>
      <Archive title={term.name} description={term.description || tr("Articles filed under {0}.", { "0": term.name })} posts={items} theme={theme} baseHref={url.href(`/topics/${term.slug}`)} page={page} totalPages={Math.max(1, Math.ceil(total / settings.posts_per_page))}/>
    </>);
}
