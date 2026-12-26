import { NextResponse, type NextRequest } from "next/server";
import { getViewer } from "@/lib/admin";
import { generateMiraApiKey } from "@/lib/developer-api";
import { getApiPaystackPack } from "@/lib/developer-api-format";
import { paystack } from "@/lib/paystack";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * GET /api/developer/paystack/callback?reference=…
 * Paystack sends the customer here after completing a one-time Naira payment
 * for a Mira Developer API quota pack. We verify the transaction server-side,
 * check idempotency, then automatically issue the API key (or top up an
 * existing key).
 */
export async function GET(request: NextRequest) {
  const back = (q: string) => NextResponse.redirect(new URL(`/settings?${q}#api`, request.url));
  const reference =
    request.nextUrl.searchParams.get("reference") ?? request.nextUrl.searchParams.get("trxref");
  if (!reference) return back("api_error=missing");

  const viewer = await getViewer();
  if (!viewer.id || !viewer.email) {
    return NextResponse.redirect(new URL("/login?next=%2Fsettings%23api", request.url));
  }

  if (!process.env.PAYSTACK_SECRET_KEY) return back("api_error=setup");

  let tx;
  try {
    tx = await paystack.verify(reference);
  } catch {
    return back("api_error=verify");
  }

  const meta = (
    typeof tx.metadata === "string" ? JSON.parse(tx.metadata || "{}") : (tx.metadata ?? {})
  ) as Record<string, unknown>;

  if (meta.user_id !== viewer.id) return back("api_error=mismatch");
  if (tx.status !== "success") return back("api_error=declined");

  const pack = getApiPaystackPack(String(meta.pack_id ?? ""));
  if (!pack || tx.currency !== "NGN" || tx.amount < pack.priceNaira * 100) {
    return back("api_error=verify");
  }

  const admin = createAdminClient();
  const refTag = `[paystack:${reference}]`;
  const kind = meta.kind === "api_topup" ? "api_topup" : "api_key";

  // Idempotency: if this payment reference was already applied, redirect cleanly.
  const { data: existingRef } = await admin
    .from("api_keys")
    .select("id")
    .ilike("notes", `%${refTag}%`)
    .maybeSingle();

  if (existingRef) {
    return back(kind === "api_topup" ? "api_topup=1" : "api_paid=1");
  }

  const refund = () => paystack.refund(reference).catch(() => undefined);
  const email = viewer.email.toLowerCase();
  const nowIso = new Date().toISOString();

  if (kind === "api_topup") {
    const keyId = typeof meta.key_id === "string" ? meta.key_id : "";
    const { data: target, error: fetchErr } = await admin
      .from("api_keys")
      .select("id, owner_email, status, quota_limit, price_amount, price_currency, notes")
      .eq("id", keyId)
      .maybeSingle();

    if (
      fetchErr ||
      !target ||
      String(target.owner_email ?? "").toLowerCase() !== email ||
      target.status === "revoked"
    ) {
      await refund();
      return back("api_error=key_missing");
    }

    const prevNotes = typeof target.notes === "string" && target.notes.trim() ? `${target.notes.trim()}\n` : "";
    const nextPrice =
      target.price_currency === "NGN"
        ? Number(target.price_amount ?? 0) + pack.priceNaira
        : Number(target.price_amount ?? 0);

    const { error: updateErr } = await admin
      .from("api_keys")
      .update({
        quota_limit: Number(target.quota_limit ?? 0) + pack.quota,
        price_amount: nextPrice,
        payment_status: "paid",
        status: target.status === "paused" ? "active" : target.status,
        notes: `${prevNotes}${refTag} Top-up +${pack.quota} units (${pack.name})`,
        updated_at: nowIso,
      })
      .eq("id", target.id);

    if (updateErr) {
      await refund();
      return back("api_error=save");
    }

    return back("api_topup=1");
  }

  // New API key issuance
  const ownerName =
    (typeof meta.name === "string" && meta.name.trim()) ||
    viewer.username ||
    email.split("@")[0] ||
    "Mira Developer";
  const label =
    (typeof meta.label === "string" && meta.label.trim().slice(0, 80)) || `${pack.name} API key`;
  const company = typeof meta.company === "string" ? meta.company.trim() : "";
  const useCase = typeof meta.use_case === "string" ? meta.use_case.trim() : "";

  const noteLines = [
    company ? `Company: ${company}` : "",
    useCase ? `Use case: ${useCase}` : "",
    `${refTag} Paid ${pack.name} pack (${pack.quota} units)`,
  ].filter(Boolean);

  const { rawKey, keyHash, keyPrefix } = generateMiraApiKey();
  const { error: insertErr } = await admin.from("api_keys").insert({
    owner_name: ownerName.slice(0, 120),
    owner_email: email,
    label,
    key_prefix: keyPrefix,
    key_hash: keyHash,
    status: "active",
    quota_limit: pack.quota,
    quota_used: 0,
    price_amount: pack.priceNaira,
    price_currency: "NGN",
    billing_type: "per_quota",
    payment_status: "paid",
    rate_limit_rpm: 60,
    notes: noteLines.join("\n"),
    created_by: "paystack",
    created_at: nowIso,
    updated_at: nowIso,
  });

  if (insertErr) {
    console.error("Failed to issue paid Mira API key:", insertErr);
    await refund();
    return back("api_error=save");
  }

  const response = back("api_paid=1");
  response.cookies.set(
    "mira_new_api_key",
    JSON.stringify({ rawKey, label, packName: pack.name, quota: pack.quota }),
    {
      httpOnly: true,
      sameSite: "lax",
      path: "/settings",
      maxAge: 180,
      secure: process.env.NODE_ENV === "production",
    },
  );
  return response;
}
