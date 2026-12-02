import { getTranslator, getLocale, getContentLanguage, getContentLanguageObject } from "@/lib/i18n-server";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import type { Metadata } from "next";
import { getPostBySlug, getPostBySlugAnyLang, adjacentPosts, findSlugRedirect } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { decodeSlug } from "@/lib/slug";
import { currentUser, canEdit } from "@/lib/auth";
import { RenderBlocks } from "@/lib/blocks";
import { resolveBlockReferences } from "@/lib/block-references";
import { listLayouts } from "@/lib/modeling/layouts";
import JsonLd from "@/components/seo/JsonLd";
import Comments from "@/components/site/Comments";
import { formatDate } from "@/lib/format";
import { getUrlContext, hreflangFor, getPostTranslations } from "@/lib/languages";
import { postDescription, resolveOrigin } from "@/lib/seo";
import { getPerson, getProfile } from "@/lib/discovery/store";
import { discoveryMetadata, resolveDiscoveryPageSeo, type DiscoveryPageInput } from "@/lib/discovery/metadata";
import { applyProfileSchema, buildDiscoveryGraph } from "@/lib/discovery/structured-data/graph";
import { applySchemaBindings } from "@/lib/discovery/structured-data/bindings";
import { applyEntityRepresentations } from "@/lib/discovery/structured-data/representations";
import { getContentPasswordState } from "@/lib/post-password";
import ContentPasswordGate from "@/components/site/ContentPasswordGate";
import LiveInspector, { type LiveInspectorData } from "@/components/site/LiveInspector";
import { analyzeDiscoveryContent } from "@/lib/discovery/analysis/analyzer";
import { listKeyphrases } from "@/lib/discovery/store";
import { getDiscoverySettings } from "@/lib/discovery/settings";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import type { User } from "@/lib/types";
export const dynamic = "force-dynamic";

async function loadItem(slug: string, lang: string) {
    const post = (await getPostBySlug(slug, "post", lang)) || (await getPostBySlug(slug, "page", lang));
    if (post) return post;
    // Fall back to any language so a shared link to an untranslated post still
    // resolves instead of 404ing.
    return (await getPostBySlugAnyLang(slug, "post")) || (await getPostBySlugAnyLang(slug, "page"));
}

// Build the hreflang map for a post: each sibling language points at its own
// slug under that language's URL space.
async function languagesFor(post: { id: number }, viewer: User | null, url: Awaited<ReturnType<typeof getUrlContext>>) {
    const siblings = (await getPostTranslations(post.id, viewer)).filter((s) => s.status === "publish");
    return hreflangFor({
        defaultLang: url.defaultLang,
        hideDefault: url.hideDefault,
        pathFor: (lang) => {
            const sib = siblings.find((s) => s.lang === lang);
            return sib ? `/read/${sib.slug}` : null;
        },
    });
}

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
    const lang = await getContentLanguage();
    const viewer = await currentUser();
    const post = await loadItem(decodeSlug(params.slug), lang);
    if (!post) return { title: getTranslator()("Not found"), robots: { index: false, follow: false } };
    const context = await getEntityAccessContext("posts", post.id);
    if (!context.row || !canViewEntity(viewer, context))
        return { title: getTranslator()("Not found"), robots: { index: false, follow: false } };
    // Mirror the body's visibility rules: a non-published (or private, for
    // non-editors) post must not leak its title/description through the head
    // tags even though the body renders 404.
    const visible = post.status === "publish" || (post.status === "private" && canEdit(viewer));
    if (!visible) return { title: getTranslator()("Not found"), robots: { index: false, follow: false } };
    const passwordState = await getContentPasswordState(post.id);
    if (passwordState.protected && !passwordState.unlocked && !canEdit(viewer)) {
      const protectedTitle = getTranslator()("Protected content");
      return {
        title: protectedTitle,
        description: getTranslator()("Enter the password to read this content."),
        robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
      };
    }
    const origin = await resolveOrigin();
    const url = await getUrlContext(lang);
    const profile = await getProfile(post.type, post.id);
    const settings = await getSettings();
    const input: DiscoveryPageInput = {
        kind: post.type,
        id: post.id,
        title: post.title,
        description: postDescription(post),
        path: url.href(`/read/${post.slug}`),
        image: post.featured_media?.url || null,
        type: post.type === "post" ? "article" : "website",
        publishedTime: post.published_at || post.created_at,
        modifiedTime: post.updated_at,
        authors: post.author ? [{ id: post.author.id, name: post.author.display_name, url: `/creators/${post.author.username}` }] : undefined,
        section: post.categories?.[0]?.name,
        tags: post.tags?.map((t) => t.name),
        commentCount: post.comment_count,
        wordCount: postDescription(post, 100000).split(/\s+/).filter(Boolean).length,
        passwordProtected: passwordState.protected && !passwordState.unlocked && !canEdit(viewer),
        locale: post.lang || lang,
        languages: await languagesFor(post, viewer, url),
        blocks: post.content,
        breadcrumbs: [
            { name: settings.site_title || "Rayomand CMS", path: url.href("/") },
            ...(post.categories?.[0] ? [{ name: post.categories[0].name, path: url.href(`/topics/${post.categories[0].slug}`) }] : []),
            { name: profile?.breadcrumb_title || post.title, path: url.href(`/read/${post.slug}`) },
        ],
    };
    const seo = await resolveDiscoveryPageSeo(input, profile, origin);
    return discoveryMetadata(seo, input);
}

export default async function SingleView({ params }: { params: { slug: string } }) {
    const locale = getLocale();
    const tr = getTranslator();
    const settings = (await getSettings());
    const { theme } = await resolveActiveTheme(settings.theme);
    const slug = decodeSlug(params.slug);
    const lang = await getContentLanguage();
    const contentLanguage = await getContentLanguageObject();
    const url = await getUrlContext(lang);
    const viewer = await currentUser();
    const item = await loadItem(slug, lang);

    if (!item) {
        // A renamed permalink keeps working via a 301 to its current URL.
        const redirect = await findSlugRedirect(slug, viewer);
        if (redirect) permanentRedirect(url.href(`/read/${redirect.slug}`));
        notFound();
    }

    const context = await getEntityAccessContext("posts", item.id);
    if (!context.row || !canViewEntity(viewer, context))
        notFound();

    // Private posts are only visible to editors; everyone else gets a 404
    // (not a soft "not found" that still leaks the title).
    if (item.status === "private") {
        if (!canEdit(viewer)) notFound();
    }
    else if (item.status !== "publish") {
        notFound();
    }

    const passwordState = await getContentPasswordState(item.id);
    if (passwordState.protected && !passwordState.unlocked && !canEdit(viewer))
      return <ContentPasswordGate postId={item.id} />;

    const isPost = item.type === "post";
    const adj = isPost ? (await adjacentPosts(item, viewer)) : { prev: null, next: null };
    const origin = await resolveOrigin();

    const description = postDescription(item);
    const profile = await getProfile(item.type, item.id);
    const graphInput: DiscoveryPageInput = {
        kind: item.type,
        id: item.id,
        title: item.title,
        description,
        path: url.href(`/read/${item.slug}`),
        image: item.featured_media?.url || null,
        type: isPost ? "article" : "website",
        publishedTime: item.published_at || item.created_at,
        modifiedTime: item.updated_at,
        authors: item.author ? [{ id: item.author.id, name: item.author.display_name, url: `/creators/${item.author.username}` }] : undefined,
        section: item.categories?.[0]?.name,
        tags: item.tags?.map((tag) => tag.name),
        commentCount: item.comment_count,
        wordCount: description.split(/\s+/).filter(Boolean).length,
        passwordProtected: passwordState.protected && !passwordState.unlocked && !canEdit(viewer),
        locale: item.lang || lang,
        blocks: item.content,
        breadcrumbs: [
            { name: settings.site_title, path: url.href("/") },
            ...(item.categories?.[0] ? [{ name: item.categories[0].name, path: url.href(`/topics/${item.categories[0].slug}`) }] : []),
            { name: profile?.breadcrumb_title || item.title, path: url.href(`/read/${item.slug}`) },
        ],
    };
    const seo = await resolveDiscoveryPageSeo(graphInput, profile, origin);
    const authorProfile = item.author ? await getPerson(item.author.id) : null;
    const profiled = applyProfileSchema(buildDiscoveryGraph({
        origin: seo.origin,
        path: graphInput.path,
        canonical: seo.canonical,
        title: graphInput.title,
        description,
        image: seo.image,
        locale: graphInput.locale,
        type: graphInput.type || "website",
        publishedTime: graphInput.publishedTime,
        modifiedTime: graphInput.modifiedTime,
        authors: graphInput.authors?.map((author) => ({ ...author, ...(author.id === authorProfile?.user_id ? authorProfile : {}) })),
        person: seo.discovery.site_representation === "person" || seo.discovery.site_representation === "both"
            ? (seo.discovery.person_user_id ? await getPerson(seo.discovery.person_user_id) : null) : null,
        section: graphInput.section,
        tags: graphInput.tags,
        wordCount: graphInput.wordCount,
        commentCount: graphInput.commentCount,
        breadcrumbs: graphInput.breadcrumbs,
        blocks: graphInput.blocks,
    }, seo.discovery, seo.site), profile, seo.canonical);
    const jsonLd = await applyEntityRepresentations(await applySchemaBindings(profiled, item.type, item.id, seo.canonical), item.type, item.id, seo.canonical);

    let inspector: LiveInspectorData | null = null;
    const discoverySettings = await getDiscoverySettings();
    if (discoverySettings.inspector_enabled && canEdit(viewer)) {
      const [keyphrases, analysisContent] = await Promise.all([
        listKeyphrases(item.type, item.id),
        import("@/lib/discovery/content").then((module) => module.discoveryContentFromBlocks(item.content)),
      ]);
      const analysis = analyzeDiscoveryContent({
        title: item.title,
        seo_title: profile?.seo_title || item.title,
        meta_description: profile?.meta_description || description,
        content: analysisContent,
        slug: item.slug,
        permalink: seo.canonical || url.href(`/read/${item.slug}`),
        locale: item.lang || lang,
        language: item.lang || lang,
        keyphrase: [...keyphrases].sort((a, b) => a.position - b.position)[0]?.phrase || "",
        related_keyphrases: [...keyphrases].sort((a, b) => a.position - b.position).slice(1, 5).map((entry) => entry.phrase),
        cornerstone: !!profile?.cornerstone,
      });
      inspector = {
        title: item.title,
        description: profile?.meta_description || description,
        keyphrase: keyphrases[0]?.phrase || "",
        scores: { seo: analysis.seo_score, readability: analysis.readability_score, inclusive: analysis.inclusive_score },
        indexable: !seo.noindex,
        schema: discoverySettings.schema_aggregation_enabled || !!profile?.schema_type,
        assessments: analysis.assessments.filter((assessment) => assessment.severity !== "unavailable").slice(0, 12).map((assessment) => ({ label: assessment.label, severity: assessment.severity, message: assessment.message })),
      };
    }

    const layouts = await listLayouts(lang);
    const resolvedLinks = await resolveBlockReferences(item.content, { post: item, viewer, currentLang: lang, layouts });

    return (<article className="rm-theme-article" lang={item.lang || contentLanguage?.slug || undefined} dir={Number(contentLanguage?.is_rtl) === 1 ? "rtl" : "ltr"}>
      <JsonLd data={jsonLd}/>
      <header style={{ marginBottom: 24 }}>
        <h1>{item.title}</h1>
        {isPost && (<div className="rm-theme-meta" style={{ fontSize: 13 }}>
            <time dateTime={item.published_at || item.created_at}>{formatDate(item.published_at, undefined, locale)}</time>
            <span>{tr("by")}{" "}<Link href={`/creators/${item.author?.username}`}>{item.author?.display_name}</Link></span>
            {item.categories && item.categories.length > 0 && (<span>
                {tr("in")}{item.categories.map((c, i) => (<span key={c.id}>
                    <Link href={url.href(`/topics/${c.slug}`)}>{c.name}</Link>
                    {i < item.categories!.length - 1 ? ", " : ""}
                  </span>))}
              </span>)}
          </div>)}
      </header>

      {item.featured_media && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.featured_media.url} alt={item.featured_media.alt || item.title} width={item.featured_media.width || undefined} height={item.featured_media.height || undefined} style={{ width: "100%", maxHeight: 420, objectFit: "cover", marginBottom: 32 }}/> )}

      <RenderBlocks blocks={item.content} layouts={layouts} resolvedLinks={resolvedLinks} title={item.title}/>

      {isPost && item.tags && item.tags.length > 0 && (<div style={{ marginTop: 32, display: "flex", flexWrap: "wrap", gap: 8 }}>
          {item.tags.map((t) => (<Link key={t.id} href={url.href(`/labels/${t.slug}`)} className="rm-theme-chip">#{t.name}</Link>))}
        </div>)}

      {isPost && item.author && (<div className="rm-theme-card" style={{ marginTop: 40, display: "flex", gap: 16, alignItems: "flex-start" }}>
          <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 48, height: 48, borderRadius: "50%", background: "var(--rm-theme-accent)", color: "var(--rm-theme-accent-text)", fontWeight: 700, flexShrink: 0 }}>
            {item.author.display_name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <div style={{ fontWeight: 600 }}><Link href={`/creators/${item.author.username}`}>{item.author.display_name}</Link></div>
            <p style={{ fontSize: 14, color: "var(--rm-theme-muted)" }}>{item.author.bio || tr("Author at {0}.", { "0": settings.site_title })}</p>
          </div>
        </div>)}

      {isPost && (adj.prev || adj.next) && (<nav aria-label={tr("More posts")} style={{ marginTop: 32, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, borderTop: "1px solid var(--rm-theme-border)", paddingTop: 24, fontSize: 14 }}>
          <div>{adj.prev && <Link href={url.href(`/read/${adj.prev.slug}`)}>← {adj.prev.title}</Link>}</div>
          <div style={{ textAlign: "end" }}>{adj.next && <Link href={url.href(`/read/${adj.next.slug}`)}>{adj.next.title} →</Link>}</div>
        </nav>)}

      <Comments postId={item.id} accent={theme.accent} open={item.comment_status === "open"}/>
      {inspector && <LiveInspector data={inspector} />}
    </article>);
}
