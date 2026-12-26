// Client-safe types and formatting helpers for Mira Developer API.

export type ApiKeyStatus = "active" | "paused" | "revoked";
export type ApiCurrency = "NGN" | "USD";
export type ApiBillingType = "per_quota" | "monthly" | "one_time";
export type ApiPaymentStatus = "unpaid" | "paid" | "trial";
export type ApiRequestStatus = "pending" | "approved" | "rejected";

export type ApiKeyRecord = {
  id: string;
  owner_name: string;
  owner_email: string;
  label: string;
  key_prefix: string;
  status: ApiKeyStatus;
  quota_limit: number;
  quota_used: number;
  requests_count: number;
  audio_seconds: number;
  characters_count: number;
  price_amount: number;
  price_currency: ApiCurrency;
  billing_type: ApiBillingType;
  payment_status: ApiPaymentStatus;
  rate_limit_rpm: number;
  notes: string | null;
  last_used_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ApiAccessRequestRecord = {
  id: string;
  name: string;
  email: string;
  company: string | null;
  use_case: string | null;
  requested_quota: number;
  status: ApiRequestStatus;
  api_key_id: string | null;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
};

export type ApiUsageLogRecord = {
  id: string;
  api_key_id: string;
  method: string;
  endpoint: string;
  status_code: number;
  quota_units: number;
  audio_seconds: number;
  characters_count: number;
  latency_ms: number;
  created_at: string;
};

export type ApiUsageLogWithOwner = ApiUsageLogRecord & {
  owner_name: string;
  owner_email: string;
  key_prefix: string;
};

export type DeveloperApiSummary = {
  totalKeys: number;
  activeKeys: number;
  pausedKeys: number;
  revokedKeys: number;
  pendingRequests: number;
  totalQuotaLimit: number;
  totalQuotaUsed: number;
  paidNgn: number;
  unpaidNgn: number;
  paidUsd: number;
  unpaidUsd: number;
  requests7d: number;
  audioMinutesTotal: number;
  charsTotal: number;
};

export type DeveloperApiStats = {
  missing: boolean;
  keys: ApiKeyRecord[];
  requests: ApiAccessRequestRecord[];
  recentLogs: ApiUsageLogWithOwner[];
  daily: { date: string; label: string; short: string; count: number }[];
  summary: DeveloperApiSummary;
};

export type DeveloperApiOverviewSnippet = {
  missing: boolean;
  activeKeys: number;
  totalKeys: number;
  pendingRequests: number;
  paidNgn: number;
  paidUsd: number;
  requestsTotal: number;
};

export const BILLING_TYPE_LABELS: Record<ApiBillingType, string> = {
  per_quota: "Per quota pack",
  monthly: "Monthly",
  one_time: "One-time",
};

export const PAYMENT_STATUS_LABELS: Record<ApiPaymentStatus, string> = {
  paid: "Paid",
  unpaid: "Unpaid",
  trial: "Trial",
};

export const DEFAULT_API_CURRENCY: ApiCurrency = "NGN";
export const DEFAULT_USD_TO_NGN_RATE = 1600;

export const QUOTA_PACK_PRESETS = [500, 1000, 2500, 5000, 10000] as const;

export const API_PAYSTACK_PACKS = [
  { id: "starter", name: "Starter", quota: 500, priceNaira: 15_000 },
  { id: "growth", name: "Growth", quota: 2_500, priceNaira: 60_000 },
  { id: "scale", name: "Scale", quota: 10_000, priceNaira: 200_000 },
] as const;

export type ApiPaystackPackId = (typeof API_PAYSTACK_PACKS)[number]["id"];
export type ApiPaystackPack = (typeof API_PAYSTACK_PACKS)[number];

export function getApiPaystackPack(id: string): ApiPaystackPack | undefined {
  return API_PAYSTACK_PACKS.find((p) => p.id === id);
}

export function formatApiPrice(
  amount: number,
  currency: ApiCurrency = DEFAULT_API_CURRENCY,
  locale?: string,
): string {
  const num = Number.isFinite(amount) ? amount : 0;
  // Always render Naira with en-NG so the ₦ symbol is preserved consistently.
  const resolvedLocale = currency === "NGN" ? "en-NG" : (locale ?? "en-US");
  const hasDecimals = Math.abs(num % 1) > 0.001;
  return new Intl.NumberFormat(resolvedLocale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(num);
}

/** Always formats a key's price in Naira (₦), converting USD values at usdToNgnRate. */
export function formatApiPriceInNaira(
  amount: number,
  currency: ApiCurrency = DEFAULT_API_CURRENCY,
  usdToNgnRate = DEFAULT_USD_TO_NGN_RATE,
): string {
  const num = Number.isFinite(amount) ? amount : 0;
  const ngnAmount = currency === "USD" ? Math.round(num * usdToNgnRate) : num;
  return formatApiPrice(ngnAmount, "NGN");
}
