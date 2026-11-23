// Scanning: photos of a paper document → a Mira document. Shared by the
// browser (getting photos ready, putting the pages together) and the server
// (lib/scan.ts reads each page). See components/documents/ScanDocumentButton.

import { blockText, type Block, type Run } from "./rich-text";

/** Photo types the reader takes (the browser turns most others into JPEG first). */
export const SCAN_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
/** Largest photo sent (the hosting platform takes requests up to about 4.5 MB). */
export const SCAN_MAX_BYTES = 4_000_000;
/** Pages in one scan. */
export const SCAN_MAX_PAGES = 20;

/** One page, as the server read it. */
export type ScannedPage = {
  /** Stored text (lib/rich-text). */
  content: string;
  /** A title suggested from the page ("" if none). */
  title: string;
  /** Words corrected while reading (smudged, cut off, misspelt). */
  corrections: number;
  /** Words Mira couldn't read with confidence, as written. */
  unsure: string[];
};

const endsSentence = (t: string) => /[.!?:;”"’')\]]\s*$/.test(t);

/**
 * Puts pages read one at a time back together: a paragraph cut by the page
 * break carries on, and a table that runs onto the next page becomes one table
 * (its header row, if repeated, is left out the second time).
 */
export function joinPages(pages: Block[][]): Block[] {
  const out: Block[] = [];
  for (const page of pages) {
    const last = out.at(-1);
    const [first, ...rest] = page;
    if (last && first) {
      if (last.type === "p" && first.type === "p" && !endsSentence(blockText(last)) && /^[\p{Ll}\p{N}]/u.test(blockText(first).trimStart())) {
        out[out.length - 1] = { type: "p", runs: [...last.runs, { text: " ", marks: [] }, ...first.runs] };
        out.push(...rest);
        continue;
      }
      if (last.type === "table" && first.type === "table" && last.rows[0]?.length === first.rows[0]?.length) {
        const rowText = (row: Run[][]) => row.map((cell) => cell.map((r) => r.text).join("").trim().toLowerCase()).join("|");
        const repeated = rowText(first.rows[0]) === rowText(last.rows[0]);
        out[out.length - 1] = { type: "table", rows: [...last.rows, ...(repeated ? first.rows.slice(1) : first.rows)] };
        out.push(...rest);
        continue;
      }
    }
    out.push(...page);
  }
  return out;
}
