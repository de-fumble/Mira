"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { getViewer } from "@/lib/admin";
import { generateMiraApiKey } from "@/lib/developer-api";
import { createAdminClient } from "@/lib/supabase/admin";

const isMissingTable = (msg: string | undefined) =>
  Boolean(msg && /api_keys|api_access_requests|schema cache|does not exist|relation/i.test(msg));

const requestSchema = z.object({
  name: z.string().trim().max(100, "Name is too long.").optional().default(""),
  company: z.string().trim().max(100, "Company name is too long.").optional().default(""),
  useCase: z.string().trim().max(500, "Use case must be 500 characters or less.").optional().default(""),
  requestedQuota: z.coerce.number().int().min(100, "Minimum quota is 100 units.").max(1_000_000),
});

export async function submitDeveloperApiRequest(input: {
  name?: string;
  company?: string;
  useCase?: string;
  requestedQuota: number;
}): Promise<{ ok?: true; message?: string; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.id || !viewer.email) return { error: "Please sign in to request a Mira API key." };

  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Please check your details and try again." };
  }

  const email = viewer.email.toLowerCase();
  const admin = createAdminClient();

  const { count, error: countErr } = await admin
    .from("api_access_requests")
    .select("id", { count: "exact", head: true })
    .ilike("email", email)
    .eq("status", "pending");

  if (countErr && isMissingTable(countErr.message)) {
    return { error: "Developer API requests aren’t set up yet. Please try again later." };
  }
  if ((count ?? 0) >= 3) {
    return { error: "You already have 3 pending requests. Please wait for review before submitting another." };
  }

  const name = parsed.data.name.trim() || viewer.username || email.split("@")[0] || "Mira Developer";

  const { error } = await admin.from("api_access_requests").insert({
    name,
    email,
    company: parsed.data.company || null,
    use_case: parsed.data.useCase || null,
    requested_quota: parsed.data.requestedQuota,
  });

  if (error) {
    return {
      error: isMissingTable(error.message)
        ? "Developer API requests aren’t set up yet. Please try again later."
        : "Couldn’t submit your request. Please try again.",
    };
  }

  refresh();
  return { ok: true, message: "Request submitted. You’ll see your Mira API key here once approved." };
}

export async function rotateOwnApiKey(keyId: string): Promise<{ ok?: true; rawKey?: string; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.id || !viewer.email) return { error: "Please sign in." };
  if (!z.string().uuid().safeParse(keyId).success) return { error: "Invalid key ID." };

  const admin = createAdminClient();
  const { data: existing, error: fetchErr } = await admin
    .from("api_keys")
    .select("id, owner_email, status")
    .eq("id", keyId)
    .maybeSingle();

  if (fetchErr || !existing) {
    return { error: fetchErr && isMissingTable(fetchErr.message) ? "Developer API isn’t set up yet." : "API key not found." };
  }

  if (String(existing.owner_email ?? "").toLowerCase() !== viewer.email.toLowerCase()) {
    return { error: "You can only rotate your own API keys." };
  }

  if (existing.status !== "active") {
    return { error: "Only active API keys can be rotated. Contact support if your key is paused or revoked." };
  }

  const { rawKey, keyHash, keyPrefix } = generateMiraApiKey();
  const { error } = await admin
    .from("api_keys")
    .update({
      key_hash: keyHash,
      key_prefix: keyPrefix,
      updated_at: new Date().toISOString(),
    })
    .eq("id", keyId);

  if (error) return { error: "Couldn’t rotate your API key. Please try again." };

  refresh();
  return { ok: true, rawKey };
}
