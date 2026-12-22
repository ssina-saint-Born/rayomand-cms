// Scope vocabulary for MCP agent tokens. A scope is `resource:action` where
// action is read, write, admin or the `*` wildcard. `resource:*` grants every
// action on that resource and the bare `*` scope grants everything.

export interface ScopeDefinition {
    scope: string;
    title: string;
    title_fa: string;
    description: string;
}

export const MCP_SCOPE_CATALOG: ScopeDefinition[] = [
    { scope: "system:read", title: "System", title_fa: "سیستم", description: "Health, version and identity of the CMS." },
    { scope: "content:read", title: "Read content", title_fa: "خواندن محتوا", description: "List and read posts, pages and content items." },
    { scope: "content:write", title: "Manage content", title_fa: "مدیریت محتوا", description: "Create, update, publish and delete posts, pages and items." },
    { scope: "media:read", title: "Read media", title_fa: "خواندن رسانه", description: "List media and image optimization status." },
    { scope: "media:write", title: "Manage media", title_fa: "مدیریت رسانه", description: "Upload, update and delete media." },
    { scope: "commerce:read", title: "Read commerce", title_fa: "خواندن فروشگاه", description: "Products, orders, customers, coupons and reports." },
    { scope: "commerce:write", title: "Manage commerce", title_fa: "مدیریت فروشگاه", description: "Create and update products, orders and customers." },
    { scope: "assembly:read", title: "Read community", title_fa: "خواندن انجمن", description: "Forums, topics, replies and members." },
    { scope: "assembly:write", title: "Manage community", title_fa: "مدیریت انجمن", description: "Create forums and topics, reply, moderate." },
    { scope: "learning:read", title: "Read learning", title_fa: "خواندن آموزش", description: "Courses, sections, lessons and enrollments." },
    { scope: "learning:write", title: "Manage learning", title_fa: "مدیریت آموزش", description: "Create and publish courses and curriculum." },
    { scope: "discovery:read", title: "Read search intelligence", title_fa: "خواندن سئو", description: "Redirects, plans, analysis, sitemap and schema." },
    { scope: "discovery:write", title: "Manage search intelligence", title_fa: "مدیریت سئو", description: "Create redirects, plans and settings." },
    { scope: "mail:read", title: "Read mail", title_fa: "خواندن میل", description: "Mailboxes, messages and settings." },
    { scope: "mail:write", title: "Manage mail", title_fa: "مدیریت میل", description: "Send and move messages, change mail settings." },
    { scope: "sms:write", title: "Send SMS", title_fa: "ارسال پیامک", description: "Send SMS through configured gateways." },
    { scope: "sms:otp", title: "SMS Hub OTP", title_fa: "کد تایید پیامکی", description: "Request and verify SMS Hub OTP challenges." },
    { scope: "sms:notify", title: "SMS notifications", title_fa: "اطلاعیه‌های پیامکی", description: "Send transactional SMS notifications through the SMS Hub." },
    { scope: "users:read", title: "Read users", title_fa: "خواندن کاربران", description: "List and read user accounts." },
    { scope: "users:write", title: "Manage users", title_fa: "مدیریت کاربران", description: "Create, update and delete users." },
    { scope: "settings:read", title: "Read settings", title_fa: "خواندن تنظیمات", description: "Site settings, languages and appearance." },
    { scope: "settings:write", title: "Manage settings", title_fa: "مدیریت تنظیمات", description: "Update site settings and configuration." },
    { scope: "*", title: "Full control", title_fa: "کنترل کامل", description: "Every resource and action. Use with care." },
];

export const MCP_DEFAULT_SCOPES = ["content:read", "content:write", "media:read", "system:read"];

const SCOPE_PATTERN = /^(\*|[a-z][a-z0-9_]*(\*|:(\*|[a-z][a-z0-9_]*))?)$/;

export function isValidScope(value: string): boolean {
    return SCOPE_PATTERN.test(value);
}

export function normalizeScopes(value: unknown): string[] {
    const raw = Array.isArray(value)
        ? value
        : typeof value === "string" ? value.split(/[\s,]+/) : [];
    const cleaned = raw.map((item) => String(item ?? "").trim().toLowerCase()).filter((item) => item && isValidScope(item));
    return Array.from(new Set(cleaned));
}

/** True when `granted` authorizes `required`, honouring `resource:*` and `*`. */
export function scopeAllows(granted: string[], required: string): boolean {
    if (!required) return true;
    const list = Array.isArray(granted) ? granted : [];
    if (list.includes("*") || list.includes(required)) return true;
    const [resource] = required.split(":");
    if (resource && list.includes(`${resource}:*`)) return true;
    return false;
}