# Mira API for Developers — Documentation

Welcome to the **Mira API for Developers**. Mira gives your applications speech-to-text transcription, natural text-to-speech voices, text intelligence, and live streaming tokens through **Deepgram-compatible `POST` and `GET` endpoints**, secured and metered with branded **Mira API keys** (`mira_sk_…`).

---

## 1. Overview

- **Base URL:** `https://<your-mira-domain>/api/v1`
- **Key format:** `mira_sk_` followed by 48 hex characters (e.g. `mira_sk_a1b2c3d4…`)
- **Compatibility:** Request bodies, query parameters, and JSON/audio responses mirror Deepgram’s `/v1` API, so existing Deepgram integrations and REST clients work with minimal changes.
- **Metering:** Every successful request deducts quota units from the caller’s key in real time. Failed requests and quota lookups cost `0` units.

---

## 2. How API Keys Are Issued & Managed

### How developers get a key
1. **Sign in & request access:** Developers must be signed in to a Mira account. Open **Settings → Developer API** (`/settings#api`), choose a quota pack, and submit a request (your keys and request status stay visible in Settings anytime).
2. **Admin review & issuing:** In the Mira Admin Dashboard (`/admin/api`), the admin reviews pending requests and clicks **Approve & issue key** (or issues a key directly with **Issue Mira API key**).
3. **One-time secret delivery:** Mira generates a unique `mira_sk_…` key, stores **only its SHA-256 hash** and a masked prefix (`mira_sk_a1b2c3d4…`) in the database, and displays the full key once for secure handoff. Developers can also rotate their own active key anytime under **Settings → Developer API**.

### Key lifecycle & statuses
| Status | Behaviour |
| --- | --- |
| `active` | Key can call allowed endpoints until its quota limit is reached. |
| `paused` | Temporarily blocks all requests (`403 API_KEY_PAUSED`) without deleting usage history or quota. Used while awaiting payment or maintenance. |
| `revoked` | Permanently disables the key (`401 API_KEY_REVOKED`). Usage logs stay intact for billing records. |

### Scaling, topping up, and rotating keys
- **Top up quota:** Admins can add units anytime (`+100`, `+500`, `+1,000`, `+5,000`, or any custom amount) in `/admin/api`.
- **Reset usage:** Admins can reset the current period `quota_used` back to `0` while keeping historical logs and lifetime totals.
- **Rotate key:** Generates a brand-new `mira_sk_…` secret while preserving the developer’s quota, usage, pricing, and billing status. The old key stops working immediately.

---

## 3. Authentication

Pass your Mira API key on every request using the `Authorization` header (Deepgram’s standard format):

```http
Authorization: Token mira_sk_your_api_key
```

Also supported:
- `Authorization: Bearer mira_sk_your_api_key`
- `x-mira-api-key: mira_sk_your_api_key`

> **Security rule:** Never embed a `mira_sk_…` key in browser, mobile, or public client code. Always call Mira from your backend server. For browser-based live audio streaming, call `POST /api/v1/auth/grant` from your backend and pass only the short-lived `access_token` (10–60 seconds) to the browser.

---

## 4. Calling Endpoints (`POST` / `GET` Reference)

All endpoints live under `https://<your-mira-domain>/api/v1`.

### Summary of allowed endpoints
| Method | Endpoint | Purpose | Quota cost |
| --- | --- | --- | --- |
| `POST` | `/api/v1/listen` | Speech-to-text transcription (audio file upload or `{ "url": "..." }`) | `ceil(duration_seconds / 60)` units (min `1`) |
| `POST` | `/api/v1/speak` | Text-to-speech synthesis (Aura-2 voices, MP3/audio stream) | `ceil(characters / 1000)` units (min `1`) |
| `POST` | `/api/v1/read` | Text intelligence (summary, sentiment, topics, intents) | `ceil(characters / 1000)` units (min `1`) |
| `POST` | `/api/v1/auth/grant` | Mint a short-lived live streaming token (`ttl_seconds`: `10–60`, default `30`) | `1` unit per token |
| `GET` | `/api/v1/models` | List available speech & voice models (`GET /api/v1/models/:id` also supported) | `1` unit per call |
| `GET` | `/api/v1/usage` | Check key status, quota remaining, usage totals, and billing (alias: `/quota`) | `0` units (Free) |

> **Blocked paths:** Management endpoints (`/v1/projects`, `/v1/keys`, `/v1/balances`, `/v1/members`, `/v1/invites`, `/v1/manage`, and all `/v1/auth/*` routes other than `POST /v1/auth/grant`) are blocked and return `403 ENDPOINT_NOT_ALLOWED`.

---

### `POST /api/v1/listen` — Transcribe Audio

Supports raw binary audio (up to **25 MB**) or JSON `{ "url": "https://..." }`, plus standard Deepgram query parameters like `model=nova-3`, `smart_format=true`, `punctuate=true`, `diarize=true`, and `language=en`.

**cURL (file upload)**
```bash
curl -X POST "https://<your-mira-domain>/api/v1/listen?model=nova-3&smart_format=true" \
  -H "Authorization: Token mira_sk_your_api_key" \
  -H "Content-Type: audio/wav" \
  --data-binary @recording.wav
```

**JavaScript (`fetch`)**
```js
import fs from "node:fs";

const audio = fs.readFileSync("recording.wav");
const res = await fetch(
  "https://<your-mira-domain>/api/v1/listen?model=nova-3&smart_format=true",
  {
    method: "POST",
    headers: {
      Authorization: `Token ${process.env.MIRA_API_KEY}`,
      "Content-Type": "audio/wav",
    },
    body: audio,
  }
);

const data = await res.json();
console.log(data.results.channels[0].alternatives[0].transcript);
console.log("Remaining quota:", res.headers.get("X-Mira-Quota-Remaining"));
```

**Python (`requests`)**
```python
import os
import requests

with open("recording.wav", "rb") as f:
    res = requests.post(
        "https://<your-mira-domain>/api/v1/listen",
        params={"model": "nova-3", "smart_format": "true"},
        headers={
            "Authorization": f"Token {os.environ['MIRA_API_KEY']}",
            "Content-Type": "audio/wav",
        },
        data=f.read(),
    )

res.raise_for_status()
data = res.json()
print(data["results"]["channels"][0]["alternatives"][0]["transcript"])
print("Remaining quota:", res.headers.get("X-Mira-Quota-Remaining"))
```

---

### `POST /api/v1/speak` — Text-to-Speech

```bash
curl -X POST "https://<your-mira-domain>/api/v1/speak?model=aura-2-athena-en" \
  -H "Authorization: Token mira_sk_your_api_key" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello from Mira API."}' \
  --output speech.mp3
```

---

### `POST /api/v1/read` — Text Intelligence

```bash
curl -X POST "https://<your-mira-domain>/api/v1/read?summarize=v2&sentiment=true" \
  -H "Authorization: Token mira_sk_your_api_key" \
  -H "Content-Type: application/json" \
  -d '{"text":"Quarterly revenue grew 18% above target across Lagos and Ibadan."}'
```

---

### `POST /api/v1/auth/grant` — Live Streaming Token

Mints a temporary token (clamped to `10–60` seconds, default `30`) so a browser or mobile client can open a live WebSocket stream without exposing your `mira_sk_…` key.

```bash
curl -X POST "https://<your-mira-domain>/api/v1/auth/grant" \
  -H "Authorization: Token mira_sk_your_api_key" \
  -H "Content-Type: application/json" \
  -d '{"ttl_seconds":30}'
```

Response:
```json
{
  "access_token": "eyJhbGciOi...",
  "expires_in": 30
}
```

---

### `GET /api/v1/models` — List Models

```bash
curl "https://<your-mira-domain>/api/v1/models" \
  -H "Authorization: Token mira_sk_your_api_key"
```

---

### `GET /api/v1/usage` — Check Quota & Billing (Free)

```bash
curl "https://<your-mira-domain>/api/v1/usage" \
  -H "Authorization: Token mira_sk_your_api_key"
```

Response:
```json
{
  "key_prefix": "mira_sk_a1b2c3d4…",
  "label": "Production key",
  "owner_name": "Adaeze Okafor",
  "status": "active",
  "quota": { "limit": 500, "used": 12, "remaining": 488 },
  "usage": { "requests": 9, "audio_seconds": 612.4, "characters": 2400 },
  "billing": {
    "amount": 15000,
    "currency": "NGN",
    "type": "per_quota",
    "payment_status": "paid"
  },
  "last_used_at": "2026-12-26T15:10:00.000Z"
}
```

---

## 5. What Quotas Mean & Pricing

Each Mira API key has a **quota limit** measured in **quota units**. Every successful call deducts units atomically from your balance:

- **Audio transcription (`POST /listen`):** `1` unit per started minute of audio (`ceil(duration_seconds / 60)`, minimum `1` unit).
  - Example: 42 s audio → `1` unit. 2 min 15 s audio → `3` units.
- **Text-to-speech (`POST /speak`) & Text intelligence (`POST /read`):** `1` unit per started 1,000 characters (`ceil(characters / 1000)`, minimum `1` unit).
  - Example: 450 characters → `1` unit. 2,300 characters → `3` units.
- **Live streaming token (`POST /auth/grant`):** `1` unit per token issued.
- **Model catalog (`GET /models`):** `1` unit per request.
- **Usage check (`GET /usage` or `/quota`):** `0` units (free).
- **Failed calls (4xx / 5xx):** `0` units charged.

### Default quota packs (NGN ₦)
| Pack | Quota units | Default price |
| --- | ---: | --- |
| Starter | 500 | ₦15,000 |
| Growth | 2,500 | ₦60,000 |
| Scale | 10,000+ | Custom pricing |

Custom pricing, monthly billing, or USD quotes can be configured per key from the Mira Admin Dashboard (`/admin/api`). Naira (`NGN / ₦`) is the default currency.

### Rate limits
Every key has a configurable per-minute rate limit (`rate_limit_rpm`, default **60 requests / minute**). Exceeding it returns `429 RATE_LIMIT_EXCEEDED`.

### Metering response headers
Every response from `/api/v1/*` includes:
| Header | Description |
| --- | --- |
| `X-Mira-Request-Id` | Unique ID for tracing a request with support. |
| `X-Mira-Quota-Limit` | Total quota units allocated to this key. |
| `X-Mira-Quota-Used` | Cumulative quota units consumed in the current period. |
| `X-Mira-Quota-Remaining` | Units left before requests are blocked with `429 QUOTA_EXCEEDED`. |
| `X-Mira-Units-Charged` | Exact units deducted by this specific call. |

---

## 6. Error Codes & Troubleshooting

Errors return JSON in Deepgram’s standard shape:

```json
{
  "err_code": "QUOTA_EXCEEDED",
  "err_msg": "Quota exceeded (500/500 units used). Top up your Mira API quota to continue.",
  "request_id": "d8f0..."
}
```

| HTTP | `err_code` | Meaning & How to Fix |
| --- | --- | --- |
| `400` | `INVALID_JSON` / upstream `400` | Request payload or query parameter is malformed. Check JSON syntax and audio `Content-Type`. |
| `401` | `MISSING_API_KEY` | No key sent. Pass `Authorization: Token mira_sk_your_api_key`. |
| `401` | `INVALID_API_KEY` | Key doesn’t exist or doesn’t start with `mira_sk_`. Check for typos or extra whitespace. |
| `401` | `API_KEY_REVOKED` | Key was permanently revoked. Request a new key from the Mira admin. |
| `403` | `API_KEY_PAUSED` | Key is temporarily paused (e.g. awaiting payment). Contact admin to resume. |
| `403` | `ENDPOINT_NOT_ALLOWED` | Attempted a blocked or unsupported path such as `/projects`, `/keys`, or `/balances`. |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds the limit (25 MB for `/listen`, `/speak`, `/read`; 4 KB for `/auth/grant`). |
| `429` | `QUOTA_EXCEEDED` | All allocated units are used. Top up your quota pack or ask the admin to reset/increase it. |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests in the last 60 seconds. Wait and retry with exponential backoff. |
| `503` | `MIRA_API_DISABLED` | Developer API is temporarily switched off by the admin. |
| `503` | `MIRA_UPSTREAM_ERROR` | Speech engine is temporarily unavailable. Retry after a short delay. |
| `504` | `MIRA_UPSTREAM_TIMEOUT` | Upstream request timed out. Retry or split large audio files into smaller chunks. |
