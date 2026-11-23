import { NextResponse } from "next/server";
import { getSubscription } from "@/lib/billing";
import { hasAccess } from "@/lib/billing-rules";
import { getFeatures } from "@/lib/features";
import { readPage, ScanUnreadableError } from "@/lib/scan";
import { SCAN_MAX_BYTES, SCAN_MAX_PAGES, SCAN_TYPES } from "@/lib/scan-pages";
import { createClient } from "@/lib/supabase/server";

// Reading a dense page can take a while, more so when the AI is busy.
export const maxDuration = 300;

/** Stop starting new attempts this long after the request began. */
const RUN_BUDGET_MS = 280_000;

/**
 * POST /api/scan — one photo of a page (multipart: `image`, and `page` /
 * `pages` for its place in the scan) → that page as document text
 * (ScannedPage). Nothing is stored: the photo is read and dropped, and the
 * browser makes the document from the pages.
 */
export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  // Same rule as the app's pages (the proxy doesn't check /api routes).
  if ((await getFeatures()).billing) {
    const { sub, missing } = await getSubscription(claims.claims.sub);
    if (!missing && !hasAccess(sub)) return NextResponse.json({ error: "Your subscription has ended. Renew it on the Billing page to scan documents." }, { status: 402 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "That photo didn’t arrive. Please try again." }, { status: 400 });
  }
  const image = form.get("image");
  if (!(image instanceof File) || !image.size) return NextResponse.json({ error: "That photo didn’t arrive. Please try again." }, { status: 400 });
  if (!SCAN_TYPES.includes(image.type)) return NextResponse.json({ error: "Mira can read JPEG, PNG, WebP and iPhone (HEIC) photos." }, { status: 415 });
  if (image.size > SCAN_MAX_BYTES) return NextResponse.json({ error: "That photo is too large. Take it again, or choose a smaller copy." }, { status: 413 });
  const pages = Math.max(1, Math.min(SCAN_MAX_PAGES, Math.floor(Number(form.get("pages"))) || 1));
  const page = Math.max(1, Math.min(pages, Math.floor(Number(form.get("page"))) || 1));

  try {
    const result = await readPage({
      image: { mimeType: image.type, data: Buffer.from(await image.arrayBuffer()).toString("base64") },
      page,
      pages,
      runEnds: Date.now() + RUN_BUDGET_MS,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ScanUnreadableError) {
      return NextResponse.json(
        { error: "Mira couldn’t find any writing in this photo. Take it again with the whole page in view, flat and in good light.", unreadable: true },
        { status: 422 },
      );
    }
    // Busy, slow or not set up: the details are in the server log, not for the writer.
    console.error(`Scan failed (page ${page} of ${pages}):`, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Mira couldn’t read this page just now. Please try again in a minute." }, { status: 503 });
  }
}
