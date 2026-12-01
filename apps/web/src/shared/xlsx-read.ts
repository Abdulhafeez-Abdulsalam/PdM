/**
 * Reads an Excel (.xlsx) workbook into rows of cells, for the plant import. Only what that needs:
 * each sheet's cell values (text, numbers, true/false, formula results) keyed by the header in
 * row 1, and whether the workbook counts dates from 1904. No styles, no formulas re-calculated.
 *
 * The file comes from the user, so it is treated with care: only the parts needed are unzipped,
 * and a part that would unpack to something huge (a "zip bomb") is refused.
 */
import type { RawCell, RawWorkbook } from "@pdm/contracts";
import { strFromU8, unzipSync } from "fflate";

/** Largest a single unpacked part may be. A 30,000-sensor sheet is far below this. */
const MAX_PART_BYTES = 64 * 1024 * 1024;

export class XlsxReadError extends Error {
  constructor(readonly reason: "not_xlsx" | "too_big" | "damaged") {
    super(reason);
    this.name = "XlsxReadError";
  }
}

const NEEDED = /^(xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/worksheets\/[^/]+\.xml)$/;

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new XlsxReadError("damaged");
  return doc;
}

/** Elements by local name, whatever namespace prefix the writer used. */
const all = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS("*", name));

/** The text of a shared or inline string: every <t> in it, leaving out phonetic hints (<rPh>). */
function textOf(si: Element): string {
  return all(si, "t")
    .filter((t) => !t.parentElement || t.parentElement.localName !== "rPh")
    .map((t) => t.textContent ?? "")
    .join("");
}

/** "AB12" → column index 27 (0-based). */
export function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64);
  return n - 1;
}

export function readXlsx(bytes: Uint8Array): RawWorkbook {
  // A zip file starts "PK". An old .xls or a CSV doesn't.
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new XlsxReadError("not_xlsx");
  let files: Record<string, Uint8Array>;
  try {
    let tooBig = false;
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!NEEDED.test(f.name)) return false;
        if (f.originalSize > MAX_PART_BYTES) tooBig = true;
        return !tooBig;
      },
    });
    if (tooBig) throw new XlsxReadError("too_big");
  } catch (error) {
    if (error instanceof XlsxReadError) throw error;
    throw new XlsxReadError("damaged");
  }
  const part = (name: string) => (files[name] ? strFromU8(files[name]) : null);
  const workbookXml = part("xl/workbook.xml");
  const relsXml = part("xl/_rels/workbook.xml.rels");
  if (!workbookXml || !relsXml) throw new XlsxReadError("not_xlsx");

  const workbook = parseXml(workbookXml);
  const date1904 = all(workbook, "workbookPr").some((e) => ["1", "true"].includes(e.getAttribute("date1904") ?? ""));
  const targets = new Map(
    all(parseXml(relsXml), "Relationship").map((r) => {
      const target = r.getAttribute("Target") ?? "";
      return [r.getAttribute("Id") ?? "", target.startsWith("/") ? target.slice(1) : `xl/${target}`] as const;
    }),
  );
  const shared = (() => {
    const xml = part("xl/sharedStrings.xml");
    return xml ? all(parseXml(xml), "si").map(textOf) : [];
  })();

  const sheets: RawWorkbook["sheets"] = {};
  for (const sheet of all(workbook, "sheet")) {
    const name = sheet.getAttribute("name") ?? "";
    const rid =
      sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? sheet.getAttribute("r:id");
    const xml = rid ? part(targets.get(rid) ?? "") : null;
    if (!name || !xml) continue;

    const grid = new Map<number, Map<number, RawCell>>();
    for (const row of all(parseXml(xml), "row")) {
      const rowNumber = Number(row.getAttribute("r"));
      const cells = new Map<number, RawCell>();
      let nextColumn = 0;
      for (const c of all(row, "c")) {
        const ref = c.getAttribute("r");
        const col = ref ? columnIndex(ref) : nextColumn;
        nextColumn = col + 1;
        const type = c.getAttribute("t");
        const v = all(c, "v")[0]?.textContent ?? null;
        let value: RawCell = null;
        if (type === "s") value = v === null ? null : (shared[Number(v)] ?? null);
        else if (type === "inlineStr") value = all(c, "is")[0] ? textOf(all(c, "is")[0]!) : null;
        else if (type === "b") value = v === "1";
        else if (type === "str" || type === "e") value = v;
        else if (v !== null && v !== "") value = Number(v);
        if (value !== null && value !== "") cells.set(col, value);
      }
      grid.set(Number.isFinite(rowNumber) && rowNumber > 0 ? rowNumber : grid.size + 1, cells);
    }

    const headerRow = grid.get(1) ?? new Map<number, RawCell>();
    const width = Math.max(-1, ...headerRow.keys()) + 1;
    const headers = Array.from({ length: width }, (_, i) => String(headerRow.get(i) ?? ""));
    const rows = [...grid.entries()]
      .filter(([r]) => r > 1)
      .sort(([a], [b]) => a - b)
      .map(([row, cells]) => ({
        row,
        cells: Object.fromEntries(headers.flatMap((h, i) => (h ? [[h, cells.get(i) ?? null]] : []))) as Record<string, RawCell>,
      }));
    sheets[name] = { headers, rows };
  }
  return { sheets, date1904 };
}
