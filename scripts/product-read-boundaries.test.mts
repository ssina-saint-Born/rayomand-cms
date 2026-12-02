import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

import { canAccessEntity, canViewEntity, parseAccessRules } from "../lib/modeling/access";
import { resolveBundleEntityType } from "../lib/modeling/entityTypes";
import type { ShopProduct } from "../lib/shop/products";
import type { User } from "../lib/types";

const nativeRequire = createRequire(import.meta.url);

function source(path: string): string {
    return readFileSync(new URL(path, import.meta.url), "utf8");
}

// Execute the real TypeScript modules without Next.js or a database. Only
// storage, authentication, and unrelated services are replaced.
function loadModule(path: string, mocks: Record<string, unknown>): any {
    const filename = fileURLToPath(new URL(path, import.meta.url));
    const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
            jsx: ts.JsxEmit.ReactJSX,
        },
        fileName: filename,
    }).outputText;
    const module = { exports: {} as any };
    const localRequire = (id: string) => {
        if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
        if (id.startsWith("node:") || id === "react/jsx-runtime") return nativeRequire(id);
        throw new Error(`Unmocked import ${id} in ${path}`);
    };
    new Function("require", "module", "exports", "__filename", "__dirname", compiled)(
        localRequire, module, module.exports, filename, filename.slice(0, filename.lastIndexOf("/")),
    );
    return module.exports;
}

function user(id = 2, role: User["role"] = "subscriber"): User {
    return {
        id, role, username: `user-${id}`, email: `user-${id}@example.test`,
        display_name: `User ${id}`, bio: "", created_at: "2026-01-01T00:00:00.000Z",
    };
}

function product(id: number, patch: Partial<ShopProduct> = {}): ShopProduct {
    return {
        id, type: "simple", parent_id: 0, name: `Product ${id}`, slug: `product-${id}`,
        description: "Description", short_description: "Short description", status: "publish", sku: `sku-${id}`,
        regular_price: 0, sale_price: null, price: 0, stock_status: "instock", stock_quantity: null,
        manage_stock: 0, virtual: 1, downloadable: 1, featured: 0, catalog_visibility: "visible",
        weight: "0", length: "", width: "", height: "", shipping_class: "", tax_class: "",
        images: [], attributes: [], default_attributes: [], children: [],
        files: [{ name: "file.txt", file: "/files/file.txt" }], download_limit: 0, download_expiry: 0,
        tax_status: "none", rating_count: 0, average_rating: 0, total_sales: 0,
        created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
        ...patch,
    } as ShopProduct;
}

function context(id: number, access: unknown = {}, ownerUserId: number | null = null, bundleMismatch = false): any {
    return {
        entityTable: "products", entityId: id, contentTypeId: access === undefined ? null : 1,
        contentType: access === undefined ? null : { id: 1, access }, row: { id },
        ownerUserId, bundleMismatch,
    };
}

function accessMock(contexts: Map<number, any>): any {
    return {
        canAccessEntity,
        canViewEntity,
        getEntityAccessContext: async (_table: string, id: number) => contexts.get(id) || context(id),
    };
}

function apiMock(): any {
    return {
        ok: (data: unknown, status = 200) => Response.json(data, { status }),
        fail: (message: string, status = 400) => Response.json({ error: message, code: status }, { status }),
        readBody: async (req: Request) => req.json(),
        num: (value: string | null) => value === null || value === "" ? undefined : Number.parseInt(value, 10),
    };
}

function request(method: string, body?: unknown, url = "https://shop.example.test/api"): Request {
    return new Request(url, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

test("canViewEntity keeps legacy public reads but rejects restricted, malformed, and mismatched bundles", () => {
    const author = user(1, "author");
    const subscriber = user(2, "subscriber");
    const editor = user(3, "editor");
    assert.equal(canViewEntity(null, context(1, undefined)), true);
    assert.equal(canViewEntity(null, context(1, {})), true);
    assert.equal(canViewEntity(null, context(1, { view_roles: ["author"] })), false);
    assert.equal(canViewEntity(subscriber, context(1, { view_roles: ["subscriber"] }, 1)), true);
    assert.equal(canViewEntity(subscriber, context(1, { view_roles: ["author"] }, 1)), false);
    assert.equal(canViewEntity(author, context(1, { owner_view: true }, 1)), true);
    assert.equal(canViewEntity(subscriber, context(1, "{bad")), false);
    assert.equal(canViewEntity(editor, context(1, { view_roles: "author" })), false);
    assert.equal(canViewEntity(editor, context(1, {}, null, true)), false);
});

test("collection metadata and page share viewer-aware published root authorization without leaking hidden products", async () => {
    const cases = [
        { label: "legacy anonymous", viewer: null, status: "publish", access: {}, mismatch: false, visible: true },
        { label: "allowed authenticated", viewer: user(), status: "publish", access: { view_roles: ["subscriber"] }, mismatch: false, visible: true },
        { label: "restricted anonymous", viewer: null, status: "publish", access: { view_roles: ["author"] }, mismatch: false, visible: false },
        { label: "restricted authenticated", viewer: user(2, "customer"), status: "publish", access: { view_roles: ["author"] }, mismatch: false, visible: false },
        { label: "malformed manager ACL", viewer: user(3, "editor"), status: "publish", access: "{bad", mismatch: false, visible: false },
        { label: "mismatched manager bundle", viewer: user(3, "editor"), status: "publish", access: {}, mismatch: true, visible: false },
        { label: "draft", viewer: user(), status: "draft", access: { view_roles: ["subscriber"] }, mismatch: false, visible: false },
    ];
    for (const entry of cases) {
        const p = product(10, { name: `Secret ${entry.label}`, status: entry.status });
        const hydrationViewers: Array<User | null | undefined> = [];
        const page = loadModule("../app/(shop)/collection/items/[slug]/page.tsx", {
            "@/components/shop/ProductDetail": () => null,
            "@/components/seo/JsonLd": () => null,
            "@/lib/shop/products": { getProduct: async (_slug: string, viewer: User | null) => { hydrationViewers.push(viewer); return p; } },
            "@/lib/options": { getSettings: async () => ({ site_title: "Store", currency: "USD" }) },
            "@/lib/slug": { decodeSlug: (slug: string) => slug },
            "@/lib/seo": {
                resolveOrigin: async () => "https://shop.example.test",
                buildMetadata: (input: any) => ({ title: input.title, description: input.description }),
                productJsonLd: (input: any) => ({ "@type": "Product", name: input.name }),
                breadcrumbJsonLd: (_origin: string, items: Array<{ name: string }>) => ({ "@type": "BreadcrumbList", items }),
            },
            "@/lib/format": { truncate: (value: string) => value },
            "@/lib/blocks": { blocksToPlainText: () => "" },
            "@/lib/auth": { currentUser: async () => entry.viewer },
            "@/lib/modeling/access": accessMock(new Map([[10, context(10, entry.access, null, entry.mismatch)]])),
        });
        const metadata = await page.generateMetadata({ params: { slug: p.slug } });
        const rendered = JSON.stringify(await page.default({ params: { slug: p.slug } }));
        assert.deepEqual(hydrationViewers, [entry.viewer, entry.viewer], entry.label);
        if (entry.visible) {
            assert.equal(metadata.title, p.name, entry.label);
            assert.match(rendered, new RegExp(p.name), entry.label);
        } else {
            assert.equal(metadata.title, "Product not found", entry.label);
            assert.deepEqual(metadata.robots, { index: false, follow: false }, entry.label);
            assert.doesNotMatch(rendered, new RegExp(p.name), entry.label);
            assert.doesNotMatch(JSON.stringify(metadata), new RegExp(p.name), entry.label);
        }
    }
});

test("storefront product listing resolves anonymous and authenticated viewers and keeps publish filtering", async () => {
    for (const viewer of [null, user()]) {
        const calls: any[] = [];
        const route = loadModule("../app/api/storefront/products/route.ts", {
            "@/lib/api": apiMock(),
            "@/lib/auth": { currentUser: async () => viewer },
            "@/lib/shop/products": { listProducts: async (query: any) => { calls.push(query); return { items: [], total: 0, pages: 1 }; } },
        });
        const response = await route.GET(request("GET", undefined, "https://shop.example.test/api/storefront/products?search=book"));
        assert.equal(response.status, 200);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].viewer, viewer);
        assert.equal(calls[0].status, "publish");
        assert.equal(calls[0].visibility, true);
        assert.equal(calls[0].search, "book");
    }
});

test("reviews authorize a published root before addReview for guests and signed-in users", async () => {
    const cases = [
        { viewer: null, status: "publish", access: { view_roles: ["author"] }, expected: 404, added: false },
        { viewer: user(2, "customer"), status: "publish", access: { view_roles: ["author"] }, expected: 404, added: false },
        { viewer: user(), status: "draft", access: { view_roles: ["subscriber"] }, expected: 404, added: false },
        { viewer: null, status: "publish", access: {}, expected: 201, added: true },
        { viewer: user(), status: "publish", access: { view_roles: ["subscriber"] }, expected: 201, added: true },
    ];
    for (const entry of cases) {
        const events: string[] = [];
        const lookups: Array<User | null | undefined> = [];
        const reviews: any[] = [];
        const route = loadModule("../app/api/storefront/reviews/route.ts", {
            "@/lib/api": apiMock(),
            "@/lib/auth": { currentUser: async () => { events.push("user"); return entry.viewer; } },
            "@/lib/shop/people": { addReview: async (input: any) => { events.push("add"); reviews.push(input); return { id: 1 }; } },
            "@/lib/shop/core": { getShopSettings: async () => ({ enable_reviews: true, review_rating_required: true }) },
            "@/lib/shop/products": { getProduct: async (_id: number, viewer: User | null) => { events.push("product"); lookups.push(viewer); return product(10, { status: entry.status }); } },
            "@/lib/modeling/access": accessMock(new Map([[10, context(10, entry.access)]])),
        });
        const response = await route.POST(request("POST", { product_id: 10, rating: 5, content: "Good", author_name: "Guest", author_email: "guest@example.test" }));
        assert.equal(response.status, entry.expected);
        assert.deepEqual(lookups, [entry.viewer]);
        assert.deepEqual(events.slice(0, 2), ["user", "product"]);
        assert.equal(reviews.length, entry.added ? 1 : 0);
        if (entry.added) assert.equal(reviews[0].productId, 10);
    }
});

test("newsletter groups and subscriptions check the published root before exposing settings or saving contacts", async () => {
    for (const kind of ["groups", "subscribe"] as const) {
        for (const entry of [
            { viewer: null, status: "publish", access: { view_roles: ["author"] }, expected: 404, called: false },
            { viewer: user(2, "customer"), status: "publish", access: { view_roles: ["author"] }, expected: 404, called: false },
            { viewer: user(), status: "draft", access: { view_roles: ["subscriber"] }, expected: 404, called: false },
            { viewer: null, status: "publish", access: {}, expected: 200, called: true },
            { viewer: user(), status: "publish", access: { view_roles: ["subscriber"] }, expected: 200, called: true },
        ]) {
            const events: string[] = [];
            const lookups: Array<User | null | undefined> = [];
            const downstream: any[] = [];
            const common = {
                "@/lib/api": apiMock(),
                "@/lib/auth": { currentUser: async () => { events.push("user"); return entry.viewer; } },
                "@/lib/shop/products": { getProduct: async (_id: number, viewer: User | null) => { events.push("product"); lookups.push(viewer); return product(10, { status: entry.status }); } },
                "@/lib/modeling/access": accessMock(new Map([[10, context(10, entry.access)]])),
            };
            const route = kind === "groups"
                ? loadModule("../app/api/storefront/newsletter/groups/route.ts", {
                    ...common,
                    "@/lib/shop/sms": {
                        getSmsSettings: async () => ({ enable_notif_sms_main: 1 }),
                        maybeBool: (value: unknown) => !!Number(value),
                        modifyMobile: (value: string) => value,
                        productSmsSetting: async (_settings: any, key: string) => key === "notif_title" ? "Updates" : key.startsWith("notif_only_loggedin") ? "0" : "no",
                    },
                    "@/lib/shop/sms-newsletter": { smsGroups: async () => { downstream.push("groups"); return { _in: "Back in stock" }; } },
                    "@/lib/shop/people": { getCustomerProfile: async () => ({ billing: { phone: "09120000000" } }) },
                })
                : loadModule("../app/api/storefront/newsletter/subscribe/route.ts", {
                    ...common,
                    "@/lib/shop/sms-newsletter": { subscribeNewsletter: async (input: any) => { downstream.push(input); return { ok: true, status: 200, message: "Saved" }; } },
                });
            const response = kind === "groups"
                ? await route.GET(request("GET", undefined, "https://shop.example.test/api/storefront/newsletter/groups?product_id=10"))
                : await route.POST(request("POST", { product_id: 10, sms_mobile: "09120000000", groups: ["_in"] }));
            assert.equal(response.status, entry.expected, `${kind}: ${JSON.stringify(entry)}`);
            assert.deepEqual(lookups, [entry.viewer]);
            assert.deepEqual(events.slice(0, 2), ["user", "product"]);
            assert.equal(downstream.length, entry.called ? 1 : 0);
            if (kind === "subscribe" && entry.called) assert.equal(downstream[0].loggedIn, !!entry.viewer);
        }
    }
    assert.match(source("../lib/shop/sms-newsletter.ts"), /if \(loggedInOnly && !input\.loggedIn\)[\s\S]*?status: 403/);
});

test("manual variation SMS resolves the parent with the editor viewer and rejects a mismatched parent bundle", async () => {
    for (const mismatch of [true, false]) {
        const editor = user(3, "editor");
        const lookups: Array<[number, User | null | undefined]> = [];
        const downstream: string[] = [];
        const route = loadModule("../app/api/commerce/products/[id]/sms/route.ts", {
            "@/lib/api": { ...apiMock(), auth: async () => ({ user: editor }) },
            "@/lib/shop/sms-newsletter": {
                getProductSmsTab: async () => ({}), saveProductSmsTab: async () => ({}), smsGroups: async () => ({}),
                contactsMobile: async () => { downstream.push("contacts"); return ["09120000000"]; },
            },
            "@/lib/shop/sms": { getSmsSettings: async () => ({}) },
            "@/lib/shop/sms-gateways-registry": { sendSms: async () => { downstream.push("send"); return true; } },
            "@/lib/shop/sms-tags": { replaceProductTags: async (_text: string, _variation: any, parent: any) => { downstream.push(`parent:${parent.id}`); return "Message"; } },
            "@/lib/shop/sms-events": { SM_EVENTS: { NEWS_CUSTOM: "custom" } },
            "@/lib/shop/products": { getProduct: async (id: number, viewer: User | null) => {
                lookups.push([id, viewer]);
                return id === 20 ? product(20, { type: "variation", parent_id: 10 }) : product(10, { type: "variable" });
            } },
            "@/lib/modeling/access": accessMock(new Map([[20, context(20)], [10, context(10, {}, null, mismatch)]])),
        });
        const response = await route.POST(request("POST", { group: "_custom", message: "Hello" }), { params: { id: "20" } });
        assert.equal(response.status, mismatch ? 404 : 200);
        assert.deepEqual(lookups, [[20, editor], [10, editor]]);
        if (mismatch) {
            assert.deepEqual(downstream, []);
        } else {
            assert.ok(downstream.includes("parent:10"));
            assert.ok(downstream.includes("send"));
        }
    }
});

function downloadRouteHarness(options: {
    viewer: User | null;
    products: Map<number, ShopProduct>;
    contexts: Map<number, any>;
    targetOffered?: boolean;
    parentOffered?: boolean;
    requireLogin?: boolean;
    limitAllowed?: boolean;
}): any {
    const lookups: Array<[number, User | null | undefined]> = [];
    const offers: number[] = [];
    const tokens: any[] = [];
    const tracked: any[] = [];
    const events: string[] = [];
    const db = {
        one: async () => ({}),
        execute: async () => ({ id: 1 }),
    };
    const route = loadModule("../app/api/downloads/download/route.ts", {
        "@/lib/api": apiMock(),
        "@/lib/i18n-server": { getTranslator: () => (message: string) => message },
        "@/lib/db": { getDb: () => db, withTransaction: async (callback: () => Promise<unknown>) => callback() },
        "@/lib/auth": { currentUser: async () => { events.push("user"); return options.viewer; } },
        "@/lib/shop/core": {
            getShopSettings: async () => ({ enable_downloads: true }),
            getDownloadsSettings: async () => ({ download_limits_active: false }),
        },
        "@/lib/shop/products": { getProduct: async (id: number, viewer: User | null) => { events.push("product"); lookups.push([id, viewer]); return options.products.get(id) || null; } },
        "@/lib/modeling/access": accessMock(options.contexts),
        "@/lib/shop/downloads": {
            captureEmail: async () => ({ ok: true }), captureRequired: () => false,
            checkLimit: async () => ({ allowed: options.limitAllowed ?? true, error: "Limit reached" }),
            createToken: async (...args: any[]) => { tokens.push(args); return "download-token"; },
            downloadOverridesFor: () => ({}), isFreeDownloadOffer: () => true,
            offerState: async (p: ShopProduct) => {
                offers.push(p.id);
                const parent = p.type === "variation";
                return {
                    offered: parent ? options.parentOffered ?? true : options.targetOffered ?? true,
                    requireLogin: !!options.requireLogin, loginMessage: "Log in", capture: false,
                    limit: { allowed: true }, limitText: "", owned: false, count: 0, countText: "",
                };
            },
            sendDownloadLinkEmail: async () => "https://shop.example.test/files/access?token=download-token",
            trackDownload: async (...args: any[]) => { tracked.push(args); },
        },
    });
    return { route, lookups, offers, tokens, tracked, events };
}

test("download issuance checks product, variation, and variable-parent ACLs before offerState or token creation", async () => {
    const viewer = user();
    const products = new Map([
        [10, product(10, { type: "variable" })],
        [20, product(20, { type: "variation", parent_id: 10 })],
    ]);
    const cases = [
        { name: "restricted root", body: { product_id: 10 }, contexts: new Map([[10, context(10, { view_roles: ["author"] })]]), status: 404 },
        { name: "restricted parent", body: { product_id: 10, variation_id: 20 }, contexts: new Map([[10, context(10, {}, null, true)], [20, context(20)]]), status: 404 },
        { name: "restricted variation", body: { product_id: 10, variation_id: 20 }, contexts: new Map([[10, context(10)], [20, context(20, { view_roles: ["author"] })]]), status: 404 },
        { name: "direct variation cannot bypass parent", body: { product_id: 20 }, contexts: new Map([[10, context(10, {}, null, true)], [20, context(20)]]), status: 404 },
        { name: "allowed variation", body: { product_id: 10, variation_id: 20 }, contexts: new Map([[10, context(10)], [20, context(20)]]), status: 200 },
    ];
    for (const entry of cases) {
        const harness = downloadRouteHarness({ viewer, products, contexts: entry.contexts });
        const response = await harness.route.POST(request("POST", entry.body));
        assert.equal(response.status, entry.status, entry.name);
        assert.equal(harness.events[0], "user", entry.name);
        assert.ok(harness.lookups.every(([, seen]) => seen === viewer), entry.name);
        if (entry.status !== 200) {
            assert.deepEqual(harness.offers, [], entry.name);
            assert.deepEqual(harness.tokens, [], entry.name);
            assert.deepEqual(harness.tracked, [], entry.name);
        } else {
            assert.deepEqual(harness.offers, [20, 10]);
            assert.equal(harness.tokens.length, 1);
            assert.equal(harness.tokens[0][0].id, 20);
            assert.equal(harness.tracked[0][0].id, 10);
            assert.equal(harness.tracked[0][5], 20);
        }
    }

    const draftProducts = new Map(products);
    draftProducts.set(20, product(20, { type: "variation", parent_id: 10, status: "draft" }));
    const draft = downloadRouteHarness({ viewer, products: draftProducts, contexts: new Map([[10, context(10)], [20, context(20)]]) });
    assert.equal((await draft.route.POST(request("POST", { product_id: 10, variation_id: 20 }))).status, 404);
    assert.deepEqual(draft.offers, []);

    for (const options of [{ targetOffered: false }, { parentOffered: false }, { requireLogin: true }, { limitAllowed: false }]) {
        const denied = downloadRouteHarness({ viewer, products, contexts: new Map([[10, context(10)], [20, context(20)]]), ...options });
        const response = await denied.route.POST(request("POST", { product_id: 10, variation_id: 20 }));
        assert.equal(response.status, options.requireLogin || options.limitAllowed === false ? 403 : 400);
        assert.deepEqual(denied.tokens, []);
        assert.deepEqual(denied.tracked, []);
    }
});

function cartHarness(rows: any[], products: Map<number, ShopProduct>, contexts: Map<number, any>): any {
    const lookups: Array<[number, User | null | undefined]> = [];
    const writes: any[][] = [];
    const db = {
        many: async (sql: string) => sql.includes("FROM cart_items") ? rows : [],
        one: async () => null,
        execute: async (...args: any[]) => { writes.push(args); return { id: 1 }; },
    };
    const cart = loadModule("../lib/shop/cart.ts", {
        "../db": { getDb: () => db, now: () => "2026-01-01T00:00:00.000Z", withTransaction: async (callback: () => Promise<unknown>) => callback() },
        "./core": {
            getShopSettings: async () => ({ enable_coupons: false, shipping_free_min: 0, calc_taxes: false, prices_include_tax: 0 }),
            parseJson: (value: unknown, fallback: unknown) => { try { return value ? JSON.parse(String(value)) : fallback; } catch { return fallback; } },
            round2: (value: number) => Math.round((value + Number.EPSILON) * 100) / 100,
        },
        "./products": { getProduct: async (id: number, viewer: User | null) => { lookups.push([id, viewer]); return products.get(id) || null; } },
        "./shipping": { availableShippingRates: async () => [] },
        "./tax": { computeTaxFor: () => ({ tax: 0, lines: [] }), listTaxRates: async () => [], matchingTaxRates: async () => [] },
        "../modeling/access": accessMock(contexts),
    });
    return { cart, lookups, writes };
}

function cartRow(productId: number, variationId = 0, quantity = 1): any {
    return { cart_key: "cart", product_id: productId, variation_id: variationId, quantity };
}

test("cart hydration filters mixed inaccessible, unpublished, missing, and malformed lines without losing readable items", async () => {
    const viewer = user();
    const products = new Map<number, ShopProduct>([
        [1, product(1)], [2, product(2)], [3, product(3, { status: "draft" })],
        [10, product(10, { type: "variable" })], [20, product(20, { type: "variation", parent_id: 10, attributes: [{ option: "PDF" }] })],
        [11, product(11, { type: "variable" })], [21, product(21, { type: "variation", parent_id: 11 })],
        [12, product(12, { type: "variable" })], [22, product(22, { type: "variation", parent_id: 12 })],
        [13, product(13, { type: "variable" })], [23, product(23, { type: "variation", parent_id: 13, status: "draft" })],
        [14, product(14, { type: "variable" })], [24, product(24, { type: "variation", parent_id: 999 })],
        [15, product(15, { type: "variable", status: "draft" })], [25, product(25, { type: "variation", parent_id: 15 })],
    ]);
    const contexts = new Map([
        [2, context(2, { view_roles: ["author"] })], [11, context(11, {}, null, true)],
        [22, context(22, { view_roles: ["author"] })],
    ]);
    const rows = [
        cartRow(1), cartRow(2), cartRow(3), cartRow(4), cartRow(10, 20), cartRow(11, 21),
        cartRow(12, 22), cartRow(13, 23), cartRow(14, 24), cartRow(20), cartRow(15, 25),
    ];
    const harness = cartHarness(rows, products, contexts);
    const lines = await harness.cart.cartLines("cart", viewer);
    assert.deepEqual(lines.map((line: any) => [line.product_id, line.variation_id]), [[1, 0], [10, 20]]);
    assert.equal(lines[1].product.name, "Product 10 — PDF");
    assert.ok(harness.lookups.every(([, seen]) => seen === viewer));
    assert.deepEqual(harness.writes, []);

    const hydrated = cartHarness(rows, products, contexts);
    const cart = await hydrated.cart.getCart("cart", undefined, viewer);
    assert.deepEqual(cart.items.map((line: any) => line.product_id), [1, 10]);
    assert.equal(cart.count, 2);
    assert.equal(cart.totals.subtotal, 0);
    assert.ok(hydrated.lookups.every(([, seen]) => seen === viewer));
});

test("cart add and quantity updates enforce published root ACLs on simple products, variations, and variable parents", async () => {
    const viewer = user();
    const products = new Map<number, ShopProduct>([
        [1, product(1)], [2, product(2)], [3, product(3, { status: "draft" })],
        [10, product(10, { type: "variable" })], [20, product(20, { type: "variation", parent_id: 10 })],
        [11, product(11, { type: "variable" })], [21, product(21, { type: "variation", parent_id: 11 })],
        [12, product(12, { type: "variable" })], [22, product(22, { type: "variation", parent_id: 12 })],
        [13, product(13, { type: "variable" })], [23, product(23, { type: "variation", parent_id: 999 })],
    ]);
    const contexts = new Map([
        [2, context(2, { view_roles: ["author"] })], [11, context(11, {}, null, true)],
        [22, context(22, { view_roles: ["author"] })],
    ]);
    const harness = cartHarness([], products, contexts);
    const { cart, writes } = harness;

    await cart.addToCart("cart", 1, 1, 0, viewer);
    assert.match(writes[0][0], /INSERT INTO cart_items/);
    await cart.addToCart("cart", 10, 1, 20, viewer);
    assert.match(writes[1][0], /INSERT INTO cart_items/);
    await assert.rejects(() => cart.addToCart("cart", 2, 1, 0, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 403);
    await assert.rejects(() => cart.addToCart("cart", 3, 1, 0, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 404);
    await assert.rejects(() => cart.addToCart("cart", 11, 1, 21, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 403);
    await assert.rejects(() => cart.addToCart("cart", 12, 1, 22, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 403);
    await assert.rejects(() => cart.addToCart("cart", 20, 1, 0, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 400);
    await assert.rejects(() => cart.addToCart("cart", 13, 1, 23, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 400);
    assert.equal(writes.length, 2);

    await cart.setCartQuantity("cart", 1, 0, 3, viewer);
    assert.match(writes[2][0], /UPDATE cart_items/);
    await cart.setCartQuantity("cart", 10, 20, 2, viewer);
    assert.match(writes[3][0], /UPDATE cart_items/);
    await assert.rejects(() => cart.setCartQuantity("cart", 2, 0, 2, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 403);
    await assert.rejects(() => cart.setCartQuantity("cart", 3, 0, 2, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 404);
    await assert.rejects(() => cart.setCartQuantity("cart", 11, 21, 2, viewer), (error: any) => error instanceof cart.CartProductError && error.status === 403);
    assert.equal(writes.length, 4);
    assert.ok(harness.lookups.every(([, seen]) => seen === viewer));

    await cart.setCartQuantity("cart", 2, 0, 0, viewer);
    assert.match(writes[4][0], /DELETE FROM cart_items/);
});

test("cart HTTP handlers pass the resolved viewer and return 403/404 for ACL and concealed product failures", async () => {
    const viewer = user();
    const calls: any[][] = [];
    class CartProductError extends Error { constructor(message: string, readonly status: number) { super(message); } }
    const route = loadModule("../app/api/storefront/cart/route.ts", {
        "@/lib/api": apiMock(),
        "@/lib/auth": { currentUser: async () => viewer },
        "@/lib/shop/cartKey": { cartKey: () => "cart" },
        "@/lib/shop/cart": {
            CartProductError,
            getCart: async (...args: any[]) => { calls.push(["get", ...args]); return { items: [] }; },
            addToCart: async (...args: any[]) => { calls.push(["add", ...args]); },
            setCartQuantity: async (...args: any[]) => { calls.push(["set", ...args]); },
            clearCart: async () => undefined, removeFromCart: async () => undefined,
        },
    });
    assert.equal((await route.GET(request("GET"))).status, 200);
    assert.equal(calls[0][3], viewer);
    assert.equal((await route.POST(request("POST", { product_id: 1, quantity: 1 }))).status, 200);
    assert.equal(calls[1][5], viewer);
    assert.equal(calls[2][3], viewer);
    assert.equal((await route.PATCH(request("PATCH", { product_id: 1, variation_id: 0, quantity: 2 }))).status, 200);
    assert.equal(calls[3][5], viewer);
    assert.equal(calls[4][3], viewer);

    const forbidden = loadModule("../app/api/storefront/cart/route.ts", {
        "@/lib/api": apiMock(), "@/lib/auth": { currentUser: async () => viewer }, "@/lib/shop/cartKey": { cartKey: () => "cart" },
        "@/lib/shop/cart": {
            CartProductError,
            addToCart: async () => { throw new CartProductError("Forbidden", 403); },
            setCartQuantity: async () => { throw new CartProductError("Product not found.", 404); },
        },
    });
    assert.equal((await forbidden.POST(request("POST", { product_id: 2 }))).status, 403);
    assert.equal((await forbidden.PATCH(request("PATCH", { product_id: 3, quantity: 1 }))).status, 404);
});

test("coupon and shipping routes use viewer-filtered lines, and checkout/order revalidation keeps the effective user", async () => {
    const viewer = user();
    const calls: any[][] = [];
    const coupon = loadModule("../app/api/storefront/cart/coupon/route.ts", {
        "@/lib/api": apiMock(), "@/lib/auth": { currentUser: async () => viewer }, "@/lib/shop/cartKey": { cartKey: () => "cart" },
        "@/lib/shop/cart": {
            cartLines: async (...args: any[]) => { calls.push(["lines", ...args]); return []; },
            getCart: async (...args: any[]) => { calls.push(["cart", ...args]); return { items: [] }; },
            setAppliedCoupon: async () => undefined,
            validateCoupon: async () => ({ ok: true, coupon: { code: "SAVE" } }),
            computeTotals: async () => ({}),
        },
    });
    assert.equal((await coupon.POST(request("POST", { code: "SAVE" }))).status, 200);
    assert.equal(calls[0][2], viewer);
    assert.equal(calls[1][3], viewer);
    assert.equal((await coupon.DELETE()).status, 200);
    assert.equal(calls[2][2], viewer);
    assert.equal(calls[3][3], viewer);

    calls.length = 0;
    const shipping = loadModule("../app/api/storefront/shipping-rates/route.ts", {
        "@/lib/api": apiMock(), "@/lib/auth": { currentUser: async () => viewer }, "@/lib/shop/cartKey": { cartKey: () => "cart" },
        "@/lib/shop/cart": {
            cartLines: async (...args: any[]) => { calls.push(["lines", ...args]); return []; },
            getCart: async (...args: any[]) => { calls.push(["cart", ...args]); return { items: [] }; },
            computeTotals: async () => ({}),
        },
    });
    assert.equal((await shipping.GET(request("GET", undefined, "https://shop.example.test/api/storefront/shipping-rates?country=IR"))).status, 200);
    assert.equal(calls[0][2], viewer);
    assert.equal(calls[1][3], viewer);

    const checkout = source("../app/api/storefront/checkout/route.ts");
    assert.match(checkout, /cartLines\(key, effectiveUser \?\? null\)/);
    assert.match(checkout, /viewer: effectiveUser \?\? null/);
    const orders = source("../lib/shop/orders.ts");
    assert.equal((orders.match(/cartLines\(input\.key, input\.viewer \?\? null\)/g) || []).length, 2);
    assert.match(orders, /FOR UPDATE/);
    assert.match(orders, /parent\?\.status !== "publish" \|\| line\.product\.status !== "publish"/);
    assert.match(orders, /input\.totals = await computeTotals\(/);
});

test("account download offers and history filter roots with the authenticated viewer while retaining historical records", async () => {
    const viewer = user();
    const products = new Map([
        [1, product(1)], [2, product(2)], [3, product(3, { status: "draft" })],
    ]);
    const historyRows = [
        { id: 1, product_id: 1, product_name: "Product 1", product_slug: "product-1" },
        { id: 2, product_id: 2, product_name: "Product 2", product_slug: "product-2" },
        { id: 3, product_id: 3, product_name: "Product 3", product_slug: "product-3" },
        { id: 4, product_id: 4, product_name: "Deleted", product_slug: "deleted" },
        { id: 5, product_id: 0, product_name: null, product_slug: null },
    ];
    const lookups: Array<[number, User | null | undefined]> = [];
    const queries: any[][] = [];
    const writes: any[][] = [];
    const db = {
        many: async (sql: string, ...params: any[]) => {
            queries.push([sql, ...params]);
            return sql.includes("FROM products") ? [...products.values()] : historyRows;
        },
        one: async (sql: string) => sql.includes("COUNT(*)") ? { c: 0 } : null,
        execute: async (...args: any[]) => { writes.push(args); return { id: 1 }; },
    };
    const downloads = loadModule("../lib/shop/downloads.ts", {
        "../db": { getDb: () => db, now: () => "2026-01-01T00:00:00.000Z", withTransaction: async (callback: () => Promise<unknown>) => callback() },
        "./core": {
            getDownloadsSettings: async () => ({ download_history_hide_purchase: false, download_limits_active: false }),
            getShopSettings: async () => ({ enable_downloads: true }), parseJson: (value: unknown, fallback: unknown) => value || fallback,
        },
        "./products": { getProduct: async (id: number, seen: User | null) => { lookups.push([id, seen]); return products.get(id) || null; }, isFreeDownloadable: (p: any) => p.downloadable && Number(p.price) <= 0 && p.status === "publish" && p.type !== "grouped" },
        "./orders": { userOwnsProduct: async () => false },
        "./people": { sendEmail: async () => undefined, subscribe: async () => undefined },
        "../modeling/access": accessMock(new Map([[2, context(2, { view_roles: ["author"] })], [4, { ...context(4), row: null }]])),
    });
    const offers = await downloads.freeDownloadsForUser(viewer);
    assert.deepEqual(offers.map((offer: any) => offer.product.id), [1]);
    assert.ok(lookups.every(([, seen]) => seen === viewer));
    const history = await downloads.downloadHistory(viewer);
    assert.deepEqual(history.map((row: any) => row.id), [1, 3]);
    assert.ok(queries.some(([, id]) => id === viewer.id));
    assert.deepEqual(writes, [], "history reads must not alter historical download rows");
});

test("account route requires authentication and passes the full user to offer/history helpers", async () => {
    for (const authenticated of [false, true]) {
        const viewer = authenticated ? user() : null;
        const calls: any[][] = [];
        const route = loadModule("../app/api/storefront/account/route.ts", {
            "@/lib/api": apiMock(), "@/lib/auth": { currentUser: async () => viewer },
            "@/lib/shop/people": { getCustomerProfile: async () => ({}), saveCustomerProfile: async () => ({}) },
            "@/lib/shop/orders": { customerOrders: async () => [] },
            "@/lib/shop/downloads": {
                freeDownloadsForUser: async (seen: User) => { calls.push(["offers", seen]); return []; },
                downloadHistory: async (seen: User) => { calls.push(["history", seen]); return []; },
            },
            "@/lib/shop/core": { getDownloadsSettings: async () => ({ download_history_enable: true }), getShopSettings: async () => ({ enable_downloads: true }) },
        });
        const response = await route.GET();
        assert.equal(response.status, authenticated ? 200 : 401);
        if (authenticated) {
            assert.deepEqual(calls, [["offers", viewer], ["history", viewer]]);
            assert.equal(calls[0][1], viewer);
            assert.equal(calls[1][1], viewer);
        } else {
            assert.deepEqual(calls, []);
        }
    }
});

function loadProductCompiler(): any {
    return loadModule("../lib/shop/products.ts", {
        "../db": { getDb: () => { throw new Error("Unexpected database access"); }, now: () => "", withTransaction: async () => { throw new Error("Unexpected transaction"); } },
        "./core": { parseJson: (value: unknown) => value },
        "../languages": { getLanguages: async () => [] },
        "../cache": { invalidateEntityTypeCache: async () => undefined },
        "../auth": { canPublish: () => true },
        "../types": { ROLE_RANK: { administrator: 5, editor: 4, author: 3, contributor: 2, subscriber: 1, customer: 1 } },
        "../modeling/access": { parseAccessRules },
        "../modeling/contentTypes": { getContentType: async () => null },
        "../modeling/entityTypes": { resolveBundleEntityType },
        "../modeling/workflows": { getWorkflow: async () => null },
        "../modeling/entityBundles": { setEntityBundle: async () => undefined },
    });
}

test("product ACL compiler fails closed without inventing ownership and sitemap uses its anonymous SQL", async () => {
    const contentTypes = [
        { id: 1, access: {}, entity_type: "product", base_type: "custom" },
        { id: 2, access: { view_roles: ["author"] }, entity_type: "product", base_type: "custom" },
        { id: 3, access: "{bad", entity_type: "product", base_type: "custom" },
        { id: 4, access: {}, entity_type: "post", base_type: "post" },
        { id: 5, access: { owner_view: true }, entity_type: "product", base_type: "custom" },
    ];
    const { compileProductViewAccessPredicate } = loadProductCompiler();
    const params: unknown[] = [];
    const sql = compileProductViewAccessPredicate(contentTypes, null, params);
    assert.match(sql, /WHEN \$1 THEN TRUE/);
    assert.match(sql, /WHEN \$2 THEN \(\$3 >= \$4\)/);
    assert.match(sql, /WHEN \$5 THEN FALSE/);
    assert.match(sql, /WHEN \$6 THEN FALSE/);
    assert.match(sql, /WHEN \$7 THEN FALSE/);
    assert.match(sql, /pb\.entity_table='products' AND pb\.entity_id=p\.id/);
    assert.deepEqual(params, [1, 2, 0, 3, 3, 4, 5]);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
        many: async (query: string, ...values: unknown[]) => {
            queries.push({ sql: query, params: values });
            if (query.includes("FROM model_content_types")) return contentTypes;
            if (query.includes("FROM products p")) return [{ slug: "visible-product", updated_at: "2026-01-01T00:00:00.000Z" }];
            return [];
        },
    };
    const sitemap = loadModule("../app/sitemap.ts", {
        "@/lib/options": { getSettings: async () => ({ blog_public: true, hide_default: true }) },
        "@/lib/seo": { resolveOrigin: async () => "https://shop.example.test", absoluteUrl: (origin: string, path: string) => `${origin}${path}` },
        "@/lib/db": { getDb: () => db },
        "@/lib/languages": {
            ensureDefaultLanguage: async () => ({ slug: "en" }),
            getDefaultLanguage: async () => ({ slug: "en" }),
            localizedPath: (path: string) => path,
        },
        "@/lib/posts": { compilePostViewAccessPredicate: (_types: unknown, _viewer: unknown, values: unknown[]) => { values.push("post-policy"); return "p.id IN (SELECT id FROM visible_posts)"; } },
        "@/lib/shop/products": { compileProductViewAccessPredicate },
    });
    const entries = await sitemap.default();
    assert.ok(entries.some((entry: any) => entry.url === "https://shop.example.test/collection/items/visible-product"));
    const productQuery = queries.find((query) => query.sql.includes("FROM products p"));
    assert.ok(productQuery);
    assert.match(productQuery.sql, /p\.status='publish'/);
    assert.match(productQuery.sql, /p\.catalog_visibility != 'hidden'/);
    assert.match(productQuery.sql, /p\.type != 'variation'/);
    assert.match(productQuery.sql, /NOT EXISTS/);
    assert.deepEqual(productQuery.params, [1, 2, 0, 3, 3, 4, 5]);
});
