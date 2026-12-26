import { NextResponse } from "next/server";
import { z } from "zod";
import { getViewer } from "@/lib/admin";
import { getFeatures } from "@/lib/features";
import { createAdminClient } from "@/lib/supabase/admin";

const WINDOW_MS = 15 * 60_000;
const MAX_PER_USER = 5;
const hits = new Map<string, number[]>();

function allowRequest(userId: string): boolean {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_USER) return false;
  recent.push(now);
  if (hits.size > 10_000) hits.clear();
  hits.set(userId, recent);
  return true;
}

const requestSchema = z.object({
  name: z.string().trim().max(100, "Name is too long.").optional().default(""),
  company: z.string().trim().max(100, "Company name is too long.").optional().default(""),
  use_case: z.string().trim().max(500, "Use case must be 500 characters or less.").optional().default(""),
  requested_quota: z.coerce.number().int().min(100, "Minimum quota is 100 units.").max(1_000_000).default(500),
});

/**
 * POST /api/developer/request
 * Authenticated endpoint so signed-in users can request a Mira API key tied
 * to their account email (visible anytime under Settings → Developer API).
 */
export async function POST(request: Request) {
  const viewer = await getViewer();
  if (!viewer.id || !viewer.email) {
    return NextResponse.json(
      {
        error: "Please sign in to request a Mira API key.",
        loginUrl: "/login?next=%2Fsettings%23api",
      },
      { status: 401 },
    );
  }

  if ((await getFeatures()).api_paywall) {
    return NextResponse.json(
      {
        error: "Payment via Paystack is required before an API key can be issued. Visit Settings → Developer API to complete checkout.",
      },
      { status: 402 },
    );
  }

  if (!allowRequest(viewer.id)) {
    return NextResponse.json(
      { error: "Too many requests right now. Please wait a few minutes and try again." },
      { status: 429, headers: { "Retry-After": "900" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? "Please check your details and try again.";
    return NextResponse.json({ error: firstIssue }, { status: 400 });
  }

  const email = viewer.email.toLowerCase();
  const fallbackName = viewer.username || email.split("@")[0] || "Mira Developer";
  const name = parsed.data.name.trim() || fallbackName;
  const { company, use_case, requested_quota } = parsed.data;

  const { error } = await createAdminClient().from("api_access_requests").insert({
    name,
    email,
    company: company || null,
    use_case: use_case || null,
    requested_quota,
  });

  if (error) {
    const missing = /api_access_requests|schema cache|does not exist|relation/i.test(error.message);
    if (missing) {
      return NextResponse.json(
        { error: "API access requests aren’t set up yet. Please try again shortly." },
        { status: 503 },
      );
    }
    console.error("Failed to insert api_access_request:", error);
    return NextResponse.json({ error: "Couldn’t submit your request. Please try again." }, { status: 500 });
  }

  return NextResponse.json(
    {
      ok: true,
      message: "Request submitted. Track it and view your Mira API key in Settings → Developer API.",
    },
    { status: 201 },
  );
}
