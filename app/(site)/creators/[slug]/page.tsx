import { getTranslator, getContentLanguage } from "@/lib/i18n-server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getUserByUsername } from "@/lib/users";
import { listPosts } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { decodeSlug } from "@/lib/slug";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import Archive from "@/components/site/Archive";
import JsonLd from "@/components/seo/JsonLd";
import { breadcrumbJsonLd, resolveOrigin, absoluteUrl } from "@/lib/seo";
import { getUrlContext, hreflangFor } from "@/lib/languages";
import { getProfile } from "@/lib/discovery/store";
import { discoveryMetadata, resolveDiscoveryPageSeo, type DiscoveryPageInput } from "@/lib/discovery/metadata";
import { currentUser } from "@/lib/auth";
export const dynamic = "force-dynamic";

type Props = { params: { slug: string }; searchParams: { page?: string } };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
    const lang = await getContentLanguage();
    const url = await getUrlContext(lang);
    const user = await getUserByUsername(decodeSlug(params.slug));
    if (!user) return { title: getTranslator()("Not found"), robots: { index: false, follow: false } };
    const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);
    const origin = await resolveOrigin();
    const profile = await getProfile("user", user.id);
    const input: DiscoveryPageInput = {
        kind: "user",
        id: user.id,
        title: user.display_name,
        description: user.bio || getTranslator()("Articles by {0}.", { "0": user.display_name }),
        path: url.href(`/creators/${user.username}`),
        locale: lang,
        modifiedTime: user.created_at,
        languages: await hreflangFor({
            defaultLang: url.defaultLang,
            hideDefault: url.hideDefault,
            pathFor: () => `/creators/${user.username}`,
        }),
        type: "website",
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

export default async function AuthorArchive({ params, searchParams }: Props) {
    const tr = getTranslator();
    const lang = await getContentLanguage();
    const url = await getUrlContext(lang);
    const user = (await getUserByUsername(decodeSlug(params.slug)));
    if (!user)
        notFound();
    const settings = (await getSettings());
    const { theme } = await resolveActiveTheme(settings.theme);
    const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);
    const viewer = await currentUser();
    const { items, total } = (await listPosts({ type: "post", status: "publish", author: user.id, lang, page, perPage: settings.posts_per_page, viewer }));
    const origin = await resolveOrigin();
    const path = url.href(`/creators/${user.username}`);
    const jsonLd = [
        {
            "@context": "https://schema.org",
            "@type": "ProfilePage",
            mainEntity: {
                "@type": "Person",
                name: user.display_name,
                description: user.bio || undefined,
                url: absoluteUrl(origin, path),
            },
        },
        breadcrumbJsonLd(origin, [
            { name: settings.site_title, path: url.href("/") },
            { name: user.display_name, path },
        ]),
    ];
    return (<>
      {page === 1 && <JsonLd data={jsonLd}/>}
      <Archive title={tr("Author: {0}", {"0": String(user.display_name ?? "")})} description={user.bio} posts={items} theme={theme} baseHref={path} page={page} totalPages={Math.max(1, Math.ceil(total / settings.posts_per_page))}/>
    </>);
}
