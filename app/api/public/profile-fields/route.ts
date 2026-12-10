import { NextResponse } from "next/server";
import { listRegisterFields, listDashboardFields } from "@/lib/access/profile-fields/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/public/profile-fields?audience=register|dashboard
//
// The field list a separate front-end must render. This is deliberately public
// so a front-end can build its form from what the owner configured instead of
// hard-coding one; if the owner adds a field tomorrow, the same front-end shows
// it without being rebuilt.
export async function GET(req: Request) {
  const audience = new URL(req.url).searchParams.get("audience") || "register";
  const fields = audience === "dashboard" ? await listDashboardFields() : await listRegisterFields();
  return NextResponse.json(
    { fields },
    { headers: { "Cache-Control": "public, max-age=30" } },
  );
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}