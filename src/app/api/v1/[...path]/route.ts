import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  authenticateMiraApiKey,
  extractMiraApiKey,
  recordApiUsage,
  type ApiKeyRecord,
} from "@/lib/developer-api";
import { DEFAULT_API_CURRENCY, DEFAULT_USD_TO_NGN_RATE } from "@/lib/developer-api-format";
import { getFeatures } from "@/lib/features";

export const maxDuration = 60;

const DG_BASE = "https://api.deepgram.com/v1";
const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB limit for proxied audio/text payloads

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, x-mira-api-key",
  "Access-Control-Expose-Headers":
    "X-Mira-Request-Id, X-Mira-Quota-Limit, X-Mira-Quota-Used, X-Mira-Quota-Remaining, X-Mira-Units-Charged",
};

function apiError(
  status: number,
  errCode: string,
  errMsg: string,
  requestId: string,
  extraHeaders?: Record<string, string>,
) {
  return NextResponse.json(
    { err_code: errCode, err_msg: errMsg, request_id: requestId },
    { status, headers: { ...CORS_HEADERS, "X-Mira-Request-Id": requestId, "Cache-Control": "no-store", ...extraHeaders } },
  );
}

function quotaHeaders(requestId: string, quotaLimit: number, quotaUsed: number, unitsCharged: number): Record<string, string> {
  return {
    ...CORS_HEADERS,
    "X-Mira-Request-Id": requestId,
    "X-Mira-Quota-Limit": String(quotaLimit),
    "X-Mira-Quota-Used": String(quotaUsed),
    "X-Mira-Quota-Remaining": String(Math.max(0, quotaLimit - quotaUsed)),
    "X-Mira-Units-Charged": String(unitsCharged),
    "Cache-Control": "no-store",
  };
}

function sanitizeUpstreamMessage(raw: string): string {
  return raw
    .replace(/deepgram/gi, "Mira Speech")
    .replace(/mira_sk_[a-f0-9]+/gi, "[redacted]")
    .slice(0, 300);
}

async function handleUpstreamError(params: {
  res: Response;
  key: ApiKeyRecord;
  method: string;
  endpoint: string;
  requestId: string;
  startedAt: number;
}) {
  const { res, key, method, endpoint, requestId, startedAt } = params;
  const latencyMs = Date.now() - startedAt;

  // Record failed call with 0 quota units charged.
  await recordApiUsage({
    key,
    units: 0,
    method,
    endpoint,
    statusCode: res.status,
    latencyMs,
  }).catch(() => {});

  const text = await res.text().catch(() => "");

  // Mask owner account / auth / billing errors so upstream credentials or balances never leak.
  if (res.status === 401 || res.status === 402 || res.status === 403) {
    console.error(`Mira API upstream auth/billing error (${res.status}) on ${method} ${endpoint}:`, text.slice(0, 500));
    return apiError(
      503,
      "MIRA_UPSTREAM_ERROR",
      "Mira speech engine is temporarily unavailable. Please try again shortly.",
      requestId,
    );
  }

  let errCode = `UPSTREAM_${res.status}`;
  let errMsg = "The request could not be processed by the Mira speech engine.";
  try {
    const parsed = JSON.parse(text) as { err_code?: string; err_msg?: string; error?: string; message?: string };
    if (typeof parsed.err_code === "string" && parsed.err_code) {
      errCode = parsed.err_code.slice(0, 64);
    }
    const msg = parsed.err_msg ?? parsed.error ?? parsed.message;
    if (typeof msg === "string" && msg.trim()) {
      errMsg = sanitizeUpstreamMessage(msg);
    }
  } catch {
    if (text.trim() && res.status >= 400 && res.status < 500) {
      errMsg = sanitizeUpstreamMessage(text.trim());
    }
  }

  const clientStatus = [400, 404, 408, 413, 415, 422, 429].includes(res.status) ? res.status : 502;
  return apiError(clientStatus, errCode, errMsg, requestId);
}

async function readBoundedBody(request: NextRequest): Promise<{ ok: true; bytes: ArrayBuffer } | { ok: false }> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) return { ok: false };

  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BODY_BYTES) return { ok: false };
  return { ok: true, bytes };
}

function getTextCharCount(bytes: ArrayBuffer): number {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { text?: unknown };
    if (typeof parsed?.text === "string") return parsed.text.length;
  } catch {
    // Non-JSON payload fallback
  }
  return bytes.byteLength;
}

async function handleProxy(
  request: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const requestId = randomUUID();
  const startedAt = Date.now();
  const method = request.method.toUpperCase();
  const { path } = await ctx.params;
  const cleanPath = (path ?? []).filter(Boolean);
  const endpoint = `/v1/${cleanPath.join("/")}`;

  // Global admin kill switch for Developer API.
  const features = await getFeatures();
  if (!features.developer_api) {
    return apiError(503, "MIRA_API_DISABLED", "Mira Developer API is temporarily paused. Please try again later.", requestId);
  }

  const rawKey = extractMiraApiKey(request);
  if (!rawKey) {
    return apiError(
      401,
      "MISSING_API_KEY",
      "Missing Mira API key. Pass Authorization: Token mira_sk_your_api_key.",
      requestId,
    );
  }

  const isUsageLookup =
    method === "GET" && cleanPath.length === 1 && (cleanPath[0] === "usage" || cleanPath[0] === "quota");

  const auth = await authenticateMiraApiKey(rawKey, { checkQuota: !isUsageLookup });
  if (!auth.ok) {
    return apiError(auth.status, auth.errCode, auth.errMsg, requestId);
  }
  const key = auth.key;

  // Built-in self-service quota & usage check (0 units charged).
  if (isUsageLookup) {
    return NextResponse.json(
      {
        key_prefix: key.key_prefix,
        label: key.label,
        owner_name: key.owner_name,
        status: key.status,
        quota: {
          limit: key.quota_limit,
          used: key.quota_used,
          remaining: Math.max(0, key.quota_limit - key.quota_used),
        },
        usage: {
          requests: key.requests_count,
          audio_seconds: key.audio_seconds,
          characters: key.characters_count,
        },
        billing: {
          amount: key.price_amount,
          currency: key.price_currency,
          default_currency: DEFAULT_API_CURRENCY,
          amount_ngn:
            key.price_currency === "USD"
              ? Math.round(
                  key.price_amount *
                    (Number(process.env.USD_TO_NGN_RATE ?? DEFAULT_USD_TO_NGN_RATE) || DEFAULT_USD_TO_NGN_RATE),
                )
              : key.price_amount,
          type: key.billing_type,
          payment_status: key.payment_status,
        },
        last_used_at: key.last_used_at,
      },
      { headers: quotaHeaders(requestId, key.quota_limit, key.quota_used, 0) },
    );
  }

  // Strict allowlist — blocks /v1/projects, /v1/keys, /v1/balances, other /v1/auth/*, /v1/members, /v1/manage, etc.
  const isListen = method === "POST" && cleanPath.length === 1 && cleanPath[0] === "listen";
  const isSpeak = method === "POST" && cleanPath.length === 1 && cleanPath[0] === "speak";
  const isRead = method === "POST" && cleanPath.length === 1 && cleanPath[0] === "read";
  const isAuthGrant = method === "POST" && cleanPath.length === 2 && cleanPath[0] === "auth" && cleanPath[1] === "grant";
  const isModels =
    method === "GET" && cleanPath[0] === "models" && (cleanPath.length === 1 || cleanPath.length === 2);

  if (!isListen && !isSpeak && !isRead && !isAuthGrant && !isModels) {
    return apiError(
      403,
      "ENDPOINT_NOT_ALLOWED",
      `Endpoint ${method} ${endpoint} is not available on the Mira API. Allowed endpoints: POST /api/v1/listen, POST /api/v1/speak, POST /api/v1/read, POST /api/v1/auth/grant, GET /api/v1/models, GET /api/v1/usage.`,
      requestId,
    );
  }

  const deepgramKey = process.env.DEEPGRAM_API_KEY;
  if (!deepgramKey) {
    return apiError(
      503,
      "MIRA_UPSTREAM_UNAVAILABLE",
      "Mira speech engine is not configured right now.",
      requestId,
    );
  }

  const search = request.nextUrl.search;
  const upstreamUrl = `${DG_BASE}/${cleanPath.map(encodeURIComponent).join("/")}${search}`;

  try {
    if (isModels) {
      const upstreamRes = await fetch(upstreamUrl, {
        method: "GET",
        headers: {
          Authorization: `Token ${deepgramKey}`,
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(25_000),
      });

      if (!upstreamRes.ok) {
        return handleUpstreamError({ res: upstreamRes, key, method, endpoint, requestId, startedAt });
      }

      const bodyText = await upstreamRes.text();
      const updated = await recordApiUsage({
        key,
        units: 1,
        method,
        endpoint,
        statusCode: upstreamRes.status,
        latencyMs: Date.now() - startedAt,
      });

      return new Response(bodyText, {
        status: upstreamRes.status,
        headers: {
          "Content-Type": upstreamRes.headers.get("content-type") ?? "application/json",
          ...quotaHeaders(requestId, updated.quotaLimit, updated.quotaUsed, 1),
        },
      });
    }

    if (isAuthGrant) {
      const contentLength = Number(request.headers.get("content-length") ?? 0);
      if (contentLength > 4096) {
        return apiError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the 4 KB limit.", requestId);
      }

      let ttlSeconds = 30;
      const rawText = await request.text();
      if (rawText.length > 4096) {
        return apiError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the 4 KB limit.", requestId);
      }
      if (rawText.trim()) {
        try {
          const parsed = JSON.parse(rawText) as { ttl_seconds?: unknown };
          const requestedTtl = Number(parsed?.ttl_seconds);
          if (Number.isFinite(requestedTtl) && requestedTtl > 0) {
            ttlSeconds = Math.min(60, Math.max(10, Math.round(requestedTtl)));
          }
        } catch {
          return apiError(400, "INVALID_JSON", "Request body must be valid JSON.", requestId);
        }
      }

      const upstreamRes = await fetch(`${DG_BASE}/auth/grant`, {
        method: "POST",
        headers: {
          Authorization: `Token ${deepgramKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ ttl_seconds: ttlSeconds }),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });

      if (!upstreamRes.ok) {
        return handleUpstreamError({ res: upstreamRes, key, method, endpoint, requestId, startedAt });
      }

      const bodyText = await upstreamRes.text();
      const updated = await recordApiUsage({
        key,
        units: 1,
        method,
        endpoint,
        statusCode: upstreamRes.status,
        latencyMs: Date.now() - startedAt,
      });

      return new Response(bodyText, {
        status: upstreamRes.status,
        headers: {
          "Content-Type": upstreamRes.headers.get("content-type") ?? "application/json",
          ...quotaHeaders(requestId, updated.quotaLimit, updated.quotaUsed, 1),
        },
      });
    }

    // POST endpoints (/listen, /speak, /read)
    const bodyResult = await readBoundedBody(request);
    if (!bodyResult.ok) {
      return apiError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the 25 MB limit.", requestId);
    }

    const contentType = request.headers.get("content-type") || (isListen ? "application/octet-stream" : "application/json");
    const accept = isSpeak ? request.headers.get("accept") || "*/*" : "application/json";

    const upstreamRes = await fetch(upstreamUrl, {
      method: "POST",
      headers: {
        Authorization: `Token ${deepgramKey}`,
        "Content-Type": contentType,
        Accept: accept,
      },
      body: bodyResult.bytes,
      cache: "no-store",
      signal: AbortSignal.timeout(55_000),
    });

    if (!upstreamRes.ok) {
      return handleUpstreamError({ res: upstreamRes, key, method, endpoint, requestId, startedAt });
    }

    if (isListen) {
      const bodyText = await upstreamRes.text();
      let audioSeconds = 0;
      try {
        const parsed = JSON.parse(bodyText) as { metadata?: { duration?: unknown } };
        const duration = Number(parsed?.metadata?.duration);
        if (Number.isFinite(duration) && duration > 0) audioSeconds = duration;
      } catch {
        // Leave audioSeconds at 0 if JSON parsing fails
      }
      const units = Math.max(1, Math.ceil(audioSeconds / 60));
      const updated = await recordApiUsage({
        key,
        units,
        audioSeconds,
        method,
        endpoint,
        statusCode: upstreamRes.status,
        latencyMs: Date.now() - startedAt,
      });

      return new Response(bodyText, {
        status: upstreamRes.status,
        headers: {
          "Content-Type": upstreamRes.headers.get("content-type") ?? "application/json",
          ...quotaHeaders(requestId, updated.quotaLimit, updated.quotaUsed, units),
        },
      });
    }

    if (isSpeak) {
      const headerChars = Number(upstreamRes.headers.get("dg-char-count") ?? 0);
      const fallbackChars = getTextCharCount(bodyResult.bytes);
      const charCount = Number.isFinite(headerChars) && headerChars > 0 ? headerChars : fallbackChars;
      const units = Math.max(1, Math.ceil(charCount / 1000));
      const audioBuffer = await upstreamRes.arrayBuffer();

      const updated = await recordApiUsage({
        key,
        units,
        chars: charCount,
        method,
        endpoint,
        statusCode: upstreamRes.status,
        latencyMs: Date.now() - startedAt,
      });

      return new Response(audioBuffer, {
        status: upstreamRes.status,
        headers: {
          "Content-Type": upstreamRes.headers.get("content-type") ?? "audio/mpeg",
          ...quotaHeaders(requestId, updated.quotaLimit, updated.quotaUsed, units),
        },
      });
    }

    // isRead
    const charCount = getTextCharCount(bodyResult.bytes);
    const units = Math.max(1, Math.ceil(charCount / 1000));
    const bodyText = await upstreamRes.text();

    const updated = await recordApiUsage({
      key,
      units,
      chars: charCount,
      method,
      endpoint,
      statusCode: upstreamRes.status,
      latencyMs: Date.now() - startedAt,
    });

    return new Response(bodyText, {
      status: upstreamRes.status,
      headers: {
        "Content-Type": upstreamRes.headers.get("content-type") ?? "application/json",
        ...quotaHeaders(requestId, updated.quotaLimit, updated.quotaUsed, units),
      },
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    console.error(`Mira API proxy ${timedOut ? "timed out" : "failed"} on ${method} ${endpoint}:`, err);
    return apiError(
      timedOut ? 504 : 502,
      timedOut ? "MIRA_UPSTREAM_TIMEOUT" : "MIRA_UPSTREAM_ERROR",
      timedOut
        ? "The speech engine took too long to respond. Please try again."
        : "Couldn’t reach the speech engine. Please try again shortly.",
      requestId,
    );
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export const GET = handleProxy;
export const POST = handleProxy;
