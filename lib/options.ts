import { getDb } from "./db";
import { recordSecurityEvent } from "./security/audit-log";
import { currentUser } from "./auth";
export async function getOption(name: string, fallback = ""): Promise<string> {
    const row = (await getDb().one("SELECT value FROM options WHERE name=$1", name)) as {
        value: string;
    } | undefined;
    return row ? row.value : fallback;
}
export async function setOption(name: string, value: string | number): Promise<void> {
    (await getDb().execute("INSERT INTO options (name,value) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value", name, String(value)));
    // Priority 7 — every configuration write is recorded. The value itself is
    // not: only the key that changed, so secrets stay out of the log.
    let actor = null;
    try {
        actor = await currentUser();
    } catch { /* called outside a request scope, e.g. a setup script */ }
    await recordSecurityEvent({
        event: "settings.changed",
        actorUserId: actor?.id ?? null,
        actorUsername: actor?.username ?? "",
        targetType: "option",
        targetId: name,
        detail: { name },
    });
}
export async function deleteOption(name: string): Promise<void> {
    (await getDb().execute("DELETE FROM options WHERE name=$1", name));
    // Every configuration deletion is recorded the same way as a write: the
    // key only, never the value, so secrets stay out of the log.
    let actor = null;
    try {
        actor = await currentUser();
    } catch { /* called outside a request scope, e.g. a setup script */ }
    await recordSecurityEvent({
        event: "settings.changed",
        actorUserId: actor?.id ?? null,
        actorUsername: actor?.username ?? "",
        targetType: "option",
        targetId: name,
        detail: { name, action: "delete" },
    });
}
export async function getAllOptions(): Promise<Record<string, string>> {
    let rows: { name: string; value: string }[];
    try {
        rows = (await getDb().many("SELECT name,value FROM options")) as {
            name: string;
            value: string;
        }[];
    }
    catch (error) {
        // `next build` collects page metadata before the database container
        // exists in Docker/Coolify. Only in that phase fall back to defaults;
        // at runtime a database failure must still surface.
        if (process.env.NEXT_PHASE !== "phase-production-build")
            throw error;
        return {};
    }
    const out: Record<string, string> = {};
    for (const r of rows)
        out[r.name] = r.value;
    return out;
}
export interface SiteSettings {
    site_title: string;
    tagline: string;
    admin_email: string;
    theme: string;
    permalink_structure: string;
    posts_per_page: number;
    default_comment_status: string;
    comment_moderation: boolean;
    date_format: string;
    time_format: string;
    timezone: string;
    show_on_front: string;
    page_on_front: string;
    page_for_posts: string;
    blog_public: boolean;
    users_can_register: boolean;
    default_role: string;
    site_icon: string;
    default_category: string;
    default_post_format: string;
    privacy_page_id: string;
    // SEO / technical metadata
    site_url: string;
    default_og_image: string;
    twitter_site: string;
    organization_name: string;
    organization_logo: string;
    social_profiles: string;
    search_verification_google: string;
    search_verification_bing: string;
    seo_title_separator: string;
    // Language routing: 0 = content language, 1 = directory (/fa/…).
    // Values 2/3 are retained for stored-setting compatibility.
    default_language: string;
    force_lang: number;
    hide_default: boolean;
    browser_detect: boolean;
    media_support: boolean;
    sync_post_meta: boolean;
}
export async function getSettings(): Promise<SiteSettings> {
    const o = (await getAllOptions());
    return {
        site_title: o.site_title || "Rayomand CMS",
        tagline: o.tagline || "",
        admin_email: o.admin_email || "",
        theme: o.theme || "meadow",
        permalink_structure: "/read/{slug}",
        posts_per_page: parseInt(o.posts_per_page || "10", 10),
        default_comment_status: o.default_comment_status || "open",
        comment_moderation: o.comment_moderation === "1",
        date_format: o.date_format || "F j, Y",
        time_format: o.time_format || "g:i a",
        timezone: o.timezone || "UTC",
        show_on_front: o.show_on_front || "posts",
        page_on_front: o.page_on_front || "",
        page_for_posts: o.page_for_posts || "",
        blog_public: o.blog_public !== "0",
        users_can_register: o.users_can_register === "1",
        default_role: o.default_role || "subscriber",
        site_icon: o.site_icon || "",
        default_category: o.default_category || "",
        default_post_format: o.default_post_format || "standard",
        privacy_page_id: o.privacy_page_id || "",
        site_url: o.site_url || "",
        default_og_image: o.default_og_image || "",
        twitter_site: o.twitter_site || "",
        organization_name: o.organization_name || "",
        organization_logo: o.organization_logo || "",
        social_profiles: o.social_profiles || "",
        search_verification_google: o.search_verification_google || "",
        search_verification_bing: o.search_verification_bing || "",
        seo_title_separator: o.seo_title_separator || "·",
        default_language: o.default_language || "en",
        force_lang: parseInt(o.force_lang || "1", 10),
        hide_default: o.hide_default !== "0",
        browser_detect: o.browser_detect === "1",
        media_support: o.media_support === "1",
        sync_post_meta: o.sync_post_meta !== "0",
    };
}
