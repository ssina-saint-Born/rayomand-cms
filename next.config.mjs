/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  images: { unoptimized: true },
  async headers() {
    // The Content-Security-Policy itself is minted per request in
    // middleware.ts so it can carry a nonce; only static hardening headers
    // belong here, otherwise a second, nonce-less policy would be enforced
    // alongside the real one and block Next.js's own scripts.
    const securityHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
      { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
      { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
    ];

    // Priority 3 — uploaded files must download, never render or execute.
    const uploadHeaders = [
      { key: "Content-Disposition", value: "attachment" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Content-Security-Policy", value: "default-src 'none'; sandbox" },
    ];

    // The API reflects the caller's origin only when the operator named it, so
    // caches must key on Origin. Set statically here because the RSC layer
    // rewrites whatever Vary the middleware sets.
    const apiHeaders = [...securityHeaders, { key: "Vary", value: "Origin" }];

    return [
      {
        source: "/((?!_next/static|_next/image|favicon.ico|uploads/|rayomand-).*)",
        headers: securityHeaders,
      },
      {
        source: "/api/:path*",
        headers: apiHeaders,
      },
      {
        source: "/uploads/:path*",
        headers: uploadHeaders,
      },
      {
        source: "/sitemap.xml",
        headers: [{ key: "X-Robots-Tag", value: "noindex, follow" }, ...uploadHeaders],
      },
      {
        source: "/sitemap.xml/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, follow" }, ...uploadHeaders],
      },
    ];
  },
};

export default nextConfig;