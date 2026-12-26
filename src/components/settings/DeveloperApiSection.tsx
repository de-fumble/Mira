"use client";

import { Check, Copy, CreditCard, ExternalLink, Lock, RefreshCw, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  clearNewApiKeyCookie,
  rotateOwnApiKey,
  startDeveloperApiCheckout,
  submitDeveloperApiRequest,
} from "@/app/settings-api-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Notice, Spinner } from "@/components/ui";
import {
  API_PAYSTACK_PACKS,
  BILLING_TYPE_LABELS,
  DEFAULT_USD_TO_NGN_RATE,
  PAYMENT_STATUS_LABELS,
  formatApiPrice,
  formatApiPriceInNaira,
  type ApiAccessRequestRecord,
  type ApiKeyRecord,
  type ApiKeyStatus,
  type ApiPaystackPackId,
  type ApiPaymentStatus,
  type ApiRequestStatus,
  type ApiUsageLogRecord,
} from "@/lib/developer-api-format";

const PAYSTACK_ERRORS: Record<string, string> = {
  declined: "The Paystack payment didn’t go through. No key was issued.",
  verify: "We couldn’t verify your payment with Paystack. If you were charged, please contact support.",
  mismatch: "That payment belongs to a different Mira account.",
  missing: "We didn’t receive a payment reference from Paystack.",
  save: "Your payment went through, but we couldn’t save the key. Any charge has been refunded.",
  key_missing: "The selected API key couldn’t be topped up. Any charge has been refunded.",
  setup: "Paystack checkout isn’t fully configured right now. Please try again later.",
};

const QUOTA_OPTIONS = [
  { value: 500, label: "Starter — 500 units (₦15,000)" },
  { value: 2500, label: "Growth — 2,500 units (₦60,000)" },
  { value: 10000, label: "Scale — 10,000 units (Custom)" },
  { value: 25000, label: "Enterprise — 25,000+ units (Custom)" },
] as const;

export function DeveloperApiSection({
  email,
  defaultName,
  defaultQuota = 500,
  missing,
  apiEnabled,
  apiPaywall = false,
  paystackReady = true,
  apiNotice,
  initialRevealedKey = null,
  keys,
  requests,
  recentLogs,
  locale,
  usdToNgnRate = DEFAULT_USD_TO_NGN_RATE,
}: {
  email: string;
  defaultName: string;
  defaultQuota?: number;
  missing: boolean;
  apiEnabled: boolean;
  apiPaywall?: boolean;
  paystackReady?: boolean;
  apiNotice?: { paid: boolean; topup: boolean; error: string | null };
  initialRevealedKey?: { rawKey: string; label: string } | null;
  keys: ApiKeyRecord[];
  requests: ApiAccessRequestRecord[];
  recentLogs: ApiUsageLogRecord[];
  locale: string;
  usdToNgnRate?: number;
}) {
  const initialQuota = QUOTA_OPTIONS.some((q) => q.value === defaultQuota) ? defaultQuota : 500;
  const initialPack: ApiPaystackPackId =
    API_PAYSTACK_PACKS.find((p) => p.quota === defaultQuota)?.id ?? "starter";
  const topUpKeys = keys.filter((k) => k.status !== "revoked");

  const [name, setName] = useState(defaultName);
  const [label, setLabel] = useState("");
  const [company, setCompany] = useState("");
  const [requestedQuota, setRequestedQuota] = useState<number>(initialQuota);
  const [selectedPackId, setSelectedPackId] = useState<ApiPaystackPackId>(initialPack);
  const [checkoutMode, setCheckoutMode] = useState<"new" | "topup">("new");
  const [topUpKeyId, setTopUpKeyId] = useState<string>(topUpKeys[0]?.id ?? "");
  const [useCase, setUseCase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [rotateTarget, setRotateTarget] = useState<ApiKeyRecord | null>(null);
  const [revealed, setRevealed] = useState<{ rawKey: string; label: string } | null>(initialRevealedKey);
  const [copied, setCopied] = useState<"key" | "curl" | null>(null);
  const revealRef = useRef<HTMLDialogElement>(null);

  const selectedPack = API_PAYSTACK_PACKS.find((p) => p.id === selectedPackId) ?? API_PAYSTACK_PACKS[0];

  useEffect(() => {
    const dialog = revealRef.current;
    if (!dialog) return;
    if (revealed && !dialog.open) dialog.showModal();
    if (!revealed && dialog.open) dialog.close();
  }, [revealed]);

  const closeReveal = () => {
    setRevealed(null);
    void clearNewApiKeyCookie();
  };

  const handleCheckoutSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setOk(null);
    startTransition(async () => {
      const res = await startDeveloperApiCheckout({
        packId: selectedPackId,
        mode: checkoutMode,
        keyId: checkoutMode === "topup" ? topUpKeyId : undefined,
        name,
        label,
        company,
        useCase,
      });
      if (res?.error) setError(res.error);
    });
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-mira-domain";

  const handleRequestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setOk(null);
    startTransition(async () => {
      const res = await submitDeveloperApiRequest({
        name,
        company,
        useCase,
        requestedQuota,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      setOk(res.message ?? "Request submitted.");
      setCompany("");
      setUseCase("");
    });
  };

  const handleRotateConfirm = () => {
    if (!rotateTarget) return;
    const target = rotateTarget;
    setError(null);
    setOk(null);
    startTransition(async () => {
      const res = await rotateOwnApiKey(target.id);
      setRotateTarget(null);
      if (res.error || !res.rawKey) {
        setError(res.error ?? "Couldn’t rotate your API key.");
        return;
      }
      setCopied(null);
      setRevealed({ rawKey: res.rawKey, label: target.label });
      setOk(`Rotated secret for “${target.label}”. Your previous key stopped working immediately.`);
    });
  };

  const copyText = async (text: string, field: "key" | "curl") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(field);
      setTimeout(() => setCopied((prev) => (prev === field ? null : prev)), 2200);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {missing && (
        <Notice tone="info" title="Developer API isn’t set up yet">
          Once the admin runs the API database migration, your requests and issued Mira API keys will appear here.
        </Notice>
      )}

      {!apiEnabled && (
        <Notice tone="warn" title="Developer API is temporarily paused">
          Requests to <code>/api/v1/*</code> are currently paused by the admin. You can still view your keys and quota below.
        </Notice>
      )}

      {apiNotice?.error && (
        <Notice tone="error" title="Checkout didn’t complete">
          {PAYSTACK_ERRORS[apiNotice.error] ?? "Something went wrong with your payment. Please try again."}
        </Notice>
      )}
      {apiNotice?.paid && (
        <Notice tone="success" title="Payment confirmed — your Mira API key is active">
          Copy your new secret key from the popup if shown, or rotate it anytime below.
        </Notice>
      )}
      {apiNotice?.topup && (
        <Notice tone="success" title="Payment confirmed — quota units added">
          Your updated quota balance is reflected below.
        </Notice>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      {ok && <Notice tone="success">{ok}</Notice>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="chip text-[12px] font-semibold">Currency: NGN (₦)</span>
        <span className="text-[12.5px] text-ink-3">All quotas are billed in Nigerian Naira by default.</span>
      </div>

      {/* Issued API Keys */}
      {keys.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="text-[14px] font-semibold text-ink-2">Your Mira API keys</h3>
          <ul className="flex flex-col gap-3">
            {keys.map((k) => {
              const pct = k.quota_limit > 0 ? Math.min(100, Math.round((k.quota_used / k.quota_limit) * 100)) : k.quota_used > 0 ? 100 : 0;
              const barColor = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warn" : "bg-accent";
              const audioMin = k.audio_seconds > 0 ? (k.audio_seconds / 60).toFixed(1) : "0";
              return (
                <li key={k.id} className="rounded-2xl bg-sunken/70 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">{k.label}</span>
                        <KeyStatusBadge status={k.status} />
                        <PaymentBadge status={k.payment_status} />
                      </div>
                      <code className="mt-1 inline-block rounded bg-surface px-2 py-0.5 text-[12.5px] text-ink-2 shadow-[inset_0_0_0_1px_var(--color-line)]">
                        {k.key_prefix}
                      </code>
                    </div>
                    {k.status === "active" && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setRotateTarget(k)}
                        className="btn btn-sm btn-secondary shrink-0"
                      >
                        <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                        Rotate &amp; reveal
                      </button>
                    )}
                  </div>

                  {/* Quota bar */}
                  <div className="mt-4">
                    <div className="flex items-baseline justify-between gap-2 text-[13px] tabular-nums">
                      <span className="font-semibold text-ink">
                        {k.quota_used.toLocaleString(locale)} / {k.quota_limit.toLocaleString(locale)} units used
                      </span>
                      <span className={pct >= 100 ? "font-semibold text-danger" : pct >= 80 ? "font-semibold text-warn" : "text-ink-3"}>
                        {Math.max(0, k.quota_limit - k.quota_used).toLocaleString(locale)} remaining
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface">
                      <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-[12.5px] sm:grid-cols-3">
                    <div>
                      <dt className="text-ink-3">Billing</dt>
                      <dd className="font-semibold text-ink">
                        {formatApiPriceInNaira(k.price_amount, k.price_currency, usdToNgnRate)}
                        {k.price_currency === "USD" && (
                          <span className="ml-1 font-normal text-ink-3">({formatApiPrice(k.price_amount, "USD")})</span>
                        )}
                        {" · "}
                        {BILLING_TYPE_LABELS[k.billing_type]}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Usage</dt>
                      <dd className="font-medium tabular-nums text-ink-2">
                        {k.requests_count.toLocaleString(locale)} calls · {audioMin} min
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Rate limit</dt>
                      <dd className="font-medium tabular-nums text-ink-2">{k.rate_limit_rpm} req/min</dd>
                    </div>
                  </dl>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Pending / Past Requests */}
      {requests.length > 0 && (
        <div className="flex flex-col gap-2.5">
          <h3 className="text-[14px] font-semibold text-ink-2">API key requests</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[13.5px]">
                <div className="min-w-0">
                  <p className="font-medium text-ink">
                    {r.requested_quota.toLocaleString(locale)} units
                    {r.company ? <span className="text-ink-3"> · {r.company}</span> : null}
                  </p>
                  {r.use_case && <p className="truncate text-[12.5px] text-ink-3">{r.use_case}</p>}
                  <p className="text-[12px] text-ink-4">
                    Requested {new Date(r.created_at).toLocaleDateString(locale)}
                  </p>
                </div>
                <RequestStatusBadge status={r.status} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Paystack Paywall Checkout OR Free Request Form */}
      {apiPaywall ? (
        <form onSubmit={handleCheckoutSubmit} className="flex flex-col gap-4 border-t border-line pt-5">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">
              {checkoutMode === "topup" ? "Top up quota with Paystack" : "Buy a Mira API key with Paystack"}
            </h3>
            <p className="mt-0.5 text-[13px] text-ink-3">
              Pay once in Nigerian Naira (₦) for <span className="font-medium text-ink-2">{email}</span>. Your{" "}
              {checkoutMode === "topup" ? "quota units are added" : "Mira API key is issued"} immediately after payment.
            </p>
          </div>

          {!paystackReady && (
            <Notice tone="warn" title="Paystack checkout isn’t ready yet">
              The admin hasn’t finished setting up Paystack on this server. Please check back shortly.
            </Notice>
          )}

          {topUpKeys.length > 0 && (
            <div role="tablist" aria-label="Checkout type" className="inline-flex w-fit rounded-full bg-sunken p-1">
              {(
                [
                  ["new", "Issue new key"],
                  ["topup", "Top up existing key"],
                ] as const
              ).map(([mode, text]) => (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={checkoutMode === mode}
                  onClick={() => setCheckoutMode(mode)}
                  className={`h-8 rounded-full px-3.5 text-[13px] font-semibold transition ${
                    checkoutMode === mode
                      ? "bg-surface text-ink shadow-[0_1px_3px_rgb(0_0_0/0.12)]"
                      : "text-ink-3 hover:text-ink"
                  }`}
                >
                  {text}
                </button>
              ))}
            </div>
          )}

          {/* Visual Naira pack selector */}
          <div className="grid gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="Choose a quota pack">
            {API_PAYSTACK_PACKS.map((pack) => {
              const active = selectedPackId === pack.id;
              return (
                <button
                  key={pack.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setSelectedPackId(pack.id)}
                  className={`flex flex-col items-start rounded-2xl p-4 text-left transition ${
                    active
                      ? "bg-accent-soft ring-2 ring-accent"
                      : "bg-sunken/70 ring-1 ring-line hover:bg-hover"
                  }`}
                >
                  <span className={`text-[12px] font-semibold ${active ? "text-accent" : "text-ink-3"}`}>
                    {pack.name}
                  </span>
                  <span className="mt-1 text-[20px] font-semibold tracking-[-0.025em] tabular-nums text-ink">
                    {formatApiPrice(pack.priceNaira, "NGN")}
                  </span>
                  <span className="mt-0.5 text-[12.5px] text-ink-2">
                    {pack.quota.toLocaleString(locale)} units
                  </span>
                </button>
              );
            })}
          </div>

          {checkoutMode === "topup" && topUpKeys.length > 0 ? (
            <label className="flex flex-col gap-1.5">
              <span className="label">Key to top up</span>
              <select
                value={topUpKeyId}
                onChange={(e) => setTopUpKeyId(e.target.value)}
                className="field h-11 text-[15px]"
              >
                {topUpKeys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label} ({k.key_prefix}) — {Math.max(0, k.quota_limit - k.quota_used).toLocaleString(locale)} left
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="grid gap-3.5 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="label">Your name</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  placeholder="Adaeze Okafor"
                  className="field h-11 text-[15px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="label">
                  Key label <span className="font-normal text-ink-3">(optional)</span>
                </span>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  maxLength={80}
                  placeholder={`${selectedPack.name} API key`}
                  className="field h-11 text-[15px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="label">
                  Company <span className="font-normal text-ink-3">(optional)</span>
                </span>
                <input
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  maxLength={100}
                  placeholder="Acme Voice Labs"
                  className="field h-11 text-[15px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="label">
                  Use case <span className="font-normal text-ink-3">(optional)</span>
                </span>
                <input
                  value={useCase}
                  onChange={(e) => setUseCase(e.target.value)}
                  maxLength={400}
                  placeholder="Voice notes, call transcription…"
                  className="field h-11 text-[15px]"
                />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="submit" disabled={pending || missing || !paystackReady} className="btn btn-md btn-primary">
              {pending ? <Spinner /> : <CreditCard aria-hidden className="h-4 w-4" />}
              {pending
                ? "Opening Paystack…"
                : checkoutMode === "topup"
                  ? `Pay ${formatApiPrice(selectedPack.priceNaira, "NGN")} & add ${selectedPack.quota.toLocaleString(locale)} units`
                  : `Pay ${formatApiPrice(selectedPack.priceNaira, "NGN")} & get API key`}
            </button>
            <Link href="/docs" className="inline-flex items-center gap-1 text-[14px] font-medium text-accent hover:underline">
              Read API docs
              <ExternalLink aria-hidden className="h-3.5 w-3.5" />
            </Link>
          </div>

          <p className="flex items-start gap-1.5 text-[12px] text-ink-3">
            <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 flex-none" />
            Secure checkout by Paystack in Nigerian Naira (₦). Card, bank transfer, and USSD supported.
          </p>
        </form>
      ) : (
        <form onSubmit={handleRequestSubmit} className="flex flex-col gap-4 border-t border-line pt-5">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">
              {keys.length > 0 ? "Request another key or quota pack" : "Request a Mira API key"}
            </h3>
            <p className="mt-0.5 text-[13px] text-ink-3">
              Tied to <span className="font-medium text-ink-2">{email}</span>. Once approved, it appears right here in Settings.
            </p>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="label">Your name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
                placeholder="Adaeze Okafor"
                className="field h-11 text-[15px]"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="label">
                Company <span className="font-normal text-ink-3">(optional)</span>
              </span>
              <input
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                maxLength={100}
                placeholder="Acme Voice Labs"
                className="field h-11 text-[15px]"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="label">Quota pack</span>
            <select
              value={requestedQuota}
              onChange={(e) => setRequestedQuota(Number(e.target.value))}
              className="field h-11 text-[15px]"
            >
              {QUOTA_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="label">
              What are you building? <span className="font-normal text-ink-3">(optional)</span>
            </span>
            <textarea
              rows={2}
              value={useCase}
              onChange={(e) => setUseCase(e.target.value)}
              maxLength={500}
              placeholder="Voice notes app, call center transcription, audio IVR…"
              className="field h-auto py-2.5 text-[14px]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="submit" disabled={pending || missing} className="btn btn-md btn-primary">
              {pending && <Spinner />}
              {pending ? "Submitting…" : "Submit API key request"}
            </button>
            <Link href="/docs" className="inline-flex items-center gap-1 text-[14px] font-medium text-accent hover:underline">
              Read API docs
              <ExternalLink aria-hidden className="h-3.5 w-3.5" />
            </Link>
          </div>
        </form>
      )}

      {/* Recent API Activity */}
      {recentLogs.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-line pt-5">
          <h3 className="text-[14px] font-semibold text-ink-2">Recent API calls</h3>
          <div className="overflow-x-auto rounded-2xl border border-line">
            <table className="w-full min-w-[420px] text-left text-[13px] tabular-nums">
              <thead className="border-b border-line bg-sunken/60 text-[11px] uppercase tracking-[0.05em] text-ink-3">
                <tr>
                  <th scope="col" className="px-3.5 py-2 font-semibold">Endpoint</th>
                  <th scope="col" className="px-3 py-2 text-center font-semibold">Status</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Units</th>
                  <th scope="col" className="px-3.5 py-2 text-right font-semibold">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {recentLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="whitespace-nowrap px-3.5 py-2.5">
                      <span className="mr-1.5 text-[10px] font-bold text-ink-3">{log.method}</span>
                      <code>{log.endpoint}</code>
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <span
                        className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-semibold ${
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
                    <td className="px-3 py-2.5 text-right font-semibold">{log.quota_units}</td>
                    <td className="px-3.5 py-2.5 text-right text-ink-3">{log.latency_ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Rotate confirm dialog */}
      <ConfirmDialog
        open={Boolean(rotateTarget)}
        title="Rotate this Mira API key?"
        confirmLabel={pending ? "Rotating…" : "Rotate & reveal key"}
        tone="primary"
        pending={pending}
        onConfirm={handleRotateConfirm}
        onClose={() => !pending && setRotateTarget(null)}
      >
        <p>
          Your current secret for <strong>{rotateTarget?.label}</strong> will stop working immediately and a new{" "}
          <code>mira_sk_…</code> key will be shown once. Your quota and billing stay the same.
        </p>
      </ConfirmDialog>

      {/* One-time reveal dialog */}
      <dialog
        ref={revealRef}
        onClose={closeReveal}
        onClick={(e) => {
          if (e.target === revealRef.current) closeReveal();
        }}
        className="sheet m-auto max-h-[90vh] w-[min(94vw,560px)] overflow-y-auto rounded-[24px] bg-surface p-0 text-ink shadow-[var(--shadow-pop)]"
      >
        {revealed && (
          <div className="p-6">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-[20px] font-semibold tracking-tight">New Mira API key</h3>
              <button type="button" onClick={closeReveal} aria-label="Close" className="btn btn-icon btn-ghost">
                <X aria-hidden className="h-5 w-5" />
              </button>
            </div>
            <Notice tone="warn" title="Copy this key now" className="mt-4">
              For security, Mira stores only a hash of this key for <strong>{revealed.label}</strong>. It won’t be shown again.
            </Notice>
            <div className="mt-4 flex items-center gap-2 rounded-2xl bg-sunken p-3">
              <code className="min-w-0 flex-1 break-all text-[13px] font-medium text-ink">{revealed.rawKey}</code>
              <button type="button" onClick={() => copyText(revealed.rawKey, "key")} className="btn btn-sm btn-secondary shrink-0">
                {copied === "key" ? <Check aria-hidden className="h-3.5 w-3.5 text-success" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
                {copied === "key" ? "Copied" : "Copy"}
              </button>
            </div>
            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="label">Quick test (cURL)</span>
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      `curl "${origin}/api/v1/usage" -H "Authorization: Token ${revealed.rawKey}"`,
                      "curl",
                    )
                  }
                  className="text-[12px] font-semibold text-accent hover:underline"
                >
                  {copied === "curl" ? "Copied" : "Copy cURL"}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-2xl bg-[#111113] p-4 text-[12px] text-[#f5f5f7]">
{`curl "${origin}/api/v1/usage" \\
  -H "Authorization: Token ${revealed.rawKey}"`}
              </pre>
            </div>
            <div className="mt-5 flex justify-end">
              <button type="button" onClick={closeReveal} className="btn btn-md btn-primary">
                Done, I’ve saved it
              </button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}

function KeyStatusBadge({ status }: { status: ApiKeyStatus }) {
  const map: Record<ApiKeyStatus, { text: string; cls: string }> = {
    active: { text: "Active", cls: "bg-success-soft text-success" },
    paused: { text: "Paused", cls: "bg-warn-soft text-warn" },
    revoked: { text: "Revoked", cls: "bg-danger-soft text-danger" },
  };
  const s = map[status];
  return <span className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-semibold ${s.cls}`}>{s.text}</span>;
}

function PaymentBadge({ status }: { status: ApiPaymentStatus }) {
  const map: Record<ApiPaymentStatus, { text: string; cls: string }> = {
    paid: { text: PAYMENT_STATUS_LABELS.paid, cls: "bg-success-soft text-success" },
    unpaid: { text: PAYMENT_STATUS_LABELS.unpaid, cls: "bg-warn-soft text-warn" },
    trial: { text: PAYMENT_STATUS_LABELS.trial, cls: "bg-accent-soft text-accent" },
  };
  const s = map[status];
  return <span className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-semibold ${s.cls}`}>{s.text}</span>;
}

function RequestStatusBadge({ status }: { status: ApiRequestStatus }) {
  const map: Record<ApiRequestStatus, { text: string; cls: string }> = {
    pending: { text: "Pending review", cls: "bg-warn-soft text-warn" },
    approved: { text: "Approved", cls: "bg-success-soft text-success" },
    rejected: { text: "Dismissed", cls: "bg-sunken text-ink-3" },
  };
  const s = map[status];
  return <span className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${s.cls}`}>{s.text}</span>;
}
