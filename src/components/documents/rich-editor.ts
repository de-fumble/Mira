// The document editor's link between ProseMirror (what's on screen) and the
// stored text / plain words (lib/rich-text): converting both ways, mapping
// plain-text positions (review issues, dictation) onto the editor, and
// putting dictated text in.

import { Extension, type Editor, type JSONContent } from "@tiptap/core";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { evenRows, separator, trimTrailingEmpty, type Block, type Mark, type Run, type TextType } from "@/lib/rich-text";

const MARK_NAME: Record<Mark, string> = { b: "bold", i: "italic", u: "underline" };
const MARK_OF: Record<string, Mark> = { bold: "b", italic: "i", underline: "u" };

/** Blocks → the editor's content. */
export function blocksToContent(blocks: Block[]): JSONContent {
  const inline = (runs: Run[]): JSONContent[] =>
    runs.flatMap((r) =>
      r.text.split("\n").flatMap((t, i) => [
        ...(i ? [{ type: "hardBreak" }] : []),
        ...(t ? [{ type: "text", text: t, ...(r.marks.length ? { marks: r.marks.map((m) => ({ type: MARK_NAME[m] })) } : {}) }] : []),
      ]),
    );
  const content: JSONContent[] = [];
  for (const b of blocks) {
    if (b.type === "table") {
      content.push({
        type: "table",
        content: evenRows(b.rows).map((row, r) => ({
          type: "tableRow",
          content: row.map((cell) => {
            const body = inline(cell);
            return { type: r === 0 ? "tableHeader" : "tableCell", content: [{ type: "paragraph", ...(body.length ? { content: body } : {}) }] };
          }),
        })),
      });
      continue;
    }
    const body = inline(b.runs);
    const para: JSONContent = { type: "paragraph", ...(body.length ? { content: body } : {}) };
    if (b.type === "p") content.push(para);
    else if (b.type === "h1" || b.type === "h2") content.push({ ...para, type: "heading", attrs: { level: b.type === "h1" ? 1 : 2 } });
    else {
      const listType = b.type === "ul" ? "bulletList" : "orderedList";
      const last = content.at(-1);
      const item = { type: "listItem", content: [para] };
      if (last?.type === listType) last.content!.push(item);
      else content.push({ type: listType, content: [item] });
    }
  }
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

/**
 * The editor's document as blocks (what gets saved) and as plain words (what
 * the review reads), with where each plain character sits in the editor.
 * `plain` is exactly what the server gets from the saved text.
 */
export type DocModel = {
  blocks: Block[];
  plain: string;
  /** Editor position of the cursor just before plain character k (k = 0…plain.length). */
  at: Int32Array;
  /** Whether plain character k is a character in the editor (not a gap between blocks). */
  isText: Uint8Array;
};

export function docModel(doc: PMNode): DocModel {
  // A stretch of text in the editor: a paragraph, heading or list item, or one table cell.
  // `real[k]`: character k is in the editor (not the line between two paragraphs of a cell).
  type Seg = { runs: Run[]; start: number; end: number; pos: number[]; real: number[] };
  type Item = { block: Block; segs: Seg[] };
  const items: Item[] = [];

  /** A textblock's text with its formatting, and where each character is. */
  const read = (node: PMNode, start: number): Seg => {
    const runs: Run[] = [];
    const pos: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText) {
        const text = child.text ?? "";
        runs.push({ text, marks: child.marks.map((m) => MARK_OF[m.type.name]).filter(Boolean) });
        for (let k = 0; k < text.length; k++) pos.push(start + offset + k);
      } else if (child.type.name === "hardBreak") {
        runs.push({ text: "\n", marks: [] });
        pos.push(start + offset);
      }
    });
    return { runs, start, end: start + node.content.size, pos, real: pos.map(() => 1) };
  };

  const empty = (at: number): Seg => ({ runs: [], start: at, end: at, pos: [], real: [] });

  /** A table cell: its paragraphs become lines of one cell. */
  const readCell = (cell: PMNode, cellPos: number): Seg => {
    const lines: Seg[] = [];
    cell.descendants((node, p) => {
      if (!node.isTextblock) return true;
      lines.push(read(node, cellPos + 1 + p + 1));
      return false;
    });
    if (!lines.length) return empty(cellPos + 1);
    const seg: Seg = { runs: [], start: lines[0].start, end: lines.at(-1)!.end, pos: [], real: [] };
    lines.forEach((l, i) => {
      if (i) {
        seg.runs.push({ text: "\n", marks: [] });
        seg.pos.push(lines[i - 1].end);
        seg.real.push(0);
      }
      seg.runs.push(...l.runs);
      seg.pos.push(...l.pos);
      seg.real.push(...l.real);
    });
    return seg;
  };

  const readTable = (table: PMNode, pos: number) => {
    const rows: Seg[][] = [];
    table.forEach((row, rowOffset) => {
      const rowPos = pos + 1 + rowOffset;
      const cells: Seg[] = [];
      row.forEach((cell, cellOffset) => {
        const seg = readCell(cell, rowPos + 1 + cellOffset);
        cells.push(seg);
        // A merged cell keeps the columns lined up: the cells it covers are empty.
        for (let k = 1; k < (cell.attrs.colspan ?? 1); k++) cells.push(empty(seg.end));
      });
      rows.push(cells);
    });
    if (!rows.length) return;
    const cols = Math.max(1, ...rows.map((r) => r.length));
    for (const r of rows) while (r.length < cols) r.push(empty(r.at(-1)?.end ?? pos + 1));
    items.push({ block: { type: "table", rows: rows.map((r) => r.map((c) => c.runs)) }, segs: rows.flat() });
  };

  const visit = (node: PMNode, pos: number, listType: TextType | null) => {
    if (node.type.name === "table") return readTable(node, pos);
    if (node.isTextblock) {
      const type: TextType = listType ?? (node.type.name === "heading" ? (node.attrs.level === 1 ? "h1" : "h2") : "p");
      const seg = read(node, pos + 1);
      items.push({ block: { type, runs: seg.runs }, segs: [seg] });
      return;
    }
    const childList: TextType | null =
      node.type.name === "bulletList" ? "ul" : node.type.name === "orderedList" ? "ol" : listType;
    node.forEach((child, offset) => visit(child, pos + 1 + offset, childList));
  };
  doc.forEach((child, offset) => visit(child, offset, null));

  const kept = trimTrailingEmpty(items.map((i) => i.block)).length;
  const list = items.slice(0, kept);
  let plain = "";
  const at: number[] = [];
  const isText: number[] = [];
  /** The characters between two stretches of text (not in the editor). */
  const gap = (sep: string, prev: Seg, next: Seg) => {
    for (let k = 0; k < sep.length; k++) {
      at.push(k === 0 ? prev.end : next.start);
      isText.push(0);
    }
    plain += sep;
  };
  list.forEach((item, i) => {
    item.segs.forEach((seg, j) => {
      if (j) gap("\n", item.segs[j - 1], seg); // table cells: one per line, like rich-text's blockText
      else if (i) gap(separator(list[i - 1].block.type, item.block.type), list[i - 1].segs.at(-1)!, seg);
      for (const r of seg.runs) plain += r.text;
      at.push(...seg.pos);
      isText.push(...seg.real);
    });
  });
  at.push(list.length ? list.at(-1)!.segs.at(-1)!.end : 1);
  return { blocks: list.map((i) => i.block), plain, at: Int32Array.from(at), isText: Uint8Array.from(isText) };
}

/** Plain-text offset → editor position. "end" = just after the character before it. */
export function toPos(m: DocModel, offset: number, side: "start" | "end" = "start"): number {
  const o = Math.max(0, Math.min(offset, m.plain.length));
  if (side === "end" && o > 0 && m.isText[o - 1]) return m.at[o - 1] + 1;
  return m.at[o];
}

/** Editor position → plain-text offset. */
export function toOffset(m: DocModel, pos: number): number {
  let lo = 0;
  let hi = m.at.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (m.at[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  // At the start of a block: the block's first character, not the gap before it.
  while (lo < m.plain.length && !m.isText[lo] && m.at[lo + 1] <= pos) lo++;
  return lo;
}

/**
 * Replaces from…to with plain text ("\n\n" = new paragraph or list item,
 * "\n" = line break). Returns where the new text ends.
 */
export function replaceWithText(tr: Transaction, from: number, to: number, text: string): number {
  const { schema } = tr.doc.type;
  if (to > from) tr.delete(from, to);
  let pos = from;
  text.split(/\n{2,}/).forEach((para, i) => {
    if (i) {
      const $p = tr.doc.resolve(pos);
      const inItem = $p.depth >= 2 && $p.node($p.depth - 1).type.name === "listItem";
      const after = $p.parent.type.name === "heading" ? [{ type: schema.nodes.paragraph }] : undefined;
      tr.split(pos, inItem ? 2 : 1, inItem ? undefined : after);
      pos += inItem ? 4 : 2;
    }
    para.split("\n").forEach((line, j) => {
      if (j) {
        tr.insert(pos, schema.nodes.hardBreak.create());
        pos += 1;
      }
      if (line) {
        tr.insertText(line, pos);
        pos += line.length;
      }
    });
  });
  return pos;
}

/* ------------------------------------------------------------------ */
/* Highlights (review issues, the words being dictated)                */
/* ------------------------------------------------------------------ */

const highlightsKey = new PluginKey<DecorationSet>("miraHighlights");

export type Highlight = { from: number; to: number; className: string; id: string };

export const Highlights = Extension.create({
  name: "miraHighlights",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: highlightsKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, set) => tr.getMeta(highlightsKey) ?? set.map(tr.mapping, tr.doc),
        },
        props: { decorations: (state) => highlightsKey.getState(state) },
      }),
    ];
  },
});

export function setHighlights(view: { state: { doc: PMNode; tr: Transaction }; dispatch: (tr: Transaction) => void }, list: Highlight[]) {
  const { doc } = view.state;
  const size = doc.content.size;
  const decos = list
    .filter((h) => h.to > h.from && h.from >= 0 && h.to <= size)
    .map((h) => Decoration.inline(h.from, h.to, { class: h.className, "data-issue": h.id }));
  view.dispatch(view.state.tr.setMeta(highlightsKey, DecorationSet.create(doc, decos)).setMeta("addToHistory", false));
}

/** Lists stay one level deep (that's what's saved and exported): Tab doesn't indent an item. */
export const FlatLists = Extension.create({
  name: "miraFlatLists",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Tab: () => this.editor.isActive("listItem"),
      "Shift-Tab": () => this.editor.isActive("listItem") && this.editor.commands.liftListItem("listItem"),
    };
  },
});

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

/** A table's first row is always its header row (that's how tables are saved), whatever rows are added, deleted or pasted. */
const HeaderRow = Extension.create({
  name: "miraHeaderRow",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (trs, _old, state) => {
          if (!trs.some((t) => t.docChanged)) return null;
          const { tableHeader, tableCell } = state.schema.nodes;
          let tr: Transaction | null = null;
          state.doc.descendants((node, pos) => {
            if (node.type.name !== "table") return true;
            node.forEach((row, rowOffset, r) => {
              row.forEach((cell, cellOffset) => {
                const want = r === 0 ? tableHeader : tableCell;
                if (cell.type !== want) (tr ??= state.tr).setNodeMarkup(pos + 1 + rowOffset + 1 + cellOffset, want, cell.attrs);
              });
            });
            return false;
          });
          return tr;
        },
      }),
    ];
  },
});

// A cell holds plain paragraphs (no headings, lists or tables inside it), which is what's saved and exported.
export const TableExtensions = [
  // Columns never narrower than this: on a phone a wide table scrolls sideways in its box rather than squashing "₦1,200,000".
  Table.configure({ resizable: false, allowTableNodeSelection: false, cellMinWidth: 110 }),
  TableRow,
  TableHeader.extend({ content: "paragraph+" }),
  TableCell.extend({ content: "paragraph+" }),
  HeaderRow,
];

/** A table change, from the toolbar or said while dictating. */
export type TableAction =
  | { kind: "new"; rows: number; cols: number }
  | { kind: "next" | "prev" | "row" | "column" | "delete_row" | "delete_column" | "exit" };

/** Largest table that can be made in one go. */
export const TABLE_MAX = { rows: 50, cols: 10 };

/** Depth of the innermost `name` node around the selection, or -1. */
function depthOf(state: EditorState, name: string): number {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === name) return d;
  return -1;
}
export const inTable = (state: EditorState) => depthOf(state, "table") >= 0;

const caretAt = (editor: Editor, pos: number) =>
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(Math.max(0, Math.min(pos, editor.state.doc.content.size))))));

/** Below the table the cursor is in (an empty paragraph there, made if needed). */
function leaveTable(editor: Editor) {
  const { state } = editor;
  const d = depthOf(state, "table");
  if (d < 0) return;
  const after = state.selection.$from.after(d);
  const next = state.doc.nodeAt(after);
  if (next?.type.name === "paragraph" && next.content.size === 0) return caretAt(editor, after + 1);
  const tr = state.tr.insert(after, state.schema.nodes.paragraph.create());
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
}

/**
 * Makes a table change with the cursor at `at` (where dictation got to).
 * False when it can't be done there (e.g. "next cell" outside a table).
 * Afterwards the cursor is where the writer carries on: the first cell of a
 * new table or row, the end of the cell moved to, or below the table.
 */
export function runTableAction(editor: Editor, at: number, action: TableAction): boolean {
  caretAt(editor, at);
  const table = inTable(editor.state);
  let ok = true;
  switch (action.kind) {
    case "new": {
      if (table) leaveTable(editor);
      const rows = Math.max(1, Math.min(TABLE_MAX.rows, action.rows));
      const cols = Math.max(1, Math.min(TABLE_MAX.cols, action.cols));
      ok = editor.commands.insertTable({ rows, cols, withHeaderRow: true });
      break;
    }
    case "exit":
      if (!table) return false;
      leaveTable(editor);
      break;
    case "next":
      // At the last cell, a new row (like Tab).
      ok = table && (editor.commands.goToNextCell() || editor.chain().addRowAfter().goToNextCell().run());
      break;
    case "prev":
      ok = table && editor.commands.goToPreviousCell();
      break;
    case "row": {
      const d = depthOf(editor.state, "tableRow");
      if (d < 0 || !editor.commands.addRowAfter()) return false;
      caretAt(editor, editor.state.selection.$from.after(d) + 1); // first cell of the new row
      break;
    }
    case "column":
      ok = table && editor.commands.addColumnAfter() && editor.commands.goToNextCell();
      break;
    case "delete_row":
      ok = table && editor.commands.deleteRow();
      break;
    case "delete_column":
      ok = table && editor.commands.deleteColumn();
      break;
  }
  if (!ok) return false;
  // Moving to a cell selects its text: carry on after it instead of typing over it.
  const sel = editor.state.selection;
  if (!sel.empty || !(sel instanceof TextSelection)) caretAt(editor, sel.to);
  editor.view.dispatch(editor.state.tr.scrollIntoView());
  return true;
}
