import type { Metadata } from "next";
import Link from "next/link";
import { ApiDocsInteractive } from "@/components/docs/ApiDocsInteractive";
import { Logo } from "@/components/Logo";

export const metadata: Metadata = {
  title: "Mira API Documentation",
  description: "How Mira API keys are issued, called, secured, and metered per quota.",
};

const TOC = [
  { href: "#overview", label: "Overview" },
  { href: "#keys", label: "How keys are issued" },
  { href: "#auth", label: "Authentication" },
  { href: "#endpoints", label: "Calling endpoints" },
  { href: "#quotas", label: "What quotas mean" },
  { href: "#headers", label: "Response headers" },
  { href: "#errors", label: "Error codes" },
  { href: "#security", label: "Best practices" },
] as const;

const ERROR_ROWS = [
  ["400", "INVALID_JSON", "Request body or query parameter is malformed. Check JSON syntax and Content-Type."],
  ["401", "MISSING_API_KEY", "Missing key header. Pass Authorization: Token mira_sk_your_api_key."],
  ["401", "INVALID_API_KEY", "Key not found or doesn’t start with mira_sk_. Verify for typos."],
  ["401", "API_KEY_REVOKED", "Key was permanently revoked. Request a new key."],
  ["403", "API_KEY_PAUSED", "Key is paused (e.g. awaiting payment). Contact admin to resume."],
  ["403", "ENDPOINT_NOT_ALLOWED", "Blocked path such as /projects, /keys, /balances, or /manage."],
  ["413", "PAYLOAD_TOO_LARGE", "Payload exceeds limit (25 MB for media/text; 4 KB for /auth/grant)."],
  ["429", "QUOTA_EXCEEDED", "All allocated units used. Top up or ask the admin to increase/reset quota."],
  ["429", "RATE_LIMIT_EXCEEDED", "Exceeded requests/minute (default 60 RPM). Retry with backoff."],
  ["503", "MIRA_API_DISABLED", "Developer API is temporarily paused by the admin."],
  ["503", "MIRA_UPSTREAM_ERROR", "Speech engine temporarily unavailable. Retry shortly."],
  ["504", "MIRA_UPSTREAM_TIMEOUT", "Request timed out. Retry or split longer audio into smaller chunks."],
] as const;

export default function ApiDocsPage() {
  return (
    <div className="min-h-screen bg-canvas text-ink">
      {/* Top nav */}
      <header className="sticky top-0 z-20 border-b border-line bg-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex items-center gap-3">
            <Link href="/" className="transition-opacity hover:opacity-75">
              <Logo />
            </Link>
            <span className="chip text-[12px] font-semibold">API Docs</span>
          </div>
          <nav aria-label="Documentation navigation" className="flex items-center gap-2 sm:gap-4">
            <Link href="/#developers" className="text-[14px] font-medium text-ink-2 hover:text-ink max-sm:hidden">
              Pricing
            </Link>
            <Link href="/settings#api" className="btn btn-sm btn-secondary">
              Request API key
            </Link>
            <Link href="/login" className="text-[14px] font-medium text-ink-2 hover:text-ink max-sm:hidden">
              Sign in
            </Link>
          </nav>
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-10 sm:px-8 lg:grid-cols-[220px_1fr] lg:py-14">
        {/* Sidebar TOC */}
        <aside className="max-lg:hidden">
          <nav aria-label="On this page" className="sticky top-24">
            <p className="eyebrow mb-3">On this page</p>
            <ul className="flex flex-col gap-1 border-l border-line pl-3 text-[14px]">
              {TOC.map((item) => (
                <li key={item.href}>
                  <a href={item.href} className="block py-1 text-ink-3 transition hover:text-ink">
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        {/* Main content */}
        <main className="flex min-w-0 flex-col gap-12">
          {/* Overview */}
          <section id="overview" className="scroll-mt-24">
            <p className="eyebrow">Mira API for Developers</p>
            <h1 className="mt-2 text-[34px] font-semibold leading-tight tracking-[-0.03em] sm:text-[44px]">
              API Documentation
            </h1>
            <p className="mt-4 max-w-2xl text-[17px] leading-relaxed text-ink-2">
              Use branded <strong>Mira API keys</strong> (<code>mira_sk_…</code>) to run Deepgram-compatible{" "}
              <code>POST</code> and <code>GET</code> requests for speech-to-text, natural voices, text intelligence, and live
              streaming tokens — billed transparently per quota in Naira (<code>₦</code>).
            </p>
            <div className="mt-6 grid gap-3 sm:grid-cols-3">
              <div className="card p-4">
                <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-3">Base path</p>
                <code className="mt-1 block text-[15px] font-semibold">/api/v1/*</code>
              </div>
              <div className="card p-4">
                <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-3">Auth header</p>
                <code className="mt-1 block text-[14px] font-semibold">Token mira_sk_…</code>
              </div>
              <div className="card p-4">
                <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-3">Default currency</p>
                <p className="mt-1 text-[15px] font-semibold">Nigerian Naira (₦)</p>
              </div>
            </div>
          </section>

          {/* How keys are issued */}
          <section id="keys" className="scroll-mt-24">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">How keys are issued &amp; managed</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
              Every developer gets their own Mira API key with an individual quota, price, payment status, and rate limit.
            </p>
            <ol className="mt-5 grid gap-4 sm:grid-cols-3">
              <li className="card p-5">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-ink text-[13px] font-semibold text-white">
                  1
                </span>
                <h3 className="mt-3 text-[16px] font-semibold">Sign in &amp; request a pack</h3>
                <p className="mt-1.5 text-[14px] text-ink-3">
                  Sign in to Mira and open <strong>Settings → Developer API</strong> to request a quota pack tied to your account.
                </p>
              </li>
              <li className="card p-5">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-ink text-[13px] font-semibold text-white">
                  2
                </span>
                <h3 className="mt-3 text-[16px] font-semibold">Admin approves &amp; issues</h3>
                <p className="mt-1.5 text-[14px] text-ink-3">
                  Mira generates a <code>mira_sk_…</code> key once, stores only its SHA-256 hash, and shares it securely.
                </p>
              </li>
              <li className="card p-5">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-ink text-[13px] font-semibold text-white">
                  3
                </span>
                <h3 className="mt-3 text-[16px] font-semibold">Top up, pause, or rotate</h3>
                <p className="mt-1.5 text-[14px] text-ink-3">
                  Admins can add quota units, reset usage, pause unpaid keys, or rotate secrets without losing history.
                </p>
              </li>
            </ol>

            <div className="card mt-5 overflow-hidden">
              <table className="w-full text-left text-[14px]">
                <thead className="border-b border-line bg-sunken/60 text-[12px] uppercase tracking-[0.05em] text-ink-3">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Status</th>
                    <th scope="col" className="px-5 py-2.5 font-semibold">What happens when called</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  <tr>
                    <td className="px-5 py-3">
                      <span className="inline-flex h-6 items-center rounded-full bg-success-soft px-2.5 text-[12px] font-semibold text-success">
                        active
                      </span>
                    </td>
                    <td className="px-5 py-3 text-ink-2">Calls succeed normally until the key reaches its quota limit.</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3">
                      <span className="inline-flex h-6 items-center rounded-full bg-warn-soft px-2.5 text-[12px] font-semibold text-warn">
                        paused
                      </span>
                    </td>
                    <td className="px-5 py-3 text-ink-2">Returns <code>403 API_KEY_PAUSED</code>. Quota and logs are kept so it can be resumed anytime.</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3">
                      <span className="inline-flex h-6 items-center rounded-full bg-danger-soft px-2.5 text-[12px] font-semibold text-danger">
                        revoked
                      </span>
                    </td>
                    <td className="px-5 py-3 text-ink-2">Permanently disabled (<code>401 API_KEY_REVOKED</code>). Usage logs remain for billing.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* Authentication */}
          <section id="auth" className="scroll-mt-24">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Authentication</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
              Send your Mira API key in the <code>Authorization</code> header (the exact same scheme used by Deepgram):
            </p>
            <pre className="mt-4 overflow-x-auto rounded-2xl bg-[#111113] p-4 text-[13.5px] text-[#f5f5f7]">
              <code>Authorization: Token mira_sk_your_api_key</code>
            </pre>
            <p className="mt-3 text-[14px] text-ink-3">
              Mira also accepts <code className="rounded bg-sunken px-1">Authorization: Bearer mira_sk_…</code> and{" "}
              <code className="rounded bg-sunken px-1">x-mira-api-key: mira_sk_…</code>.
            </p>
          </section>

          {/* Calling endpoints */}
          <section id="endpoints" className="scroll-mt-24">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Calling endpoints</h2>
            <p className="mb-5 mt-2 text-[15px] leading-relaxed text-ink-2">
              Every endpoint mirrors Deepgram’s exact request and response format. Switch languages below to copy a working snippet.
            </p>
            <ApiDocsInteractive />
          </section>

          {/* What quotas mean */}
          <section id="quotas" className="scroll-mt-24">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">What quotas mean &amp; pricing</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
              Each key is assigned a quota measured in <strong>units</strong>. Successful requests atomically deduct units from
              your remaining balance. Failed calls (<code>4xx</code> / <code>5xx</code>) and quota lookups cost <strong>0 units</strong>.
            </p>
            <div className="card mt-5 overflow-hidden">
              <table className="w-full text-left text-[14px]">
                <thead className="border-b border-line bg-sunken/60 text-[12px] uppercase tracking-[0.05em] text-ink-3">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Endpoint</th>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Formula</th>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Example</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  <tr>
                    <td className="px-5 py-3"><code>POST /api/v1/listen</code></td>
                    <td className="px-5 py-3 text-ink-2">1 unit / started minute (min 1)</td>
                    <td className="px-5 py-3 text-ink-3">42 s → 1 unit · 2 m 15 s → 3 units</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3"><code>POST /api/v1/speak</code></td>
                    <td className="px-5 py-3 text-ink-2">1 unit / 1,000 chars (min 1)</td>
                    <td className="px-5 py-3 text-ink-3">450 chars → 1 unit · 2,300 → 3 units</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3"><code>POST /api/v1/read</code></td>
                    <td className="px-5 py-3 text-ink-2">1 unit / 1,000 chars (min 1)</td>
                    <td className="px-5 py-3 text-ink-3">1,200 chars → 2 units</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3"><code>POST /api/v1/auth/grant</code></td>
                    <td className="px-5 py-3 text-ink-2">1 unit / token</td>
                    <td className="px-5 py-3 text-ink-3">30 s live token → 1 unit</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3"><code>GET /api/v1/models</code></td>
                    <td className="px-5 py-3 text-ink-2">1 unit / request</td>
                    <td className="px-5 py-3 text-ink-3">Model catalog → 1 unit</td>
                  </tr>
                  <tr>
                    <td className="px-5 py-3"><code>GET /api/v1/usage</code></td>
                    <td className="px-5 py-3 font-semibold text-success">0 units (Free)</td>
                    <td className="px-5 py-3 text-ink-3">Check balance anytime</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="card p-5">
                <p className="text-[13px] font-semibold text-ink-3">Starter</p>
                <p className="mt-1 text-[26px] font-semibold tracking-[-0.03em]">₦15,000</p>
                <p className="mt-1 text-[14px] text-ink-2">500 quota units</p>
              </div>
              <div className="card p-5 ring-2 ring-accent">
                <p className="text-[13px] font-semibold text-accent">Growth</p>
                <p className="mt-1 text-[26px] font-semibold tracking-[-0.03em]">₦60,000</p>
                <p className="mt-1 text-[14px] text-ink-2">2,500 quota units</p>
              </div>
              <div className="card p-5">
                <p className="text-[13px] font-semibold text-ink-3">Scale</p>
                <p className="mt-1 text-[26px] font-semibold tracking-[-0.03em]">Custom</p>
                <p className="mt-1 text-[14px] text-ink-2">10,000+ quota units</p>
              </div>
            </div>
          </section>

          {/* Response headers */}
          <section id="headers" className="scroll-mt-24">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Response headers</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
              Every response from <code>/api/v1/*</code> includes real-time quota headers so your app can alert or top up before
              hitting zero:
            </p>
            <div className="card mt-4 overflow-hidden">
              <table className="w-full text-left text-[14px]">
                <thead className="border-b border-line bg-sunken/60 text-[12px] uppercase tracking-[0.05em] text-ink-3">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Header</th>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  <tr><td className="px-5 py-3"><code>X-Mira-Request-Id</code></td><td className="px-5 py-3 text-ink-2">Unique request trace ID for support debugging.</td></tr>
                  <tr><td className="px-5 py-3"><code>X-Mira-Quota-Limit</code></td><td className="px-5 py-3 text-ink-2">Total quota units allocated to this key.</td></tr>
                  <tr><td className="px-5 py-3"><code>X-Mira-Quota-Used</code></td><td className="px-5 py-3 text-ink-2">Total quota units consumed in the current period.</td></tr>
                  <tr><td className="px-5 py-3"><code>X-Mira-Quota-Remaining</code></td><td className="px-5 py-3 text-ink-2">Remaining units available before <code>429 QUOTA_EXCEEDED</code>.</td></tr>
                  <tr><td className="px-5 py-3"><code>X-Mira-Units-Charged</code></td><td className="px-5 py-3 text-ink-2">Exact number of units deducted by this call.</td></tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* Error codes */}
          <section id="errors" className="scroll-mt-24">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Error codes</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
              Errors return Deepgram-compatible JSON containing <code>err_code</code>, <code>err_msg</code>, and{" "}
              <code>request_id</code>.
            </p>
            <div className="card mt-4 overflow-x-auto">
              <table className="w-full min-w-[580px] text-left text-[14px]">
                <thead className="border-b border-line bg-sunken/60 text-[12px] uppercase tracking-[0.05em] text-ink-3">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-semibold">HTTP</th>
                    <th scope="col" className="px-5 py-2.5 font-semibold">err_code</th>
                    <th scope="col" className="px-5 py-2.5 font-semibold">Meaning &amp; fix</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {ERROR_ROWS.map(([status, code, msg]) => (
                    <tr key={`${status}-${code}`}>
                      <td className="px-5 py-3 font-semibold tabular-nums">{status}</td>
                      <td className="px-5 py-3"><code className="text-[12.5px]">{code}</code></td>
                      <td className="px-5 py-3 text-ink-2">{msg}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Security */}
          <section id="security" className="scroll-mt-24 pb-8">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Best practices</h2>
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              <li className="card p-5">
                <h3 className="text-[15px] font-semibold">Keep keys on your server</h3>
                <p className="mt-1 text-[14px] text-ink-3">
                  Store <code>mira_sk_…</code> in environment variables. For browser live streaming, mint a 30 s token via{" "}
                  <code>/api/v1/auth/grant</code>.
                </p>
              </li>
              <li className="card p-5">
                <h3 className="text-[15px] font-semibold">Monitor quota headers</h3>
                <p className="mt-1 text-[14px] text-ink-3">
                  Read <code>X-Mira-Quota-Remaining</code> or poll <code>GET /api/v1/usage</code> (free) to top up before traffic stops.
                </p>
              </li>
              <li className="card p-5">
                <h3 className="text-[15px] font-semibold">Respect rate limits</h3>
                <p className="mt-1 text-[14px] text-ink-3">
                  Default is 60 requests/min per key. If you receive <code>429 RATE_LIMIT_EXCEEDED</code>, retry with exponential backoff.
                </p>
              </li>
              <li className="card p-5">
                <h3 className="text-[15px] font-semibold">Rotate if exposed</h3>
                <p className="mt-1 text-[14px] text-ink-3">
                  If a key leaks, ask the Mira admin to rotate it immediately. Your quota and billing stay intact on the new secret.
                </p>
              </li>
            </ul>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/settings#api" className="btn btn-md btn-primary">
                Request a Mira API key
              </Link>
              <Link href="/" className="btn btn-md btn-ghost">
                Back to Mira
              </Link>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
