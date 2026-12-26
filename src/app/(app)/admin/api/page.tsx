import { Activity, CreditCard, Gauge, KeyRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ApiKeysManager } from "@/components/admin/ApiKeysManager";
import { BarChart } from "@/components/admin/BarChart";
import { FeatureSwitch } from "@/components/admin/FeatureSwitch";
import { Notice } from "@/components/ui";
import { requireAdmin } from "@/lib/admin";
import { getDeveloperApiStats } from "@/lib/developer-api";
import { API_PAYSTACK_PACKS, formatApiPrice } from "@/lib/developer-api-format";
import { getFeatures } from "@/lib/features";
import { formatShortDate, formatTime, getClock } from "@/lib/time";

export const metadata: Metadata = { title: "Developer API · Admin" };

export default function AdminDeveloperApiPage() {
  return (
    <Suspense fallback={<ApiSkeleton />}>
      <DeveloperApiView />
    </Suspense>
  );
}

const ENDPOINTS = [
  { method: "POST", path: "/api/v1/listen", rule: "1 unit / min audio" },
  { method: "POST", path: "/api/v1/speak", rule: "1 unit / 1k chars" },
  { method: "POST", path: "/api/v1/read", rule: "1 unit / 1k chars" },
  { method: "POST", path: "/api/v1/auth/grant", rule: "1 unit / live token" },
  { method: "GET", path: "/api/v1/models", rule: "1 unit / request" },
  { method: "GET", path: "/api/v1/usage", rule: "Free" },
] as const;

async function DeveloperApiView() {
  await requireAdmin();
  const clock = await getClock();
  const [stats, features] = await Promise.all([getDeveloperApiStats(clock), getFeatures()]);
  const { summary } = stats;
  const n = (v: number) => v.toLocaleString(clock.locale);

  const paidParts: string[] = [];
  if (summary.paidNgn > 0 || summary.paidUsd === 0) paidParts.push(formatApiPrice(summary.paidNgn, "NGN"));
  if (summary.paidUsd > 0) paidParts.push(formatApiPrice(summary.paidUsd, "USD"));

  const unpaidParts: string[] = [];
  if (summary.unpaidNgn > 0) unpaidParts.push(formatApiPrice(summary.unpaidNgn, "NGN"));
  if (summary.unpaidUsd > 0) unpaidParts.push(formatApiPrice(summary.unpaidUsd, "USD"));

  const quotaPct = summary.totalQuotaLimit > 0 ? Math.round((summary.totalQuotaUsed / summary.totalQuotaLimit) * 100) : 0;
  const paystackReady = Boolean(process.env.PAYSTACK_SECRET_KEY);

  return (
    <div className="flex flex-col gap-5">
      {stats.missing && (
        <Notice tone="warn" title="One-time setup needed">
          Run <code className="rounded bg-surface px-1">supabase/migrations/0009_developer_api.sql</code> in Supabase →{" "}
          <strong>SQL Editor → New query</strong> and click <strong>Run</strong> to enable Mira API keys, quotas, and access requests.
        </Notice>
      )}

      {!features.developer_api && (
        <Notice
          tone="info"
          title="Developer API is currently switched off"
          action={
            <Link href="/admin/features" className="text-[14px] font-semibold text-accent hover:underline">
              Turn it on in Features →
            </Link>
          }
        >
          External requests to <code>/api/v1/*</code> return 503 until you re-enable the switch.
        </Notice>
      )}

      {/* Paystack API paywall toggle */}
      <section aria-labelledby="api-paywall-card" className="card p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="api-paywall-card" className="flex items-center gap-2 text-[16px] font-semibold">
                <CreditCard aria-hidden className="h-4 w-4 text-ink-2" />
                API Paystack paywall
              </h2>
              <span
                className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${
                  features.api_paywall ? "bg-success-soft text-success" : "bg-sunken text-ink-2"
                }`}
              >
                {features.api_paywall ? "Paywall on" : "Free requests"}
              </span>
            </div>
            <p className="mt-1.5 max-w-2xl text-[14px] leading-relaxed text-ink-3">
              When turned <strong>on</strong>, customers must complete a one-time Naira payment via Paystack in{" "}
              <strong>Settings → Developer API</strong> before their Mira API key (or quota top-up) is automatically issued.
              When <strong>off</strong>, customers submit free approval requests instead.
            </p>
          </div>
          <FeatureSwitch
            featureKey="api_paywall"
            label="API Paystack paywall"
            enabled={features.api_paywall}
            disabled={stats.missing}
          />
        </div>

        <ul className="mt-4 grid gap-2.5 border-t border-line pt-4 sm:grid-cols-3">
          {API_PAYSTACK_PACKS.map((pack) => (
            <li key={pack.id} className="flex items-baseline justify-between gap-2 rounded-2xl bg-sunken/70 px-4 py-3 text-[13.5px]">
              <div>
                <p className="font-semibold text-ink">{pack.name}</p>
                <p className="text-[12px] text-ink-3">{n(pack.quota)} units</p>
              </div>
              <span className="font-semibold tabular-nums text-ink">{formatApiPrice(pack.priceNaira, "NGN")}</span>
            </li>
          ))}
        </ul>

        {!paystackReady && (
          <Notice tone="warn" title="PAYSTACK_SECRET_KEY is not set" className="mt-4">
            Add <code>PAYSTACK_SECRET_KEY</code> to your environment variables before turning on the Paystack paywall so checkouts work properly.
          </Notice>
        )}
      </section>

      {/* KPIs */}
      <ul className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
        <Kpi
          label="Active API keys"
          value={n(summary.activeKeys)}
          sub={`${n(summary.totalKeys)} total · ${n(summary.pausedKeys)} paused`}
          Icon={KeyRound}
        />
        <Kpi
          label="Paid revenue"
          value={paidParts.join(" + ")}
          sub={unpaidParts.length ? `${unpaidParts.join(" + ")} unpaid` : "no unpaid invoices"}
          Icon={CreditCard}
        />
        <Kpi
          label="Quota used"
          value={n(summary.totalQuotaUsed)}
          sub={`of ${n(summary.totalQuotaLimit)} allocated (${quotaPct}%)`}
          Icon={Gauge}
        />
        <Kpi
          label="Requests (7 days)"
          value={n(summary.requests7d)}
          sub={`${summary.audioMinutesTotal.toFixed(1)} audio min all time`}
          Icon={Activity}
        />
      </ul>

      {/* Traffic + Metering reference */}
      <div className="grid gap-5 lg:grid-cols-3">
        <section aria-labelledby="api-chart" className="card p-6 lg:col-span-2">
          <div className="mb-5 flex items-baseline justify-between gap-3">
            <h2 id="api-chart" className="text-[15px] font-semibold text-ink-2">
              API requests per day
            </h2>
            <span className="text-[13px] text-ink-3">Last 14 days</span>
          </div>
          <BarChart data={stats.daily} unit="request" />
        </section>

        <section aria-labelledby="metering-ref" className="card flex flex-col p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 id="metering-ref" className="text-[15px] font-semibold text-ink-2">
              Metering &amp; endpoints
            </h2>
            <Link href="/docs" className="text-[13px] font-semibold text-accent hover:underline">
              Read API docs →
            </Link>
          </div>
          <p className="mt-1 text-[13px] text-ink-3">
            Same POST/GET shape as Deepgram. Auth with <code className="rounded bg-sunken px-1">Authorization: Token mira_sk_…</code>
          </p>
          <ul className="mt-4 flex flex-col gap-2 text-[13px]">
            {ENDPOINTS.map((ep) => (
              <li key={ep.path} className="flex items-center justify-between gap-2 rounded-xl bg-sunken/70 px-3 py-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${
                      ep.method === "POST" ? "bg-accent-soft text-accent" : "bg-success-soft text-success"
                    }`}
                  >
                    {ep.method}
                  </span>
                  <code className="truncate text-[12px] text-ink">{ep.path}</code>
                </span>
                <span className="shrink-0 text-[12px] text-ink-3">{ep.rule}</span>
              </li>
            ))}
          </ul>
          <p className="mt-auto pt-4 text-[12px] text-ink-4">
            Admin paths like <code>/projects</code>, <code>/keys</code>, and <code>/balances</code> are blocked automatically.
          </p>
        </section>
      </div>

      {/* Keys + Requests manager */}
      <ApiKeysManager keys={stats.keys} requests={stats.requests} disabled={stats.missing} locale={clock.locale} />

      {/* Recent calls */}
      <section aria-labelledby="recent-api-calls" className="card overflow-hidden">
        <div className="flex items-baseline justify-between gap-3 px-6 pb-3 pt-6">
          <h2 id="recent-api-calls" className="text-[15px] font-semibold text-ink-2">
            Recent API calls
          </h2>
          <span className="text-[13px] text-ink-3">Latest 25 metered calls</span>
        </div>
        {stats.recentLogs.length === 0 ? (
          <p className="px-6 pb-6 text-[14px] text-ink-3">No API requests recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[14px]">
              <thead className="border-y border-line bg-sunken/60 text-[12px] uppercase tracking-[0.05em] text-ink-3">
                <tr>
                  <th scope="col" className="px-6 py-2.5 font-semibold">When</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Developer</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Endpoint</th>
                  <th scope="col" className="px-3 py-2.5 text-center font-semibold">Status</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Units</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Volume</th>
                  <th scope="col" className="px-6 py-2.5 text-right font-semibold">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {stats.recentLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="whitespace-nowrap px-6 py-3 text-ink-2">
                      {formatShortDate(log.created_at, clock)}, {formatTime(log.created_at, clock)}
                    </td>
                    <td className="max-w-[14rem] truncate px-3 py-3">
                      <span className="font-medium text-ink">{log.owner_name}</span>
                      <span className="ml-1.5 text-[12px] text-ink-3">{log.key_prefix}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      <span className="mr-1.5 text-[11px] font-bold text-ink-3">{log.method}</span>
                      <code className="text-[12px]">{log.endpoint}</code>
                    </td>
                    <td className="px-3 py-3 text-center">
                      <span
                        className={`inline-flex h-6 items-center rounded-full px-2 text-[12px] font-semibold ${
                          log.status_code >= 200 && log.status_code < 300
                            ? "bg-success-soft text-success"
                            : log.status_code >= 400 && log.status_code < 500
                              ? "bg-warn-soft text-warn"
                              : "bg-danger-soft text-danger"
                        }`}
                      >
                        {log.status_code}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-semibold">{log.quota_units}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-[13px] text-ink-3">
                      {log.audio_seconds > 0
                        ? `${log.audio_seconds.toFixed(1)}s`
                        : log.characters_count > 0
                          ? `${n(log.characters_count)} ch`
                          : "—"}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3 text-right text-[13px] text-ink-3">{log.latency_ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Kpi({ label, value, sub, Icon }: { label: string; value: string; sub: string; Icon: typeof KeyRound }) {
  return (
    <li className="card p-5">
      <p className="flex items-center gap-2 text-[13px] font-medium text-ink-3">
        <Icon aria-hidden className="h-4 w-4" />
        {label}
      </p>
      <p className="mt-2 truncate text-[28px] font-semibold leading-none tracking-[-0.03em] tabular-nums">{value}</p>
      <p className="mt-2 text-[13px] text-ink-3">{sub}</p>
    </li>
  );
}

function ApiSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading Developer API" className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="card space-y-3 p-5">
            <div className="skeleton h-3.5 w-24" />
            <div className="skeleton h-8 w-20" />
            <div className="skeleton h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="card h-72 p-6 lg:col-span-2">
          <div className="skeleton h-full w-full" />
        </div>
        <div className="card h-72 p-6">
          <div className="skeleton h-full w-full" />
        </div>
      </div>
      <div className="card h-80 p-6">
        <div className="skeleton h-full w-full" />
      </div>
    </div>
  );
}
