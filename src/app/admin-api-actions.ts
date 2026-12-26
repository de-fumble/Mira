"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { getViewer } from "@/lib/admin";
import { generateMiraApiKey, type ApiKeyRecord } from "@/lib/developer-api";
import { createAdminClient } from "@/lib/supabase/admin";

const isMissingTable = (msg: string | undefined) =>
  Boolean(msg && /api_keys|api_access_requests|schema cache|does not exist|relation/i.test(msg));

const missingMsg =
  "The developer API tables don’t exist yet — run supabase/migrations/0009_developer_api.sql in Supabase first.";

const createKeySchema = z.object({
  ownerName: z.string().trim().min(1, "Developer name is required.").max(120),
  ownerEmail: z.string().trim().email("Enter a valid email address.").max(160),
  label: z.string().trim().min(1, "Key label is required.").max(80).default("Default key"),
  quotaLimit: z.coerce.number().int().min(0, "Quota cannot be negative.").max(10_000_000),
  priceAmount: z.coerce.number().min(0, "Price cannot be negative.").max(100_000_000),
  priceCurrency: z.enum(["NGN", "USD"]),
  billingType: z.enum(["per_quota", "monthly", "one_time"]),
  paymentStatus: z.enum(["unpaid", "paid", "trial"]),
  status: z.enum(["active", "paused"]).default("active"),
  rateLimitRpm: z.coerce.number().int().min(1, "Rate limit must be at least 1 RPM.").max(10_000).default(60),
  notes: z.string().trim().max(1000).optional().default(""),
  requestId: z.string().uuid().optional(),
});

const updateKeySchema = z.object({
  id: z.string().uuid(),
  ownerName: z.string().trim().min(1, "Developer name is required.").max(120),
  ownerEmail: z.string().trim().email("Enter a valid email address.").max(160),
  label: z.string().trim().min(1, "Key label is required.").max(80),
  quotaLimit: z.coerce.number().int().min(0, "Quota cannot be negative.").max(10_000_000),
  priceAmount: z.coerce.number().min(0, "Price cannot be negative.").max(100_000_000),
  priceCurrency: z.enum(["NGN", "USD"]),
  billingType: z.enum(["per_quota", "monthly", "one_time"]),
  paymentStatus: z.enum(["unpaid", "paid", "trial"]),
  rateLimitRpm: z.coerce.number().int().min(1, "Rate limit must be at least 1 RPM.").max(10_000),
  notes: z.string().trim().max(1000).optional().default(""),
});

export type CreateApiKeyInput = z.input<typeof createKeySchema>;
export type UpdateApiKeyInput = z.input<typeof updateKeySchema>;

export async function createApiKey(
  input: CreateApiKeyInput,
): Promise<{ ok?: true; rawKey?: string; key?: ApiKeyRecord; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can issue Mira API keys." };

  const parsed = createKeySchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Please check the fields and try again." };
  }

  const d = parsed.data;
  const { rawKey, keyHash, keyPrefix } = generateMiraApiKey();
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  const { data, error } = await admin
    .from("api_keys")
    .insert({
      owner_name: d.ownerName,
      owner_email: d.ownerEmail.toLowerCase(),
      label: d.label,
      key_prefix: keyPrefix,
      key_hash: keyHash,
      status: d.status,
      quota_limit: d.quotaLimit,
      quota_used: 0,
      price_amount: d.priceAmount,
      price_currency: d.priceCurrency,
      billing_type: d.billingType,
      payment_status: d.paymentStatus,
      rate_limit_rpm: d.rateLimitRpm,
      notes: d.notes || null,
      created_by: viewer.email,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select(
      "id, owner_name, owner_email, label, key_prefix, status, quota_limit, quota_used, requests_count, audio_seconds, characters_count, price_amount, price_currency, billing_type, payment_status, rate_limit_rpm, notes, last_used_at, created_by, created_at, updated_at",
    )
    .single();

  if (error) {
    return { error: isMissingTable(error.message) ? missingMsg : "Couldn’t create the API key. Please try again." };
  }

  if (d.requestId) {
    await admin
      .from("api_access_requests")
      .update({
        status: "approved",
        api_key_id: data.id,
        reviewed_at: nowIso,
        reviewed_by: viewer.email,
      })
      .eq("id", d.requestId);
  }

  refresh();
  return { ok: true, rawKey, key: data as ApiKeyRecord };
}

export async function updateApiKey(input: UpdateApiKeyInput): Promise<{ ok?: true; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can update Mira API keys." };

  const parsed = updateKeySchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Please check the fields and try again." };
  }

  const d = parsed.data;
  const { error } = await createAdminClient()
    .from("api_keys")
    .update({
      owner_name: d.ownerName,
      owner_email: d.ownerEmail.toLowerCase(),
      label: d.label,
      quota_limit: d.quotaLimit,
      price_amount: d.priceAmount,
      price_currency: d.priceCurrency,
      billing_type: d.billingType,
      payment_status: d.paymentStatus,
      rate_limit_rpm: d.rateLimitRpm,
      notes: d.notes || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", d.id);

  if (error) {
    return { error: isMissingTable(error.message) ? missingMsg : "Couldn’t save changes. Please try again." };
  }

  refresh();
  return { ok: true };
}

export async function topUpApiKeyQuota(
  id: string,
  addUnits: number,
  extraPriceAmount = 0,
  markPaid = false,
): Promise<{ ok?: true; quotaLimit?: number; priceAmount?: number; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can top up quota." };
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid key ID." };

  const units = Math.round(Number(addUnits));
  const extraPrice = Math.max(0, Number(extraPriceAmount) || 0);
  if (!Number.isFinite(units) || units <= 0 || units > 10_000_000) {
    return { error: "Enter a positive number of units to add." };
  }

  const admin = createAdminClient();
  const { data: existing, error: fetchErr } = await admin
    .from("api_keys")
    .select("quota_limit, price_amount")
    .eq("id", id)
    .maybeSingle();

  if (fetchErr || !existing) {
    return { error: fetchErr && isMissingTable(fetchErr.message) ? missingMsg : "API key not found." };
  }

  const nextQuota = Number(existing.quota_limit ?? 0) + units;
  const nextPrice = Number(existing.price_amount ?? 0) + extraPrice;
  const patch: Record<string, unknown> = {
    quota_limit: nextQuota,
    price_amount: nextPrice,
    updated_at: new Date().toISOString(),
  };
  if (markPaid) patch.payment_status = "paid";

  const { error } = await admin.from("api_keys").update(patch).eq("id", id);
  if (error) return { error: "Couldn’t top up quota. Please try again." };

  refresh();
  return { ok: true, quotaLimit: nextQuota, priceAmount: nextPrice };
}

export async function resetApiKeyUsage(id: string): Promise<{ ok?: true; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can reset API quota usage." };
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid key ID." };

  const { error } = await createAdminClient()
    .from("api_keys")
    .update({ quota_used: 0, updated_at: new Date().toISOString() })
    .eq("id", id);

  if (error) {
    return { error: isMissingTable(error.message) ? missingMsg : "Couldn’t reset usage. Please try again." };
  }

  refresh();
  return { ok: true };
}

export async function setApiKeyStatus(
  id: string,
  status: "active" | "paused" | "revoked",
): Promise<{ ok?: true; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can change API key status." };
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid key ID." };
  if (!["active", "paused", "revoked"].includes(status)) return { error: "Invalid status." };

  const { error } = await createAdminClient()
    .from("api_keys")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", id);

  if (error) {
    return { error: isMissingTable(error.message) ? missingMsg : "Couldn’t update key status. Please try again." };
  }

  refresh();
  return { ok: true };
}

export async function rotateApiKey(id: string): Promise<{ ok?: true; rawKey?: string; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can rotate Mira API keys." };
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid key ID." };

  const admin = createAdminClient();
  const { data: existing, error: fetchErr } = await admin
    .from("api_keys")
    .select("status")
    .eq("id", id)
    .maybeSingle();

  if (fetchErr || !existing) {
    return { error: fetchErr && isMissingTable(fetchErr.message) ? missingMsg : "API key not found." };
  }

  const { rawKey, keyHash, keyPrefix } = generateMiraApiKey();
  const nextStatus = existing.status === "revoked" ? "revoked" : "active";

  const { error } = await admin
    .from("api_keys")
    .update({
      key_hash: keyHash,
      key_prefix: keyPrefix,
      status: nextStatus,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) return { error: "Couldn’t rotate the API key. Please try again." };

  refresh();
  return { ok: true, rawKey };
}

export async function deleteApiKey(id: string): Promise<{ ok?: true; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can delete Mira API keys." };
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid key ID." };

  const { error } = await createAdminClient().from("api_keys").delete().eq("id", id);
  if (error) {
    return { error: isMissingTable(error.message) ? missingMsg : "Couldn’t delete the API key. Please try again." };
  }

  refresh();
  return { ok: true };
}

export async function dismissAccessRequest(requestId: string): Promise<{ ok?: true; error?: string }> {
  const viewer = await getViewer();
  if (!viewer.isAdmin) return { error: "Only admins can review access requests." };
  if (!z.string().uuid().safeParse(requestId).success) return { error: "Invalid request ID." };

  const { error } = await createAdminClient()
    .from("api_access_requests")
    .update({
      status: "rejected",
      reviewed_at: new Date().toISOString(),
      reviewed_by: viewer.email,
    })
    .eq("id", requestId);

  if (error) {
    return { error: isMissingTable(error.message) ? missingMsg : "Couldn’t dismiss the request. Please try again." };
  }

  refresh();
  return { ok: true };
}
