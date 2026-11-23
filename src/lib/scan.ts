import "server-only";
import { z } from "zod";
import { generateJson, modelChain, ReviewUnavailableError } from "./review/gemini";
import { evenRows, serializeDoc, type Block, type Run, type TextType } from "./rich-text";
import type { ScannedPage } from "./scan-pages";

/*
 * Reads a photo of a page into document text (headings, paragraphs, lists,
 * tables), correcting words that weren't clear on the page as it goes. The
 * AI review then checks the result like any other document.
 */

const PageSchema = z.object({
  readable: z.boolean().describe("False if the photo has no document text to read (not a page, or far too blurry or dark to read)"),
  title: z.string().describe("A short title for the document, from its heading or what it is ('Letter to Mr Bello', 'Staff meeting minutes'). Empty if unsure"),
  blocks: z.array(
    z.object({
      type: z.enum(["heading", "subheading", "paragraph", "bullet", "numbered", "table"]),
      text: z.string().describe("The block's text (empty for a table)"),
      rows: z.array(z.array(z.string())).describe("Tables only: the cells of each row, the header row first. Empty for every other block"),
    }),
  ),
  corrections: z
    .array(z.object({ read: z.string().describe("What the page seemed to say"), wrote: z.string().describe("What you wrote instead") }))
    .describe("Every word you corrected"),
  unsure: z.array(z.string()).describe("Words you could not read with confidence, exactly as you wrote them"),
});

const SYSTEM = `You turn a photo of a page into editable text. The page may be printed, typed or handwritten: a letter, a form, notes, minutes, a report, a receipt.

Read every word on the page, in reading order, as blocks:
- heading: the document's title or a main heading. subheading: a smaller heading.
- paragraph: running text. Join the lines of a paragraph into one — where the page's lines happen to end is not where the writer's lines end. Keep a line break (\\n) only where the writer started a new line on purpose: an address, a signature block, lines of a poem.
- bullet / numbered: one block per item, without the bullet or number itself.
- table: anything laid out in rows and columns, including forms with labels and answers side by side. Give every row the same number of cells, header row first, and leave a cell empty if it is empty on the page.

Correct as you read, and list every correction:
- a word that is smudged, faint, cut off or badly written: write the word the writer clearly meant, judging from the context.
- an obvious misspelling ("recieve", "goverment"): write it correctly.
Change nothing else. Keep the writer's wording, grammar, punctuation, capitals, names, numbers, dates and amounts exactly as written (₦, $ and £ amounts included). Never add, summarise, explain, translate or leave out text.

Leave out page numbers, a header or footer repeated on every page, and things that are not text: logos, pictures, stamps, handwritten signatures (keep a printed name under a signature). Do not describe images.

If a word cannot be read at all, write your best guess and list it under unsure. If the photo has no document text, set readable to false and return no blocks.`;

const TYPE: Record<Exclude<z.infer<typeof PageSchema>["blocks"][number]["type"], "table">, TextType> = {
  heading: "h1",
  subheading: "h2",
  paragraph: "p",
  bullet: "ul",
  numbered: "ol",
};

/** Spaces tidied, line breaks kept (one at a time). */
const tidy = (t: string) =>
  t
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
const runs = (t: string): Run[] => (t ? [{ text: t, marks: [] }] : []);

function toBlocks(page: z.infer<typeof PageSchema>): Block[] {
  const out: Block[] = [];
  for (const b of page.blocks) {
    if (b.type === "table") {
      const rows = b.rows.map((row) => row.map((cell) => runs(tidy(cell)))).filter((row) => row.some((cell) => cell.length));
      if (rows.length) out.push({ type: "table", rows: evenRows(rows) });
      continue;
    }
    let text = tidy(b.text);
    // (In case the bullet or number came along.)
    if (b.type === "bullet") text = text.replace(/^[•●▪◦*–-]\s+/, "");
    if (b.type === "numbered") text = text.replace(/^\(?\d{1,3}[.)]\s+/, "");
    if (b.type !== "paragraph") text = text.replace(/\n/g, " ");
    if (text) out.push({ type: TYPE[b.type], runs: runs(text) });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ScanUnreadableError extends Error {}

/**
 * Reads one page. When the AI is busy or slow it waits and tries again until
 * `runEnds` (epoch ms). Throws ScanUnreadableError if there's no text in the
 * photo, and the last error if it couldn't be read in time.
 */
export async function readPage(opts: {
  image: { mimeType: string; data: string };
  page: number;
  pages: number;
  runEnds: number;
}): Promise<ScannedPage> {
  const waits = [4_000, 8_000, 15_000, 25_000, 40_000];
  for (let round = 0; ; round++) {
    try {
      const { data } = await generateJson({
        stage: "scan",
        schema: PageSchema,
        system: SYSTEM,
        prompt: opts.pages > 1 ? `Page ${opts.page} of ${opts.pages}. Read this page.` : "Read this page.",
        images: [opts.image],
        thinking: "low", // reading a page needs little reasoning; it's quicker and cheaper
        chain: modelChain(),
        deadline: Math.min(opts.runEnds, Date.now() + 150_000),
        firstModelMaxMs: 100_000,
      });
      const blocks = data.readable ? toBlocks(data) : [];
      if (!blocks.length) throw new ScanUnreadableError("No text in the photo.");
      return {
        content: serializeDoc(blocks),
        title: tidy(data.title).replace(/\n/g, " ").slice(0, 120),
        corrections: data.corrections.filter((c) => c.read.trim() !== c.wrote.trim()).length,
        unsure: [...new Set(data.unsure.map((w) => tidy(w).replace(/\n/g, " ")).filter((w) => w && w.length <= 40))].slice(0, 12),
      };
    } catch (err) {
      if (err instanceof ScanUnreadableError || err instanceof ReviewUnavailableError) throw err;
      const wait = waits[Math.min(round, waits.length - 1)];
      // Not enough time left for another go.
      if (Date.now() + wait + 30_000 > opts.runEnds) throw err;
      console.warn(`Scan: page ${opts.page} not read yet (${err instanceof Error ? err.message : err}); trying again in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}
