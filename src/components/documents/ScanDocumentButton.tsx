"use client";

import { AlertCircle, Camera, Check, ImagePlus, ScanText, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { importScan } from "@/app/document-actions";
import { DOC_MAX_CHARS } from "@/lib/documents";
import { parseDoc, serializeDoc } from "@/lib/rich-text";
import { joinPages, SCAN_MAX_BYTES, SCAN_MAX_PAGES, SCAN_TYPES, type ScannedPage } from "@/lib/scan-pages";
import { Spinner } from "../ui";

type Page = {
  id: number;
  url: string; // preview
  photo: Blob | null; // ready to send (null while it's being prepared)
  status: "preparing" | "ready" | "reading" | "done" | "error";
  result?: ScannedPage;
  error?: string;
};

/** Pages read at the same time. */
const AT_ONCE = 3;
/** Longest side of the photo sent: sharp enough for small print, small enough to send quickly. */
const MAX_SIDE = 2400;

/**
 * Scan a paper document: take a photo of each page (or choose photos), and
 * Mira reads them, corrects words that weren't clear and opens the result as
 * a new document, where the AI review starts on its own. The photos are only
 * sent to be read; they aren't kept.
 */
export function ScanDocumentButton({ label = "Scan", compact = false, className = "" }: { label?: string; compact?: boolean; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState<Page[]>([]);
  const [reading, setReading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const nextId = useRef(1);
  const abort = useRef<AbortController | null>(null);
  const pagesRef = useRef<Page[]>([]);
  useEffect(() => {
    pagesRef.current = pages;
  });

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const update = (id: number, change: Partial<Page>) => setPages((ps) => ps.map((p) => (p.id === id ? { ...p, ...change } : p)));

  const close = () => {
    abort.current?.abort();
    abort.current = null;
    for (const p of pagesRef.current) URL.revokeObjectURL(p.url);
    setPages([]);
    setReading(false);
    setSlow(false);
    setError(null);
    setOpen(false);
  };
  // Next.js keeps the documents page (hidden) after opening the new document: start afresh next time.
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(
    () => () => {
      dialog.current?.close();
      closeRef.current();
    },
    [],
  );

  const add = (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    const room = SCAN_MAX_PAGES - pagesRef.current.length;
    if (files.length > room) setError(`Up to ${SCAN_MAX_PAGES} pages at a time. Scan the rest as another document.`);
    for (const file of [...files].slice(0, Math.max(0, room))) {
      const id = nextId.current++;
      setPages((ps) => [...ps, { id, url: URL.createObjectURL(file), photo: null, status: "preparing" }]);
      preparePhoto(file).then(
        (photo) => update(id, { photo, status: "ready" }),
        (e: Error) => update(id, { status: "error", error: e.message }),
      );
    }
  };

  const picked = (e: React.ChangeEvent<HTMLInputElement>) => {
    add(e.target.files);
    e.target.value = ""; // the same photo can be picked again
  };

  const remove = (id: number) =>
    setPages((ps) => {
      const p = ps.find((x) => x.id === id);
      if (p) URL.revokeObjectURL(p.url);
      return ps.filter((x) => x.id !== id);
    });

  /** Reads every page not read yet, then makes the document. */
  const read = async () => {
    const all = pagesRef.current;
    if (!all.length || all.some((p) => p.status === "preparing")) return;
    if (all.some((p) => !p.photo)) {
      setError("Remove the photos Mira couldn’t open, or take them again.");
      return;
    }
    setError(null);
    setReading(true);
    setSlow(false);
    const controller = new AbortController();
    abort.current = controller;
    const slowTimer = window.setTimeout(() => setSlow(true), 25_000);
    const todo = all.filter((p) => p.status !== "done");
    const results = new Map(all.filter((p) => p.result).map((p) => [p.id, p.result!]));
    let failed = false;
    const one = async (p: Page) => {
      update(p.id, { status: "reading", error: undefined });
      const body = new FormData();
      body.set("image", p.photo!, "page.jpg");
      body.set("page", String(all.indexOf(p) + 1));
      body.set("pages", String(all.length));
      try {
        const res = await fetch("/api/scan", { method: "POST", body, signal: controller.signal });
        const json = (await res.json().catch(() => ({}))) as Partial<ScannedPage> & { error?: string };
        if (!res.ok || typeof json.content !== "string") throw new Error(json.error ?? "Mira couldn’t read this page just now. Please try again in a minute.");
        results.set(p.id, json as ScannedPage);
        update(p.id, { status: "done", result: json as ScannedPage });
      } catch (e) {
        if (controller.signal.aborted) return;
        failed = true;
        update(p.id, { status: "error", error: e instanceof Error && e.name !== "TypeError" ? e.message : "Couldn’t send this page. Check your connection and try again." });
      }
    };
    const queue = [...todo];
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) await one(p);
    }));
    window.clearTimeout(slowTimer);
    setSlow(false);
    if (controller.signal.aborted) return;
    setReading(false);
    if (failed) return; // the pages that didn't work say why, with Try again

    const got = all.map((p) => results.get(p.id)!);
    const content = serializeDoc(joinPages(got.map((r) => parseDoc(r.content))));
    if (content.length > DOC_MAX_CHARS) {
      setError("These pages are too long for one document. Scan them as two documents.");
      return;
    }
    startSaving(async () => {
      const r = await importScan(got.find((x) => x.title)?.title || "Scanned document", content, {
        pages: all.length,
        corrections: got.reduce((n, x) => n + x.corrections, 0),
        unsure: [...new Set(got.flatMap((x) => x.unsure))],
      }); // opens the new document when it works
      if (r?.error) setError(r.error);
    });
  };

  const busy = reading || saving;
  const ready = pages.length > 0 && pages.every((p) => p.status !== "preparing");
  const done = pages.filter((p) => p.status === "done").length;
  const hasErrors = pages.some((p) => p.status === "error");

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Take a photo of a paper document and edit it here"
        aria-label={compact ? "Scan a paper document" : undefined}
        className={`btn btn-md btn-secondary ${compact ? "max-sm:w-11 max-sm:px-0" : ""} ${className}`}
      >
        <ScanText aria-hidden className="h-[18px] w-[18px]" />
        <span className={compact ? "max-sm:hidden" : ""}>{label}</span>
      </button>

      {/* Camera straight away on phones; the photo library or files otherwise. */}
      <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={picked} />
      <input ref={library} type="file" accept="image/*" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={picked} />

      <dialog
        ref={dialog}
        onClose={close}
        onCancel={(e) => busy && e.preventDefault()}
        className="sheet m-auto w-[min(94vw,560px)] rounded-[22px] bg-surface p-0 text-ink shadow-[var(--shadow-pop)]"
      >
        {open && (
          <div className="flex max-h-[min(88dvh,760px)] flex-col p-6 pt-3 sm:pt-6">
            <div aria-hidden className="mx-auto mb-5 h-1.5 w-10 flex-none rounded-full bg-line-strong sm:hidden" />
            <div className="flex flex-none items-start justify-between gap-3">
              <div>
                <h2 className="text-[20px] font-semibold tracking-tight">Scan a document</h2>
                <p className="mt-1.5 text-[15px] leading-relaxed text-ink-3">
                  Take a photo of each page: flat, in good light, with the whole page in view. Mira reads it, fixes words that aren’t clear and opens it for you to
                  edit.
                </p>
              </div>
              <button type="button" onClick={close} disabled={saving} className="btn btn-icon btn-ghost -mr-2 -mt-1 h-10! w-10! flex-none" aria-label="Close">
                <X aria-hidden className="h-5 w-5" />
              </button>
            </div>

            {pages.length > 0 && (
              <ol className="mt-5 grid min-h-0 grid-cols-3 gap-3 overflow-y-auto p-0.5 sm:grid-cols-4" aria-label="Pages">
                {pages.map((p, i) => (
                  <li key={p.id} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a local photo preview */}
                    <img src={p.url} alt={`Page ${i + 1}`} className={`aspect-[3/4] w-full rounded-xl bg-sunken object-cover shadow-[inset_0_0_0_1px_var(--color-line)] ${p.status === "reading" ? "opacity-60" : ""}`} />
                    <span className="absolute left-1.5 top-1.5 rounded-md bg-ink/75 px-1.5 py-px text-[12px] font-semibold text-white">{i + 1}</span>
                    <span className="absolute inset-0 grid place-items-center">
                      {(p.status === "reading" || p.status === "preparing") && (
                        <span className="grid h-9 w-9 place-items-center rounded-full bg-surface/90 shadow-[var(--shadow-card)]">
                          <Spinner />
                        </span>
                      )}
                      {p.status === "done" && (
                        <span className="grid h-9 w-9 place-items-center rounded-full bg-success text-white shadow-[var(--shadow-card)]">
                          <Check aria-hidden className="h-5 w-5" />
                        </span>
                      )}
                      {p.status === "error" && (
                        <span className="grid h-9 w-9 place-items-center rounded-full bg-danger text-white shadow-[var(--shadow-card)]" title={p.error}>
                          <AlertCircle aria-hidden className="h-5 w-5" />
                        </span>
                      )}
                    </span>
                    {!busy && p.status !== "done" && (
                      <button
                        type="button"
                        onClick={() => remove(p.id)}
                        aria-label={`Remove page ${i + 1}`}
                        className="tap absolute -right-1.5 -top-1.5 grid h-7 w-7 place-items-center rounded-full bg-surface text-ink-2 shadow-[var(--shadow-pop)] hover:text-ink"
                      >
                        <X aria-hidden className="h-4 w-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}

            <div className="mt-4 flex-none space-y-2" aria-live="polite">
              {pages
                .map((p, i) => (p.status === "error" && p.error ? `Page ${i + 1}: ${p.error}` : null))
                .filter(Boolean)
                .map((m) => (
                  <p key={m} className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-[14px] leading-snug text-danger">
                    {m}
                  </p>
                ))}
              {error && <p className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-[14px] leading-snug text-danger">{error}</p>}
              {reading && (
                <p className="text-[15px] text-ink-2">
                  {pages.length === 1 ? "Reading your page…" : `Reading your pages… ${done} of ${pages.length} done`}
                  {slow && <span className="block text-[14px] text-ink-3">This is taking a little longer than usual. Mira will keep trying — keep this open.</span>}
                </p>
              )}
              {saving && <p className="text-[15px] text-ink-2">Opening it in the editor…</p>}
            </div>

            <div className="mt-5 flex flex-none flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <div className="flex gap-2 sm:mr-auto">
                <button type="button" onClick={() => camera.current?.click()} disabled={busy} className="btn btn-md btn-secondary flex-1 max-sm:h-13 sm:flex-none">
                  <Camera aria-hidden className="h-[18px] w-[18px]" />
                  {pages.length ? "Add a page" : "Take a photo"}
                </button>
                <button type="button" onClick={() => library.current?.click()} disabled={busy} className="btn btn-md btn-secondary flex-1 max-sm:h-13 sm:flex-none">
                  <ImagePlus aria-hidden className="h-[18px] w-[18px]" />
                  Choose photos
                </button>
              </div>
              {pages.length > 0 && (
                <button type="button" onClick={() => void read()} disabled={busy || !ready} className="btn btn-md btn-primary max-sm:h-13 max-sm:text-[17px]">
                  {busy && <Spinner />}
                  {hasErrors && !busy ? "Try again" : pages.length === 1 ? "Read page" : `Read ${pages.length} pages`}
                </button>
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}

/**
 * A photo ready to send: turned upright, made no bigger than it needs to be
 * and saved as JPEG. A photo the browser can't open (an iPhone HEIC photo on
 * a computer, say) is sent as it is, if the reader takes it.
 */
async function preparePhoto(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.fillStyle = "#fff"; // (a see-through PNG would otherwise come out black)
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    for (const quality of [0.86, 0.75, 0.62]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= SCAN_MAX_BYTES) return blob;
    }
  } catch {
    /* fall through */
  }
  const type = file.type || (/\.(heic|heif)$/i.test(file.name) ? "image/heic" : "");
  if (SCAN_TYPES.includes(type) && file.size <= SCAN_MAX_BYTES) return type === file.type ? file : new Blob([file], { type });
  throw new Error("Mira couldn’t open this photo. Take it again, or choose a JPEG or PNG picture.");
}
