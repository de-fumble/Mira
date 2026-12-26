"use client";

import {
  Check,
  Copy,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  createApiKey,
  deleteApiKey,
  dismissAccessRequest,
  resetApiKeyUsage,
  rotateApiKey,
  setApiKeyStatus,
  topUpApiKeyQuota,
  updateApiKey,
} from "@/app/admin-api-actions";
import {
  BILLING_TYPE_LABELS,
  DEFAULT_API_CURRENCY,
  PAYMENT_STATUS_LABELS,
  QUOTA_PACK_PRESETS,
  formatApiPrice,
  type ApiAccessRequestRecord,
  type ApiBillingType,
  type ApiCurrency,
  type ApiKeyRecord,
  type ApiKeyStatus,
  type ApiPaymentStatus,
} from "@/lib/developer-api-format";
import { ConfirmDialog } from "../ConfirmDialog";
import { Notice, Spinner } from "../ui";

type Filter = "all" | "active" | "paused" | "unpaid" | "revoked";

type FormState = {
  ownerName: string;
  ownerEmail: string;
  label: string;
  quotaLimit: string;
  priceAmount: string;
  priceCurrency: ApiCurrency;
  billingType: ApiBillingType;
  paymentStatus: ApiPaymentStatus;
  status: "active" | "paused";
  rateLimitRpm: string;
  notes: string;
  requestId?: string;
};

const EMPTY_CREATE: FormState = {
  ownerName: "",
  ownerEmail: "",
  label: "Production key",
  quotaLimit: "500",
  priceAmount: "15000",
  priceCurrency: DEFAULT_API_CURRENCY,
  billingType: "per_quota",
  paymentStatus: "unpaid",
  status: "active",
  rateLimitRpm: "60",
  notes: "",
};

const QUICK_TOPUPS = [100, 500, 1000, 5000] as const;

export function ApiKeysManager({
  keys,
  requests,
  disabled = false,
  locale = "en-NG",
}: {
  keys: ApiKeyRecord[];
  requests: ApiAccessRequestRecord[];
  disabled?: boolean;
  locale?: string;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerOk, setBannerOk] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<FormState>(EMPTY_CREATE);
  const [createError, setCreateError] = useState<string | null>(null);

  // Edit / Manage quota & pricing modal
  const [editing, setEditing] = useState<ApiKeyRecord | null>(null);
  const [editForm, setEditForm] = useState<FormState>(EMPTY_CREATE);
  const [editError, setEditError] = useState<string | null>(null);

  // One-time secret reveal modal
  const [revealed, setRevealed] = useState<{ rawKey: string; ownerName: string; action: "issued" | "rotated" } | null>(null);
  const [copiedField, setCopiedField] = useState<"key" | "curl" | null>(null);

  // Confirmations
  const [confirmAction, setConfirmAction] = useState<{
    kind: "rotate" | "revoke" | "delete" | "reset";
    key: ApiKeyRecord;
  } | null>(null);

  const pendingRequests = useMemo(() => requests.filter((r) => r.status === "pending"), [requests]);

  const filteredKeys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return keys.filter((k) => {
      if (filter === "active" && k.status !== "active") return false;
      if (filter === "paused" && k.status !== "paused") return false;
      if (filter === "revoked" && k.status !== "revoked") return false;
      if (filter === "unpaid" && k.payment_status !== "unpaid") return false;
      if (!q) return true;
      return (
        k.owner_name.toLowerCase().includes(q) ||
        k.owner_email.toLowerCase().includes(q) ||
        k.label.toLowerCase().includes(q) ||
        k.key_prefix.toLowerCase().includes(q)
      );
    });
  }, [keys, filter, search]);

  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-mira-domain";

  const flashOk = (msg: string) => {
    setBannerError(null);
    setBannerOk(msg);
  };

  const flashErr = (msg: string) => {
    setBannerOk(null);
    setBannerError(msg);
  };

  const openCreateModal = (prefill?: ApiAccessRequestRecord) => {
    setCreateError(null);
    if (prefill) {
      const suggestedNgn = prefill.requested_quota >= 10000 ? 200000 : prefill.requested_quota >= 2500 ? 60000 : 15000;
      setCreateForm({
        ...EMPTY_CREATE,
        ownerName: prefill.name,
        ownerEmail: prefill.email,
        label: prefill.company ? `${prefill.company} key` : "Production key",
        quotaLimit: String(prefill.requested_quota),
        priceAmount: String(suggestedNgn),
        notes: prefill.use_case ?? "",
        requestId: prefill.id,
      });
    } else {
      setCreateForm(EMPTY_CREATE);
    }
    setCreateOpen(true);
  };

  const openEditModal = (key: ApiKeyRecord) => {
    setEditError(null);
    setEditForm({
      ownerName: key.owner_name,
      ownerEmail: key.owner_email,
      label: key.label,
      quotaLimit: String(key.quota_limit),
      priceAmount: String(key.price_amount),
      priceCurrency: key.price_currency,
      billingType: key.billing_type,
      paymentStatus: key.payment_status,
      status: key.status === "paused" ? "paused" : "active",
      rateLimitRpm: String(key.rate_limit_rpm),
      notes: key.notes ?? "",
    });
    setEditing(key);
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    startTransition(async () => {
      const res = await createApiKey({
        ownerName: createForm.ownerName,
        ownerEmail: createForm.ownerEmail,
        label: createForm.label,
        quotaLimit: Number(createForm.quotaLimit),
        priceAmount: Number(createForm.priceAmount),
        priceCurrency: createForm.priceCurrency,
        billingType: createForm.billingType,
        paymentStatus: createForm.paymentStatus,
        status: createForm.status,
        rateLimitRpm: Number(createForm.rateLimitRpm),
        notes: createForm.notes,
        requestId: createForm.requestId,
      });
      if (res.error || !res.rawKey) {
        setCreateError(res.error ?? "Couldn’t issue key.");
        return;
      }
      setCreateOpen(false);
      setRevealed({ rawKey: res.rawKey, ownerName: createForm.ownerName, action: "issued" });
      setCopiedField(null);
      flashOk(`Issued a new Mira API key for ${createForm.ownerName}.`);
    });
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setEditError(null);
    startTransition(async () => {
      const res = await updateApiKey({
        id: editing.id,
        ownerName: editForm.ownerName,
        ownerEmail: editForm.ownerEmail,
        label: editForm.label,
        quotaLimit: Number(editForm.quotaLimit),
        priceAmount: Number(editForm.priceAmount),
        priceCurrency: editForm.priceCurrency,
        billingType: editForm.billingType,
        paymentStatus: editForm.paymentStatus,
        rateLimitRpm: Number(editForm.rateLimitRpm),
        notes: editForm.notes,
      });
      if (res.error) {
        setEditError(res.error);
        return;
      }
      flashOk(`Updated quota and pricing for ${editForm.ownerName}.`);
      setEditing(null);
    });
  };

  const handleQuickTopUp = (addUnits: number) => {
    if (!editing) return;
    setEditError(null);
    startTransition(async () => {
      const res = await topUpApiKeyQuota(editing.id, addUnits);
      if (res.error) {
        setEditError(res.error);
        return;
      }
      const nextQuota = res.quotaLimit ?? Number(editForm.quotaLimit) + addUnits;
      setEditForm((prev) => ({ ...prev, quotaLimit: String(nextQuota) }));
      setEditing((prev) => (prev ? { ...prev, quota_limit: nextQuota } : prev));
      flashOk(`Added ${addUnits.toLocaleString(locale)} quota units to ${editing.owner_name}.`);
    });
  };

  const handleToggleStatus = (key: ApiKeyRecord) => {
    if (key.status === "revoked") return;
    const next: ApiKeyStatus = key.status === "active" ? "paused" : "active";
    setBusyId(key.id);
    startTransition(async () => {
      const res = await setApiKeyStatus(key.id, next);
      setBusyId(null);
      if (res.error) flashErr(res.error);
      else flashOk(`${key.owner_name}’s key is now ${next}.`);
    });
  };

  const handleDismissRequest = (req: ApiAccessRequestRecord) => {
    setBusyId(req.id);
    startTransition(async () => {
      const res = await dismissAccessRequest(req.id);
      setBusyId(null);
      if (res.error) flashErr(res.error);
      else flashOk(`Dismissed request from ${req.name}.`);
    });
  };

  const runConfirmAction = () => {
    if (!confirmAction) return;
    const { kind, key } = confirmAction;
    startTransition(async () => {
      if (kind === "rotate") {
        const res = await rotateApiKey(key.id);
        setConfirmAction(null);
        if (res.error || !res.rawKey) flashErr(res.error ?? "Couldn’t rotate key.");
        else {
          setRevealed({ rawKey: res.rawKey, ownerName: key.owner_name, action: "rotated" });
          setCopiedField(null);
          flashOk(`Rotated key for ${key.owner_name}. The old key no longer works.`);
        }
      } else if (kind === "revoke") {
        const res = await setApiKeyStatus(key.id, "revoked");
        setConfirmAction(null);
        if (res.error) flashErr(res.error);
        else flashOk(`Revoked ${key.owner_name}’s key.`);
      } else if (kind === "reset") {
        const res = await resetApiKeyUsage(key.id);
        setConfirmAction(null);
        if (res.error) flashErr(res.error);
        else {
          if (editing?.id === key.id) setEditing({ ...editing, quota_used: 0 });
          flashOk(`Reset quota usage to 0 for ${key.owner_name}.`);
        }
      } else if (kind === "delete") {
        const res = await deleteApiKey(key.id);
        setConfirmAction(null);
        if (res.error) flashErr(res.error);
        else flashOk(`Deleted ${key.owner_name}’s key.`);
      }
    });
  };

  const copyText = async (text: string, field: "key" | "curl") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2200);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {bannerError && (
        <Notice
          tone="error"
          title="Couldn’t complete action"
          action={
            <button type="button" onClick={() => setBannerError(null)} className="text-[13px] font-semibold underline">
              Dismiss
            </button>
          }
        >
          {bannerError}
        </Notice>
      )}
      {bannerOk && (
        <Notice
          tone="success"
          title={bannerOk}
          action={
            <button type="button" onClick={() => setBannerOk(null)} className="text-[13px] font-semibold underline">
              Dismiss
            </button>
          }
        />
      )}

      {/* Pending access requests from landing page */}
      {pendingRequests.length > 0 && (
        <section aria-labelledby="api-requests" className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-6 pb-3 pt-6">
            <div>
              <h2 id="api-requests" className="text-[15px] font-semibold text-ink-2">
                Pending API access requests
              </h2>
              <p className="mt-0.5 text-[13px] text-ink-3">Submitted from the Mira API for Developers landing page section</p>
            </div>
            <span className="inline-flex h-7 items-center rounded-full bg-warn-soft px-3 text-[12px] font-semibold text-warn">
              {pendingRequests.length} waiting
            </span>
          </div>
          <ul className="divide-y divide-line border-t border-line">
            {pendingRequests.map((req) => (
              <li key={req.id} className="flex flex-col gap-4 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">{req.name}</span>
                    {req.company && <span className="chip">{req.company}</span>}
                    <span className="inline-flex h-6 items-center rounded-full bg-accent-soft px-2.5 text-[12px] font-semibold text-accent">
                      {req.requested_quota.toLocaleString(locale)} units requested
                    </span>
                  </div>
                  <p className="mt-0.5 text-[13px] text-ink-2">{req.email}</p>
                  {req.use_case && <p className="mt-1 text-[13px] text-ink-3">{req.use_case}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={disabled || pending}
                    onClick={() => openCreateModal(req)}
                    className="btn btn-sm btn-primary"
                  >
                    <KeyRound aria-hidden className="h-3.5 w-3.5" />
                    Approve &amp; issue key
                  </button>
                  <button
                    type="button"
                    disabled={disabled || (pending && busyId === req.id)}
                    onClick={() => handleDismissRequest(req)}
                    className="btn btn-sm btn-ghost text-ink-3"
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Main API keys directory */}
      <section aria-labelledby="keys-dir" className="card overflow-hidden">
        <div className="flex flex-col gap-4 px-6 pb-4 pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 id="keys-dir" className="text-[16px] font-semibold">
              Developer API keys &amp; quotas
            </h2>
            <p className="mt-0.5 text-[13px] text-ink-3">
              Control each developer’s quota limit, usage, price per key, payment status, and access.
            </p>
          </div>
          <button type="button" disabled={disabled} onClick={() => openCreateModal()} className="btn btn-md btn-primary shrink-0">
            <Plus aria-hidden className="h-4 w-4" />
            Issue Mira API key
          </button>
        </div>

        {/* Search + Filter bar */}
        <div className="flex flex-col gap-3 border-t border-line bg-sunken/40 px-6 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-xs">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, email, or key…"
              aria-label="Search API keys"
              className="h-9 w-full rounded-full bg-surface pl-9 pr-3 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)] outline-none placeholder:text-ink-4 focus:shadow-[0_0_0_2px_var(--color-accent)]"
            />
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter API keys">
            {(
              [
                ["all", "All"],
                ["active", "Active"],
                ["paused", "Paused"],
                ["unpaid", "Unpaid"],
                ["revoked", "Revoked"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setFilter(val)}
                aria-pressed={filter === val}
                className={`h-8 rounded-full px-3 text-[13px] font-medium transition ${
                  filter === val
                    ? "bg-ink text-white"
                    : "bg-surface text-ink-2 shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-hover"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredKeys.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-[15px] font-medium text-ink-2">
              {keys.length === 0 ? "No Mira API keys issued yet." : "No keys match your search or filter."}
            </p>
            {keys.length === 0 && !disabled && (
              <button type="button" onClick={() => openCreateModal()} className="btn btn-sm btn-secondary mt-4">
                <Plus aria-hidden className="h-4 w-4" />
                Issue your first Mira API key
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-[14px]">
              <thead className="border-y border-line bg-sunken/60 text-[12px] uppercase tracking-[0.05em] text-ink-3">
                <tr>
                  <th scope="col" className="px-6 py-2.5 font-semibold">Developer &amp; Key</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Quota usage</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Pricing &amp; payment</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Status</th>
                  <th scope="col" className="px-6 py-2.5 text-right font-semibold">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredKeys.map((k) => {
                  const pct = k.quota_limit > 0 ? Math.min(100, Math.round((k.quota_used / k.quota_limit) * 100)) : k.quota_used > 0 ? 100 : 0;
                  const barColor = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warn" : "bg-accent";
                  const audioMin = k.audio_seconds > 0 ? (k.audio_seconds / 60).toFixed(1) : "0";
                  const isBusy = pending && busyId === k.id;
                  return (
                    <tr key={k.id} className="align-top transition-colors hover:bg-sunken/30">
                      <td className="px-6 py-4">
                        <p className="font-semibold text-ink">{k.owner_name}</p>
                        <p className="text-[13px] text-ink-2">{k.owner_email}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <code className="rounded bg-sunken px-1.5 py-0.5 text-[12px] text-ink-2">{k.key_prefix}</code>
                          <span className="text-[12px] text-ink-3">{k.label}</span>
                        </div>
                      </td>

                      <td className="px-3 py-4">
                        <div className="w-48">
                          <div className="flex items-baseline justify-between gap-2 text-[13px] tabular-nums">
                            <span className="font-semibold text-ink">
                              {k.quota_used.toLocaleString(locale)} / {k.quota_limit.toLocaleString(locale)}
                            </span>
                            <span className={pct >= 100 ? "font-semibold text-danger" : pct >= 80 ? "font-semibold text-warn" : "text-ink-3"}>
                              {pct}%
                            </span>
                          </div>
                          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-sunken">
                            <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
                          </div>
                          <p className="mt-1.5 text-[12px] tabular-nums text-ink-3">
                            {k.requests_count.toLocaleString(locale)} reqs · {audioMin} min · {k.characters_count.toLocaleString(locale)} chars
                          </p>
                        </div>
                      </td>

                      <td className="px-3 py-4">
                        <p className="font-semibold tabular-nums text-ink">{formatApiPrice(k.price_amount, k.price_currency, locale)}</p>
                        <p className="text-[12px] text-ink-3">{BILLING_TYPE_LABELS[k.billing_type]}</p>
                        <div className="mt-1.5">
                          <PaymentBadge status={k.payment_status} />
                        </div>
                      </td>

                      <td className="px-3 py-4">
                        <StatusBadge status={k.status} />
                        <p className="mt-1.5 text-[12px] text-ink-3">
                          {k.last_used_at ? `Used ${new Date(k.last_used_at).toLocaleDateString(locale)}` : "Never used"}
                        </p>
                        <p className="text-[12px] text-ink-4">{k.rate_limit_rpm} req/min</p>
                      </td>

                      <td className="px-6 py-4 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(k)}
                            disabled={disabled}
                            className="btn btn-sm btn-secondary"
                          >
                            <SlidersHorizontal aria-hidden className="h-3.5 w-3.5" />
                            Quota &amp; price
                          </button>
                          {k.status !== "revoked" && (
                            <button
                              type="button"
                              onClick={() => handleToggleStatus(k)}
                              disabled={disabled || isBusy}
                              title={k.status === "active" ? "Pause key" : "Resume key"}
                              className="btn btn-sm btn-ghost"
                            >
                              {isBusy ? (
                                <Spinner className="h-3.5 w-3.5" />
                              ) : k.status === "active" ? (
                                <Pause aria-hidden className="h-3.5 w-3.5" />
                              ) : (
                                <Play aria-hidden className="h-3.5 w-3.5" />
                              )}
                              {k.status === "active" ? "Pause" : "Resume"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmAction({ kind: "rotate", key: k })}
                            disabled={disabled || k.status === "revoked"}
                            title="Generate a new secret key"
                            aria-label={`Rotate key for ${k.owner_name}`}
                            className="btn btn-sm btn-ghost px-2"
                          >
                            <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                          </button>
                          {k.status !== "revoked" ? (
                            <button
                              type="button"
                              onClick={() => setConfirmAction({ kind: "revoke", key: k })}
                              disabled={disabled}
                              title="Revoke key"
                              aria-label={`Revoke key for ${k.owner_name}`}
                              className="btn btn-sm btn-danger-ghost px-2"
                            >
                              <X aria-hidden className="h-4 w-4" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmAction({ kind: "delete", key: k })}
                              disabled={disabled}
                              title="Delete key permanently"
                              aria-label={`Delete key for ${k.owner_name}`}
                              className="btn btn-sm btn-danger-ghost px-2"
                            >
                              <Trash2 aria-hidden className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Create Key Modal */}
      <ModalDialog open={createOpen} onClose={() => !pending && setCreateOpen(false)} title={createForm.requestId ? "Approve request & issue Mira API key" : "Issue new Mira API key"}>
        <form onSubmit={handleCreateSubmit} className="mt-4 flex flex-col gap-4">
          {createError && <Notice tone="error" title={createError} />}
          <KeyFormFields form={createForm} setForm={setCreateForm} showInitialStatus locale={locale} />
          <div className="mt-2 flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setCreateOpen(false)} disabled={pending} className="btn btn-md btn-ghost">
              Cancel
            </button>
            <button type="submit" disabled={pending} className="btn btn-md btn-primary">
              {pending && <Spinner />}
              Generate Mira API key
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Edit Quota & Price Modal */}
      <ModalDialog
        open={Boolean(editing)}
        onClose={() => !pending && setEditing(null)}
        title={editing ? `Manage ${editing.owner_name}` : "Manage API key"}
      >
        {editing && (
          <form onSubmit={handleEditSubmit} className="mt-4 flex flex-col gap-4">
            {editError && <Notice tone="error" title={editError} />}

            {/* Quick quota controls */}
            <div className="rounded-2xl bg-sunken/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-3">Current quota balance</p>
                  <p className="mt-0.5 text-[20px] font-semibold tabular-nums">
                    {editing.quota_used.toLocaleString(locale)} <span className="text-ink-3">used of</span>{" "}
                    {Number(editForm.quotaLimit || 0).toLocaleString(locale)} units
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pending || editing.quota_used === 0}
                  onClick={() => setConfirmAction({ kind: "reset", key: editing })}
                  className="btn btn-sm btn-secondary"
                >
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  Reset usage to 0
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-[12px] font-medium text-ink-3">Quick top-up:</span>
                {QUICK_TOPUPS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    disabled={pending}
                    onClick={() => handleQuickTopUp(amt)}
                    className="h-7 rounded-full bg-surface px-3 text-[12px] font-semibold text-accent shadow-[inset_0_0_0_1px_var(--color-line-strong)] transition hover:bg-accent-soft disabled:opacity-50"
                  >
                    +{amt.toLocaleString(locale)}
                  </button>
                ))}
              </div>
            </div>

            <KeyFormFields form={editForm} setForm={setEditForm} showInitialStatus={false} locale={locale} />

            <div className="mt-2 flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  const target = editing;
                  setEditing(null);
                  setConfirmAction({ kind: "delete", key: target });
                }}
                className="btn btn-sm btn-danger-ghost"
              >
                <Trash2 aria-hidden className="h-3.5 w-3.5" />
                Delete key
              </button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <button type="button" onClick={() => setEditing(null)} disabled={pending} className="btn btn-md btn-ghost">
                  Cancel
                </button>
                <button type="submit" disabled={pending} className="btn btn-md btn-primary">
                  {pending && <Spinner />}
                  Save changes
                </button>
              </div>
            </div>
          </form>
        )}
      </ModalDialog>

      {/* One-Time Key Reveal Modal */}
      <ModalDialog
        open={Boolean(revealed)}
        onClose={() => setRevealed(null)}
        title={revealed?.action === "rotated" ? "New rotated Mira API key" : "Mira API key created"}
      >
        {revealed && (
          <div className="mt-3 flex flex-col gap-4">
            <Notice tone="warn" title="Copy this key now">
              For security, Mira stores only a hash of this key for <strong>{revealed.ownerName}</strong>. You won’t be able to view it again.
            </Notice>

            <div>
              <p className="label mb-1.5">Mira API key</p>
              <div className="flex items-center gap-2 rounded-2xl bg-sunken p-3">
                <code className="min-w-0 flex-1 break-all text-[13px] font-medium text-ink">{revealed.rawKey}</code>
                <button
                  type="button"
                  onClick={() => copyText(revealed.rawKey, "key")}
                  className="btn btn-sm btn-secondary shrink-0"
                >
                  {copiedField === "key" ? <Check aria-hidden className="h-3.5 w-3.5 text-success" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
                  {copiedField === "key" ? "Copied" : "Copy"}
                </button>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <p className="label">Quick test (cURL)</p>
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      `curl -X POST "${origin}/api/v1/listen?model=nova-3" -H "Authorization: Token ${revealed.rawKey}" -H "Content-Type: audio/wav" --data-binary @audio.wav`,
                      "curl",
                    )
                  }
                  className="inline-flex items-center gap-1 text-[12px] font-semibold text-accent hover:underline"
                >
                  {copiedField === "curl" ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
                  {copiedField === "curl" ? "Copied" : "Copy cURL"}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-2xl bg-[#111113] p-4 text-[12px] leading-relaxed text-[#f5f5f7]">
{`curl -X POST "${origin}/api/v1/listen?model=nova-3" \\
  -H "Authorization: Token ${revealed.rawKey}" \\
  -H "Content-Type: audio/wav" \\
  --data-binary @audio.wav`}
              </pre>
            </div>

            <div className="flex justify-end pt-2">
              <button type="button" onClick={() => setRevealed(null)} className="btn btn-md btn-primary">
                Done, I’ve saved it
              </button>
            </div>
          </div>
        )}
      </ModalDialog>

      {/* Confirm dialogs */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === "rotate"
            ? "Rotate this Mira API key?"
            : confirmAction?.kind === "revoke"
              ? "Revoke this Mira API key?"
              : confirmAction?.kind === "reset"
                ? "Reset quota usage to 0?"
                : "Delete this API key permanently?"
        }
        confirmLabel={
          confirmAction?.kind === "rotate"
            ? "Rotate key"
            : confirmAction?.kind === "revoke"
              ? "Revoke key"
              : confirmAction?.kind === "reset"
                ? "Reset usage"
                : "Delete key"
        }
        tone={confirmAction?.kind === "rotate" || confirmAction?.kind === "reset" ? "primary" : "danger"}
        pending={pending}
        onConfirm={runConfirmAction}
        onClose={() => !pending && setConfirmAction(null)}
      >
        {confirmAction?.kind === "rotate" && (
          <p>
            <strong>{confirmAction.key.owner_name}</strong>’s current key will stop working immediately and a new{" "}
            <code>mira_sk_…</code> key will be generated. Quota and pricing stay the same.
          </p>
        )}
        {confirmAction?.kind === "revoke" && (
          <p>
            <strong>{confirmAction.key.owner_name}</strong>’s key will immediately lose access to all Mira API endpoints. Their usage logs remain for billing records.
          </p>
        )}
        {confirmAction?.kind === "reset" && (
          <p>
            Current period <code>quota_used</code> for <strong>{confirmAction.key.owner_name}</strong> will be reset to <strong>0</strong>. Historical logs and lifetime request totals stay intact.
          </p>
        )}
        {confirmAction?.kind === "delete" && (
          <p>
            This permanently removes <strong>{confirmAction.key.owner_name}</strong>’s key and all of its usage logs. This cannot be undone.
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

/* ------------------------------------------------------------- Subcomponents */

function KeyFormFields({
  form,
  setForm,
  showInitialStatus,
  locale,
}: {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  showInitialStatus: boolean;
  locale: string;
}) {
  const update = <K extends keyof FormState>(field: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <label htmlFor={`owner-name-${showInitialStatus}`} className="label">
          Developer name
        </label>
        <input
          id={`owner-name-${showInitialStatus}`}
          required
          value={form.ownerName}
          onChange={(e) => update("ownerName", e.target.value)}
          placeholder="e.g. Tunde Balogun"
          className="field mt-1.5 h-11 text-[15px]"
        />
      </div>
      <div>
        <label htmlFor={`owner-email-${showInitialStatus}`} className="label">
          Developer email
        </label>
        <input
          id={`owner-email-${showInitialStatus}`}
          type="email"
          required
          value={form.ownerEmail}
          onChange={(e) => update("ownerEmail", e.target.value)}
          placeholder="dev@company.com"
          className="field mt-1.5 h-11 text-[15px]"
        />
      </div>

      <div>
        <label htmlFor={`label-${showInitialStatus}`} className="label">
          Key label
        </label>
        <input
          id={`label-${showInitialStatus}`}
          required
          value={form.label}
          onChange={(e) => update("label", e.target.value)}
          placeholder="Production app"
          className="field mt-1.5 h-11 text-[15px]"
        />
      </div>
      <div>
        <label htmlFor={`rpm-${showInitialStatus}`} className="label">
          Rate limit (req / min)
        </label>
        <input
          id={`rpm-${showInitialStatus}`}
          type="number"
          min={1}
          max={10000}
          required
          value={form.rateLimitRpm}
          onChange={(e) => update("rateLimitRpm", e.target.value)}
          className="field mt-1.5 h-11 text-[15px] tabular-nums"
        />
      </div>

      <div className="sm:col-span-2">
        <label htmlFor={`quota-${showInitialStatus}`} className="label">
          Quota limit (units)
        </label>
        <input
          id={`quota-${showInitialStatus}`}
          type="number"
          min={0}
          max={10000000}
          required
          value={form.quotaLimit}
          onChange={(e) => update("quotaLimit", e.target.value)}
          className="field mt-1.5 h-11 text-[15px] tabular-nums"
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {QUOTA_PACK_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => update("quotaLimit", String(preset))}
              className={`h-7 rounded-full px-3 text-[12px] font-semibold transition ${
                Number(form.quotaLimit) === preset
                  ? "bg-ink text-white"
                  : "bg-sunken text-ink-2 hover:bg-hover"
              }`}
            >
              {preset.toLocaleString(locale)}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor={`price-${showInitialStatus}`} className="label">
          Price charged ({form.priceCurrency === "NGN" ? "₦ NGN" : "$ USD"})
        </label>
        <input
          id={`price-${showInitialStatus}`}
          type="number"
          min={0}
          step="any"
          required
          value={form.priceAmount}
          onChange={(e) => update("priceAmount", e.target.value)}
          className="field mt-1.5 h-11 text-[15px] tabular-nums"
        />
      </div>
      <div>
        <label htmlFor={`currency-${showInitialStatus}`} className="label">
          Currency
        </label>
        <select
          id={`currency-${showInitialStatus}`}
          value={form.priceCurrency}
          onChange={(e) => update("priceCurrency", e.target.value as ApiCurrency)}
          className="field mt-1.5 h-11 text-[15px]"
        >
          <option value="NGN">NGN (₦) · Default</option>
          <option value="USD">USD ($)</option>
        </select>
      </div>

      <div>
        <label htmlFor={`billing-${showInitialStatus}`} className="label">
          Billing model
        </label>
        <select
          id={`billing-${showInitialStatus}`}
          value={form.billingType}
          onChange={(e) => update("billingType", e.target.value as ApiBillingType)}
          className="field mt-1.5 h-11 text-[15px]"
        >
          {(Object.keys(BILLING_TYPE_LABELS) as ApiBillingType[]).map((bt) => (
            <option key={bt} value={bt}>
              {BILLING_TYPE_LABELS[bt]}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`payment-${showInitialStatus}`} className="label">
          Payment status
        </label>
        <select
          id={`payment-${showInitialStatus}`}
          value={form.paymentStatus}
          onChange={(e) => update("paymentStatus", e.target.value as ApiPaymentStatus)}
          className="field mt-1.5 h-11 text-[15px]"
        >
          {(Object.keys(PAYMENT_STATUS_LABELS) as ApiPaymentStatus[]).map((ps) => (
            <option key={ps} value={ps}>
              {PAYMENT_STATUS_LABELS[ps]}
            </option>
          ))}
        </select>
      </div>

      {showInitialStatus && (
        <div className="sm:col-span-2">
          <label htmlFor="initial-status" className="label">
            Initial status
          </label>
          <select
            id="initial-status"
            value={form.status}
            onChange={(e) => update("status", e.target.value as "active" | "paused")}
            className="field mt-1.5 h-11 text-[15px]"
          >
            <option value="active">Active (usable immediately)</option>
            <option value="paused">Paused (hold until paid)</option>
          </select>
        </div>
      )}

      <div className="sm:col-span-2">
        <label htmlFor={`notes-${showInitialStatus}`} className="label">
          Admin notes <span className="font-normal text-ink-3">(optional)</span>
        </label>
        <textarea
          id={`notes-${showInitialStatus}`}
          rows={2}
          value={form.notes}
          onChange={(e) => update("notes", e.target.value)}
          placeholder="Invoice reference, agreed pricing terms, use case…"
          className="field mt-1.5 h-auto py-2.5 text-[14px]"
        />
      </div>
    </div>
  );
}

function ModalDialog({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="sheet m-auto max-h-[90vh] w-[min(94vw,600px)] overflow-y-auto rounded-[24px] bg-surface p-0 text-ink shadow-[var(--shadow-pop)]"
    >
      <div className="p-6 pt-4 sm:pt-6">
        <div aria-hidden className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-line-strong sm:hidden" />
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[20px] font-semibold tracking-tight">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close modal" className="btn btn-icon btn-ghost">
            <X aria-hidden className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function StatusBadge({ status }: { status: ApiKeyStatus }) {
  const map: Record<ApiKeyStatus, { text: string; cls: string }> = {
    active: { text: "Active", cls: "bg-success-soft text-success" },
    paused: { text: "Paused", cls: "bg-warn-soft text-warn" },
    revoked: { text: "Revoked", cls: "bg-danger-soft text-danger" },
  };
  const s = map[status];
  return <span className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${s.cls}`}>{s.text}</span>;
}

function PaymentBadge({ status }: { status: ApiPaymentStatus }) {
  const map: Record<ApiPaymentStatus, { text: string; cls: string }> = {
    paid: { text: "Paid", cls: "bg-success-soft text-success" },
    unpaid: { text: "Unpaid", cls: "bg-warn-soft text-warn" },
    trial: { text: "Trial", cls: "bg-accent-soft text-accent" },
  };
  const s = map[status];
  return <span className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${s.cls}`}>{s.text}</span>;
}
