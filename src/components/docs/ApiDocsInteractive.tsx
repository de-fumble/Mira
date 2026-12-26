"use client";

import { Check, Copy } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

type Lang = "curl" | "js" | "python";

const LANG_LABELS: Record<Lang, string> = {
  curl: "cURL",
  js: "JavaScript",
  python: "Python",
};

type Snippet = {
  id: string;
  method: "POST" | "GET";
  endpoint: string;
  title: string;
  description: string;
  cost: string;
  code: Record<Lang, (origin: string) => string>;
  sampleResponse?: string;
};

const SNIPPETS: Snippet[] = [
  {
    id: "listen",
    method: "POST",
    endpoint: "/api/v1/listen",
    title: "Transcribe audio",
    description: "Send raw audio (up to 25 MB) or JSON { \"url\": \"https://...\" } with standard Deepgram query params like model=nova-3 and smart_format=true.",
    cost: "1 unit / started min",
    code: {
      curl: (origin) => `curl -X POST "${origin}/api/v1/listen?model=nova-3&smart_format=true" \\
  -H "Authorization: Token mira_sk_your_api_key" \\
  -H "Content-Type: audio/wav" \\
  --data-binary @recording.wav`,
      js: (origin) => `import fs from "node:fs";

const audio = fs.readFileSync("recording.wav");
const res = await fetch(
  "${origin}/api/v1/listen?model=nova-3&smart_format=true",
  {
    method: "POST",
    headers: {
      Authorization: \`Token \${process.env.MIRA_API_KEY}\`,
      "Content-Type": "audio/wav",
    },
    body: audio,
  }
);

const data = await res.json();
console.log(data.results.channels[0].alternatives[0].transcript);
console.log("Remaining:", res.headers.get("X-Mira-Quota-Remaining"));`,
      python: (origin) => `import os, requests

with open("recording.wav", "rb") as f:
    res = requests.post(
        "${origin}/api/v1/listen",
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
print("Remaining:", res.headers.get("X-Mira-Quota-Remaining"))`,
    },
    sampleResponse: `{
  "metadata": { "duration": 42.6, "channels": 1 },
  "results": {
    "channels": [{
      "alternatives": [{
        "transcript": "Revenue grew 18% above target."
      }]
    }]
  }
}`,
  },
  {
    id: "speak",
    method: "POST",
    endpoint: "/api/v1/speak",
    title: "Text-to-speech",
    description: "Synthesize natural Aura-2 voices and stream back MP3/audio bytes.",
    cost: "1 unit / 1,000 chars",
    code: {
      curl: (origin) => `curl -X POST "${origin}/api/v1/speak?model=aura-2-athena-en" \\
  -H "Authorization: Token mira_sk_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Hello from Mira API."}' \\
  --output speech.mp3`,
      js: (origin) => `const res = await fetch("${origin}/api/v1/speak?model=aura-2-athena-en", {
  method: "POST",
  headers: {
    Authorization: \`Token \${process.env.MIRA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ text: "Hello from Mira API." }),
});

const mp3 = Buffer.from(await res.arrayBuffer());`,
      python: (origin) => `import os, requests

res = requests.post(
    "${origin}/api/v1/speak",
    params={"model": "aura-2-athena-en"},
    headers={
        "Authorization": f"Token {os.environ['MIRA_API_KEY']}",
        "Content-Type": "application/json",
    },
    json={"text": "Hello from Mira API."},
)
res.raise_for_status()
open("speech.mp3", "wb").write(res.content)`,
    },
  },
  {
    id: "read",
    method: "POST",
    endpoint: "/api/v1/read",
    title: "Text intelligence",
    description: "Summarize text, detect sentiment, or extract topics using standard Deepgram parameters.",
    cost: "1 unit / 1,000 chars",
    code: {
      curl: (origin) => `curl -X POST "${origin}/api/v1/read?summarize=v2&sentiment=true" \\
  -H "Authorization: Token mira_sk_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Quarterly revenue grew 18% above target."}'`,
      js: (origin) => `const res = await fetch("${origin}/api/v1/read?summarize=v2&sentiment=true", {
  method: "POST",
  headers: {
    Authorization: \`Token \${process.env.MIRA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ text: "Quarterly revenue grew 18% above target." }),
});
const result = await res.json();`,
      python: (origin) => `import os, requests

res = requests.post(
    "${origin}/api/v1/read",
    params={"summarize": "v2", "sentiment": "true"},
    headers={
        "Authorization": f"Token {os.environ['MIRA_API_KEY']}",
        "Content-Type": "application/json",
    },
    json={"text": "Quarterly revenue grew 18% above target."},
)
print(res.json())`,
    },
  },
  {
    id: "grant",
    method: "POST",
    endpoint: "/api/v1/auth/grant",
    title: "Live streaming token",
    description: "Mint a short-lived token (10–60 s, default 30 s) on your backend so browsers can stream live audio without seeing your mira_sk_ key.",
    cost: "1 unit / token",
    code: {
      curl: (origin) => `curl -X POST "${origin}/api/v1/auth/grant" \\
  -H "Authorization: Token mira_sk_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{"ttl_seconds":30}'`,
      js: (origin) => `const res = await fetch("${origin}/api/v1/auth/grant", {
  method: "POST",
  headers: {
    Authorization: \`Token \${process.env.MIRA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ ttl_seconds: 30 }),
});
const { access_token, expires_in } = await res.json();`,
      python: (origin) => `import os, requests

res = requests.post(
    "${origin}/api/v1/auth/grant",
    headers={
        "Authorization": f"Token {os.environ['MIRA_API_KEY']}",
        "Content-Type": "application/json",
    },
    json={"ttl_seconds": 30},
)
print(res.json())`,
    },
    sampleResponse: `{
  "access_token": "eyJhbGciOi...",
  "expires_in": 30
}`,
  },
  {
    id: "models",
    method: "GET",
    endpoint: "/api/v1/models",
    title: "List available models",
    description: "Inspect available speech-to-text and voice models. Also supports GET /api/v1/models/:id.",
    cost: "1 unit / call",
    code: {
      curl: (origin) => `curl "${origin}/api/v1/models" \\
  -H "Authorization: Token mira_sk_your_api_key"`,
      js: (origin) => `const res = await fetch("${origin}/api/v1/models", {
  headers: { Authorization: \`Token \${process.env.MIRA_API_KEY}\` },
});
const models = await res.json();`,
      python: (origin) => `import os, requests

res = requests.get(
    "${origin}/api/v1/models",
    headers={"Authorization": f"Token {os.environ['MIRA_API_KEY']}"},
)
print(res.json())`,
    },
  },
  {
    id: "usage",
    method: "GET",
    endpoint: "/api/v1/usage",
    title: "Check quota & billing",
    description: "Free self-service lookup for remaining quota units, lifetime calls, and payment status. Alias: /api/v1/quota.",
    cost: "Free (0 units)",
    code: {
      curl: (origin) => `curl "${origin}/api/v1/usage" \\
  -H "Authorization: Token mira_sk_your_api_key"`,
      js: (origin) => `const res = await fetch("${origin}/api/v1/usage", {
  headers: { Authorization: \`Token \${process.env.MIRA_API_KEY}\` },
});
const usage = await res.json();
console.log(usage.quota.remaining);`,
      python: (origin) => `import os, requests

res = requests.get(
    "${origin}/api/v1/usage",
    headers={"Authorization": f"Token {os.environ['MIRA_API_KEY']}"},
)
print(res.json()["quota"]["remaining"])`,
    },
    sampleResponse: `{
  "key_prefix": "mira_sk_a1b2c3d4…",
  "status": "active",
  "quota": { "limit": 500, "used": 12, "remaining": 488 },
  "billing": {
    "amount": 15000,
    "currency": "NGN",
    "type": "per_quota",
    "payment_status": "paid"
  }
}`,
  },
];

const emptySubscribe = () => () => {};
const getClientOrigin = () =>
  window.location.protocol.startsWith("http") ? window.location.origin : "https://your-mira-domain";
const getServerOrigin = () => "https://your-mira-domain";

export function ApiDocsInteractive() {
  const [lang, setLang] = useState<Lang>("curl");
  const origin = useSyncExternalStore(emptySubscribe, getClientOrigin, getServerOrigin);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-ink-3">
          Base URL: <code className="rounded bg-sunken px-1.5 py-0.5 text-[13px] text-ink">{origin}/api/v1</code>
        </p>
        <div role="tablist" aria-label="Code language" className="inline-flex rounded-full bg-sunken p-1">
          {(Object.keys(LANG_LABELS) as Lang[]).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={lang === key}
              onClick={() => setLang(key)}
              className={`h-8 rounded-full px-3.5 text-[13px] font-semibold transition ${
                lang === key
                  ? "bg-surface text-ink shadow-[0_1px_3px_rgb(0_0_0/0.12)]"
                  : "text-ink-3 hover:text-ink"
              }`}
            >
              {LANG_LABELS[key]}
            </button>
          ))}
        </div>
      </div>

      {SNIPPETS.map((s) => {
        const text = s.code[lang](origin);
        const copied = copiedId === s.id;
        return (
          <article key={s.id} className="card overflow-hidden p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    s.method === "POST" ? "bg-accent-soft text-accent" : "bg-success-soft text-success"
                  }`}
                >
                  {s.method}
                </span>
                <code className="text-[15px] font-semibold text-ink">{s.endpoint}</code>
                <span className="text-[14px] text-ink-3">· {s.title}</span>
              </div>
              <span className="chip text-[12px] font-semibold">{s.cost}</span>
            </div>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{s.description}</p>

            <div className="relative mt-4 overflow-hidden rounded-2xl bg-[#111113] text-[#f5f5f7]">
              <button
                type="button"
                onClick={() => copy(s.id, text)}
                aria-label={`Copy ${s.endpoint} ${LANG_LABELS[lang]} snippet`}
                className="absolute right-3 top-3 inline-flex h-8 items-center gap-1.5 rounded-full bg-white/10 px-3 text-[12px] font-semibold text-white transition hover:bg-white/20"
              >
                {copied ? <Check aria-hidden className="h-3.5 w-3.5 text-[#7ee787]" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
                {copied ? "Copied" : "Copy"}
              </button>
              <pre className="overflow-x-auto p-4 pr-24 text-[13px] leading-relaxed">
                <code>{text}</code>
              </pre>
              {s.sampleResponse && (
                <div className="border-t border-white/10 bg-black/35 p-4">
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#a1a1a6]">Sample 200 response</p>
                  <pre className="overflow-x-auto text-[12.5px] leading-relaxed text-[#d1d1d6]">
                    <code>{s.sampleResponse}</code>
                  </pre>
                </div>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
