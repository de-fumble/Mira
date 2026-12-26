"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getViewer } from "@/lib/admin";
import { generateMiraApiKey } from "@/lib/developer-api";
import { getApiPaystackPack } from "@/lib/developer-api-format";
import { getFeatures } from "@/lib/features";
import { paystack } from "@/lib/paystack";
import { createAdminClient } from "@/lib/supabase/admin";

const isMissingTable = (msg: string | undefined) =>
  Boolean(msg && /api_keys|api_access_requests|schema cache|does not exist|relation/i.test(msg));

const requestSchema = z.object({
  name: z.string().trim().max(100, "Name is too long.").optional().default(""),
  company: z.string().trim().max(100, "Company name is too long.").optional().default(""),
  useCase: z.string().trim().max(500, "Use case must be 500 characters or less.").optional().default(""),
  requestedQuota: z.coerce.number().int().min(100, "Minimum quota is 100 units.").max(1_000_000),
});

async function originUrl() {
  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? (h.get("host")?.startsWith("localhost") ? "http" : "https");
  return h.get("origin") ?? `${proto}://${h.get("host")}`;
}

export async function submitDeveloperApiRequest(input: {
  name?: string;
  company?: string;
  useCase?: string;
  requestedQuota: number;
}): Promise<{ ok?: true; message?: string; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.id || !viewer.email) return { error: "Please sign in to request a Mira API key." };

  const features = await getFeatures();
  if (features.api_paywall) {
    return {
      error: "Payment is required before an API key can be issued. Choose a quota pack and pay with Paystack.",
    };
  }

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

export async function startDeveloperApiCheckout(input: {
  packId: string;
  mode: "new" | "topup";
  keyId?: string;
  name?: string;
  label?: string;
  company?: string;
  useCase?: string;
}): Promise<{ error?: string } | undefined> {
  const viewer = await getViewer();
  if (!viewer.id || !viewer.email) redirect("/login?next=%2Fsettings%23api");

  if (!process.env.PAYSTACK_SECRET_KEY) {
    return { error: "Paystack isn’t configured yet. Please contact support." };
  }

  const pack = getApiPaystackPack(input.packId);
  if (!pack) return { error: "Please choose a valid quota pack." };

  const email = viewer.email.toLowerCase();
  const mode = input.mode === "topup" ? "topup" : "new";
  let targetKeyId: string | undefined;

  if (mode === "topup") {
    if (!input.keyId || !z.string().uuid().safeParse(input.keyId).success) {
      return { error: "Select an API key to top up." };
    }
    const { data: existing, error: fetchErr } = await createAdminClient()
      .from("api_keys")
      .select("id, owner_email, status")
      .eq("id", input.keyId)
      .maybeSingle();

    if (fetchErr || !existing) return { error: "Selected API key was not found." };
    if (String(existing.owner_email ?? "").toLowerCase() !== email) {
      return { error: "You can only top up your own API keys." };
    }
    if (existing.status === "revoked") {
      return { error: "Revoked keys cannot be topped up. Issue a new API key instead." };
    }
    targetKeyId = String(existing.id);
  }

  const cleanName = (input.name ?? "").trim().slice(0, 100) || viewer.username || email.split("@")[0] || "Mira Developer";
  const cleanLabel = (input.label ?? "").trim().slice(0, 80) || `${pack.name} API key`;
  const cleanCompany = (input.company ?? "").trim().slice(0, 100);
  const cleanUseCase = (input.useCase ?? "").trim().slice(0, 400);

  let authorizationUrl: string;
  try {
    const res = await paystack.initialize({
      email: viewer.email,
      amount: pack.priceNaira * 100,
      reference: `mira_api_${randomUUID().replaceAll("-", "")}`,
      callback_url: `${await originUrl()}/api/developer/paystack/callback`,
      channels: ["card", "bank", "ussd", "bank_transfer"],
      metadata: {
        kind: mode === "topup" ? "api_topup" : "api_key",
        user_id: viewer.id,
        email,
        pack_id: pack.id,
        key_id: targetKeyId,
        name: cleanName,
        label: cleanLabel,
        company: cleanCompany,
        use_case: cleanUseCase,
        custom_fields: [
          {
            display_name: "Purpose",
            variable_name: "purpose",
            value: `Mira Developer API — ${pack.name} (${pack.quota.toLocaleString("en-NG")} units)`,
          },
        ],
      },
    });
    authorizationUrl = res.authorization_url;
  } catch {
    return { error: "Couldn’t reach Paystack right now. Please try again in a moment." };
  }

  redirect(authorizationUrl);
}

export async function clearNewApiKeyCookie(): Promise<void> {
  const store = await cookies();
  store.set("mira_new_api_key", "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/settings",
    maxAge: 0,
    secure: process.env.NODE_ENV === "production",
  });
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
