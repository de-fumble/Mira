import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  type ApiAccessRequestRecord,
  type ApiKeyRecord,
  type ApiUsageLogRecord,
  type DeveloperApiOverviewSnippet,
  type DeveloperApiStats,
} from "./developer-api-format";
import { createAdminClient } from "./supabase/admin";
import { dailyCounts, type Clock } from "./time";

export type {
  ApiAccessRequestRecord,
  ApiBillingType,
  ApiCurrency,
  ApiKeyRecord,
  ApiKeyStatus,
  ApiPaymentStatus,
  ApiRequestStatus,
  ApiUsageLogRecord,
  ApiUsageLogWithOwner,
  DeveloperApiOverviewSnippet,
  DeveloperApiStats,
} from "./developer-api-format";

const KEY_COLUMNS =
  "id, owner_name, owner_email, label, key_prefix, status, quota_limit, quota_used, requests_count, audio_seconds, characters_count, price_amount, price_currency, billing_type, payment_status, rate_limit_rpm, notes, last_used_at, created_by, created_at, updated_at";

const isMissingTableError = (msg: string | undefined) =>
  Boolean(msg && /api_keys|api_usage_logs|api_access_requests|schema cache|does not exist|relation/i.test(msg));

/* ----------------------------------------------------- Key generation/auth */

export function hashMiraApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function generateMiraApiKey(): { rawKey: string; keyHash: string; keyPrefix: string } {
  const rawKey = `mira_sk_${randomBytes(24).toString("hex")}`;
  return {
    rawKey,
    keyHash: hashMiraApiKey(rawKey),
    keyPrefix: `${rawKey.slice(0, 16)}…`,
  };
}

/** Extracts a Mira API key from Authorization (Token/Bearer) or x-mira-api-key. */
export function extractMiraApiKey(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth) {
    const match = auth.match(/^(?:token|bearer)\s+(.+)$/i);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  const alt = request.headers.get("x-mira-api-key")?.trim();
  return alt || null;
}

/* ------------------------------------------------------ In-memory RPM gate */

const rpmBuckets = new Map<string, number[]>();

export function checkKeyRateLimit(keyId: string, limitRpm: number): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const max = Math.max(1, limitRpm || 60);
  const recent = (rpmBuckets.get(keyId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    rpmBuckets.set(keyId, recent);
    return false;
  }
  recent.push(now);
  if (rpmBuckets.size > 10_000) rpmBuckets.clear();
  rpmBuckets.set(keyId, recent);
  return true;
}

/* ------------------------------------------------------------- Authenticate */

export type AuthKeyResult =
  | { ok: true; key: ApiKeyRecord }
  | { ok: false; status: 401 | 403 | 429 | 503; errCode: string; errMsg: string };

function normalizeKeyRow(row: Record<string, unknown>): ApiKeyRecord {
  return {
    id: String(row.id),
    owner_name: String(row.owner_name ?? ""),
    owner_email: String(row.owner_email ?? ""),
    label: String(row.label ?? "Default key"),
    key_prefix: String(row.key_prefix ?? ""),
    status: row.status as ApiKeyRecord["status"],
    quota_limit: Number(row.quota_limit ?? 0),
    quota_used: Number(row.quota_used ?? 0),
    requests_count: Number(row.requests_count ?? 0),
    audio_seconds: Number(row.audio_seconds ?? 0),
    characters_count: Number(row.characters_count ?? 0),
    price_amount: Number(row.price_amount ?? 0),
    price_currency: (row.price_currency === "USD" ? "USD" : "NGN") as ApiKeyRecord["price_currency"],
    billing_type: row.billing_type as ApiKeyRecord["billing_type"],
    payment_status: row.payment_status as ApiKeyRecord["payment_status"],
    rate_limit_rpm: Number(row.rate_limit_rpm ?? 60),
    notes: typeof row.notes === "string" ? row.notes : null,
    last_used_at: typeof row.last_used_at === "string" ? row.last_used_at : null,
    created_by: typeof row.created_by === "string" ? row.created_by : null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

export async function authenticateMiraApiKey(
  rawKey: string,
  options: { checkQuota?: boolean } = { checkQuota: true },
): Promise<AuthKeyResult> {
  if (!rawKey.startsWith("mira_sk_")) {
    return {
      ok: false,
      status: 401,
      errCode: "INVALID_API_KEY",
      errMsg: "Invalid Mira API key format. Expected a key starting with mira_sk_.",
    };
  }

  const keyHash = hashMiraApiKey(rawKey);
  const { data, error } = await createAdminClient()
    .from("api_keys")
    .select(KEY_COLUMNS)
    .eq("key_hash", keyHash)
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error.message)) {
      return {
        ok: false,
        status: 503,
        errCode: "API_NOT_INITIALIZED",
        errMsg: "Mira Developer API is not set up yet. Please try again later.",
      };
    }
    return {
      ok: false,
      status: 503,
      errCode: "AUTH_UNAVAILABLE",
      errMsg: "Unable to verify API key right now. Please try again.",
    };
  }

  if (!data) {
    return {
      ok: false,
      status: 401,
      errCode: "INVALID_API_KEY",
      errMsg: "Invalid Mira API key.",
    };
  }

  const key = normalizeKeyRow(data as unknown as Record<string, unknown>);

  if (key.status === "revoked") {
    return {
      ok: false,
      status: 401,
      errCode: "API_KEY_REVOKED",
      errMsg: "This Mira API key has been revoked.",
    };
  }

  if (key.status === "paused") {
    return {
      ok: false,
      status: 403,
      errCode: "API_KEY_PAUSED",
      errMsg: "This Mira API key is currently paused. Contact support to resume access.",
    };
  }

  if (!checkKeyRateLimit(key.id, key.rate_limit_rpm)) {
    return {
      ok: false,
      status: 429,
      errCode: "RATE_LIMIT_EXCEEDED",
      errMsg: `Rate limit exceeded (${key.rate_limit_rpm} requests/min). Please slow down and retry.`,
    };
  }

  if (options.checkQuota !== false && key.quota_used >= key.quota_limit) {
    return {
      ok: false,
      status: 429,
      errCode: "QUOTA_EXCEEDED",
      errMsg: `Quota exceeded (${key.quota_used}/${key.quota_limit} units used). Top up your Mira API quota to continue.`,
    };
  }

  return { ok: true, key };
}

/* ----------------------------------------------------------- Usage metering */

export async function recordApiUsage(params: {
  key: ApiKeyRecord;
  units: number;
  audioSeconds?: number;
  chars?: number;
  method: string;
  endpoint: string;
  statusCode: number;
  latencyMs: number;
}): Promise<{ quotaUsed: number; quotaLimit: number }> {
  const admin = createAdminClient();
  const safeUnits = Math.max(0, Math.round(params.units));
  const safeAudio = Math.max(0, Number((params.audioSeconds ?? 0).toFixed(2)));
  const safeChars = Math.max(0, Math.round(params.chars ?? 0));
  const safeLatency = Math.max(0, Math.round(params.latencyMs));

  const { data, error } = await admin.rpc("record_api_usage", {
    p_key_id: params.key.id,
    p_units: safeUnits,
    p_audio_seconds: safeAudio,
    p_chars: safeChars,
    p_method: params.method,
    p_endpoint: params.endpoint,
    p_status: params.statusCode,
    p_latency_ms: safeLatency,
  });

  if (!error && Array.isArray(data) && data[0]) {
    return {
      quotaUsed: Number(data[0].quota_used ?? params.key.quota_used + safeUnits),
      quotaLimit: Number(data[0].quota_limit ?? params.key.quota_limit),
    };
  }

  // Fallback if the RPC wasn't created or failed transiently.
  const nextUsed = params.key.quota_used + safeUnits;
  const nowIso = new Date().toISOString();
  await Promise.allSettled([
    admin
      .from("api_keys")
      .update({
        quota_used: nextUsed,
        requests_count: params.key.requests_count + 1,
        audio_seconds: Number((params.key.audio_seconds + safeAudio).toFixed(2)),
        characters_count: params.key.characters_count + safeChars,
        last_used_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", params.key.id),
    admin.from("api_usage_logs").insert({
      api_key_id: params.key.id,
      method: params.method,
      endpoint: params.endpoint,
      status_code: params.statusCode,
      quota_units: safeUnits,
      audio_seconds: safeAudio,
      characters_count: safeChars,
      latency_ms: safeLatency,
    }),
  ]);

  return { quotaUsed: nextUsed, quotaLimit: params.key.quota_limit };
}

/* ----------------------------------------------------------- Admin analytics */

export async function getDeveloperApiStats(clock: Clock): Promise<DeveloperApiStats> {
  const admin = createAdminClient();
  const now = Date.now();
  const DAY = 86_400_000;
  const since14d = new Date(now - 14 * DAY).toISOString();

  const [keysRes, reqRes, chartRes, recentRes] = await Promise.all([
    admin.from("api_keys").select(KEY_COLUMNS).order("created_at", { ascending: false }),
    admin.from("api_access_requests").select("*").order("created_at", { ascending: false }).limit(100),
    admin
      .from("api_usage_logs")
      .select("created_at")
      .gte("created_at", since14d)
      .order("created_at", { ascending: false })
      .limit(5000),
    admin.from("api_usage_logs").select("*").order("created_at", { ascending: false }).limit(25),
  ]);

  if (keysRes.error && isMissingTableError(keysRes.error.message)) {
    return {
      missing: true,
      keys: [],
      requests: [],
      recentLogs: [],
      daily: dailyCounts([], 14, clock, now),
      summary: {
        totalKeys: 0,
        activeKeys: 0,
        pausedKeys: 0,
        revokedKeys: 0,
        pendingRequests: 0,
        totalQuotaLimit: 0,
        totalQuotaUsed: 0,
        paidNgn: 0,
        unpaidNgn: 0,
        paidUsd: 0,
        unpaidUsd: 0,
        requests7d: 0,
        audioMinutesTotal: 0,
        charsTotal: 0,
      },
    };
  }

  const keys = (keysRes.data ?? []).map((row) => normalizeKeyRow(row as unknown as Record<string, unknown>));
  const keyMap = new Map(keys.map((k) => [k.id, k]));

  const requests = ((reqRes.data ?? []) as ApiAccessRequestRecord[]).map((r) => ({
    ...r,
    requested_quota: Number(r.requested_quota ?? 500),
  }));

  const chartTimestamps = ((chartRes.data ?? []) as { created_at: string }[]).map((r) => r.created_at);
  const daily = dailyCounts(chartTimestamps, 14, clock, now);
  const requests7d = chartTimestamps.filter((iso) => now - new Date(iso).getTime() < 7 * DAY).length;

  const recentLogs = ((recentRes.data ?? []) as ApiUsageLogRecord[]).map((log) => {
    const owner = keyMap.get(log.api_key_id);
    return {
      ...log,
      quota_units: Number(log.quota_units ?? 0),
      audio_seconds: Number(log.audio_seconds ?? 0),
      characters_count: Number(log.characters_count ?? 0),
      latency_ms: Number(log.latency_ms ?? 0),
      owner_name: owner?.owner_name ?? "Deleted key",
      owner_email: owner?.owner_email ?? "—",
      key_prefix: owner?.key_prefix ?? "—",
    };
  });

  let activeKeys = 0;
  let pausedKeys = 0;
  let revokedKeys = 0;
  let totalQuotaLimit = 0;
  let totalQuotaUsed = 0;
  let paidNgn = 0;
  let unpaidNgn = 0;
  let paidUsd = 0;
  let unpaidUsd = 0;
  let audioSecondsTotal = 0;
  let charsTotal = 0;

  for (const k of keys) {
    if (k.status === "active") activeKeys++;
    else if (k.status === "paused") pausedKeys++;
    else revokedKeys++;

    if (k.status !== "revoked") {
      totalQuotaLimit += k.quota_limit;
    }
    totalQuotaUsed += k.quota_used;
    audioSecondsTotal += k.audio_seconds;
    charsTotal += k.characters_count;

    if (k.price_currency === "USD") {
      if (k.payment_status === "paid") paidUsd += k.price_amount;
      else if (k.payment_status === "unpaid") unpaidUsd += k.price_amount;
    } else {
      if (k.payment_status === "paid") paidNgn += k.price_amount;
      else if (k.payment_status === "unpaid") unpaidNgn += k.price_amount;
    }
  }

  return {
    missing: false,
    keys,
    requests,
    recentLogs,
    daily,
    summary: {
      totalKeys: keys.length,
      activeKeys,
      pausedKeys,
      revokedKeys,
      pendingRequests: requests.filter((r) => r.status === "pending").length,
      totalQuotaLimit,
      totalQuotaUsed,
      paidNgn,
      unpaidNgn,
      paidUsd,
      unpaidUsd,
      requests7d,
      audioMinutesTotal: audioSecondsTotal / 60,
      charsTotal,
    },
  };
}

export async function getDeveloperApiOverviewSnippet(): Promise<DeveloperApiOverviewSnippet> {
  const admin = createAdminClient();
  const [keysRes, reqRes] = await Promise.all([
    admin.from("api_keys").select("status, price_amount, price_currency, payment_status, requests_count"),
    admin.from("api_access_requests").select("id", { count: "exact", head: true }).eq("status", "pending"),
  ]);

  if (keysRes.error) {
    return {
      missing: true,
      activeKeys: 0,
      totalKeys: 0,
      pendingRequests: 0,
      paidNgn: 0,
      paidUsd: 0,
      requestsTotal: 0,
    };
  }

  const rows = (keysRes.data ?? []) as {
    status: string;
    price_amount: number;
    price_currency: string;
    payment_status: string;
    requests_count: number;
  }[];

  let activeKeys = 0;
  let paidNgn = 0;
  let paidUsd = 0;
  let requestsTotal = 0;

  for (const r of rows) {
    if (r.status === "active") activeKeys++;
    requestsTotal += Number(r.requests_count ?? 0);
    if (r.payment_status === "paid") {
      if (r.price_currency === "USD") paidUsd += Number(r.price_amount ?? 0);
      else paidNgn += Number(r.price_amount ?? 0);
    }
  }

  return {
    missing: false,
    activeKeys,
    totalKeys: rows.length,
    pendingRequests: reqRes.count ?? 0,
    paidNgn,
    paidUsd,
    requestsTotal,
  };
}

export type UserDeveloperApiData = {
  missing: boolean;
  keys: ApiKeyRecord[];
  requests: ApiAccessRequestRecord[];
  recentLogs: ApiUsageLogRecord[];
};

/** Loads the signed-in user's own Mira API keys, requests, and latest calls. */
export async function getUserDeveloperApi(email: string): Promise<UserDeveloperApiData> {
  const cleanEmail = email.trim();
  if (!cleanEmail) return { missing: false, keys: [], requests: [], recentLogs: [] };

  const admin = createAdminClient();
  const [keysRes, reqRes] = await Promise.all([
    admin.from("api_keys").select(KEY_COLUMNS).ilike("owner_email", cleanEmail).order("created_at", { ascending: false }),
    admin.from("api_access_requests").select("*").ilike("email", cleanEmail).order("created_at", { ascending: false }).limit(20),
  ]);

  if (
    (keysRes.error && isMissingTableError(keysRes.error.message)) ||
    (reqRes.error && isMissingTableError(reqRes.error.message))
  ) {
    return { missing: true, keys: [], requests: [], recentLogs: [] };
  }

  const keys = (keysRes.data ?? []).map((row) => normalizeKeyRow(row as unknown as Record<string, unknown>));
  const requests = ((reqRes.data ?? []) as ApiAccessRequestRecord[]).map((r) => ({
    ...r,
    requested_quota: Number(r.requested_quota ?? 500),
  }));

  let recentLogs: ApiUsageLogRecord[] = [];
  if (keys.length > 0) {
    const { data: logData } = await admin
      .from("api_usage_logs")
      .select("*")
      .in("api_key_id", keys.map((k) => k.id))
      .order("created_at", { ascending: false })
      .limit(10);

    recentLogs = ((logData ?? []) as ApiUsageLogRecord[]).map((log) => ({
      ...log,
      quota_units: Number(log.quota_units ?? 0),
      audio_seconds: Number(log.audio_seconds ?? 0),
      characters_count: Number(log.characters_count ?? 0),
      latency_ms: Number(log.latency_ms ?? 0),
    }));
  }

  return { missing: false, keys, requests, recentLogs };
}
