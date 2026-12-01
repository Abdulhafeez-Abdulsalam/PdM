/**
 * A small Excel (.xlsx) writer. An .xlsx file is a zip of XML files; this writes just the parts
 * PdM needs: text and number cells, bold header rows, grey note rows, frozen header rows, column
 * widths, hidden sheets and drop-down lists. Zipped with fflate (no other dependencies).
 *
 * Loaded only when someone downloads a workbook, so it never weighs on page loads.
 */
import { strToU8, zipSync } from "fflate";

export type XlsxCell = string | number | null;

export interface XlsxSheet {
  /** Tab name: at most 31 characters, none of [ ] : * ? / \ */
  name: string;
  rows: readonly (readonly XlsxCell[])[];
  /** 0-based indexes of rows drawn as headers (bold, white on dark blue). */
  headerRows?: readonly number[];
  /** 0-based indexes of rows drawn as notes (small grey italic, wrapped). */
  noteRows?: readonly number[];
  /** Keep the first N rows in view while scrolling. */
  freezeRows?: number;
  /** Column widths in characters. */
  widths?: readonly number[];
  /** Drop-down lists: cells in `column` (0-based) from `fromRow` to `toRow` (1-based, inclusive) offer the values in `source` (an A1 range, e.g. Lists!$A$1:$A$5). */
  validations?: readonly { column: number; fromRow: number; toRow: number; source: string }[];
  hidden?: boolean;
}

const STYLE = { normal: 0, header: 1, note: 2 } as const;

/** 0 → A, 25 → Z, 26 → AA. */
export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Quotes a sheet name for use in a formula: 'Asset condition'!$A$1. */
export const sheetRef = (name: string) => `'${name.replace(/'/g, "''")}'`;

/** XML 1.0 can't hold control characters other than tab, line feed and carriage return, nor U+FFFE/U+FFFF. */
const allowedInXml = (code: number) =>
  (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) && code !== 0xfffe && code !== 0xffff;

function escapeXml(text: string): string {
  let clean = "";
  for (const ch of text) if (allowedInXml(ch.codePointAt(0)!)) clean += ch;
  return clean.replace(/[&<>"]/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`);
}

function cellXml(value: XlsxCell, ref: string, style: number): string {
  const s = style ? ` s="${style}"` : "";
  if (value === null || value === "") return style ? `<c r="${ref}"${s}/>` : "";
  if (typeof value === "number") return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : "";
  // Excel's limit for one cell's text.
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value.slice(0, 32767))}</t></is></c>`;
}

function sheetXml(sheet: XlsxSheet): string {
  const header = new Set(sheet.headerRows ?? []);
  const note = new Set(sheet.noteRows ?? []);
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  ];
  const freeze = sheet.freezeRows ?? 0;
  parts.push(
    freeze > 0
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>',
  );
  if (sheet.widths?.length) {
    parts.push("<cols>");
    sheet.widths.forEach((w, i) => parts.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`));
    parts.push("</cols>");
  }
  parts.push("<sheetData>");
  sheet.rows.forEach((row, r) => {
    const style = header.has(r) ? STYLE.header : note.has(r) ? STYLE.note : STYLE.normal;
    const cells = row.map((v, c) => cellXml(v, `${columnName(c)}${r + 1}`, style)).join("");
    if (cells) parts.push(`<row r="${r + 1}">${cells}</row>`);
  });
  parts.push("</sheetData>");
  const validations = sheet.validations ?? [];
  if (validations.length) {
    parts.push(`<dataValidations count="${validations.length}">`);
    for (const v of validations) {
      const col = columnName(v.column);
      parts.push(
        `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${col}${v.fromRow}:${col}${v.toRow}"><formula1>${escapeXml(v.source)}</formula1></dataValidation>`,
      );
    }
    parts.push("</dataValidations>");
  }
  parts.push("</worksheet>");
  return parts.join("");
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3">
<font><sz val="10"/><name val="Arial"/></font>
<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
<font><i/><sz val="9"/><color rgb="FF595959"/><name val="Arial"/></font>
</fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3864"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Builds the .xlsx file's bytes. */
export function buildXlsx(sheets: readonly XlsxSheet[]): Uint8Array {
  if (!sheets.some((s) => !s.hidden)) throw new Error("A workbook needs at least one visible sheet");
  const names = new Set<string>();
  for (const s of sheets) {
    if (!s.name || s.name.length > 31 || /[[\]:*?/\\]/.test(s.name)) throw new Error(`Bad sheet name: ${s.name}`);
    if (names.has(s.name.toLowerCase())) throw new Error(`Duplicate sheet name: ${s.name}`);
    names.add(s.name.toLowerCase());
  }
  const n = sheets.length;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets
          .map(
            (_, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join("") +
        "</Types>",
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    "xl/workbook.xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        sheets
          .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ""} r:id="rId${i + 1}"/>`)
          .join("") +
        "</sheets></workbook>",
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets
          .map(
            (_, i) =>
              `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
          )
          .join("") +
        `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(STYLES),
  };
  sheets.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s))));
  return zipSync(files, { level: 6 });
}

/** Hands the bytes to the browser as a download. */
export function downloadFile(bytes: Uint8Array, fileName: string): void {
  const blob = new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  // Give the browser a moment to start the download before letting the file go.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
