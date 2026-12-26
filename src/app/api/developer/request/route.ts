import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";

const WINDOW_MS = 15 * 60_000;
const MAX_PER_IP = 5;
const hits = new Map<string, number[]>();

function allowRequest(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_IP) return false;
  recent.push(now);
  if (hits.size > 10_000) hits.clear();
  hits.set(ip, recent);
  return true;
}

const requestSchema = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(100, "Name is too long."),
  email: z.string().trim().email("Please enter a valid email address.").max(160),
  company: z.string().trim().max(100, "Company name is too long.").optional().default(""),
  use_case: z.string().trim().max(500, "Use case must be 500 characters or less.").optional().default(""),
  requested_quota: z.coerce.number().int().min(100, "Minimum quota is 100 units.").max(1_000_000).default(500),
});

/**
 * POST /api/developer/request
 * Public endpoint used by the landing page "Mira API for Developers" section
 * so developers can request a Mira API key and preferred quota pack.
 */
export async function POST(request: Request) {
  const visitor =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "local";

  if (!allowRequest(visitor)) {
    return NextResponse.json(
      { error: "Too many requests from this network. Please wait a few minutes and try again." },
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

  const { name, email, company, use_case, requested_quota } = parsed.data;
  const { error } = await createAdminClient().from("api_access_requests").insert({
    name,
    email: email.toLowerCase(),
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
      message: "Request received. We’ll review your quota and send your Mira API key shortly.",
    },
    { status: 201 },
  );
}
