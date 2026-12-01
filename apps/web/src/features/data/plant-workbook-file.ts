/**
 * Lays out the two Excel downloads from the plant workbook definition (contracts:
 * PLANT_WORKBOOK):
 *
 * - the export: an About sheet, then every sheet filled from the plant as it is now;
 * - the template: an Instructions sheet, then each sheet a plant supplies, with a header row,
 *   an explanation row, an example row and drop-down lists for columns with fixed values.
 */
import { CANONICAL_UNIT, PLANT_WORKBOOK, Quantity, type PlantExport, type WorkbookSheet } from "@pdm/contracts";
import type { TFunction } from "i18next";
import { columnName, sheetRef, type XlsxCell, type XlsxSheet } from "../../shared/xlsx";

/** How far down the template's drop-down lists reach. */
export const TEMPLATE_ROWS = 5000;
/** Template layout: row 1 headers, row 2 explanations, row 3 the example, data from row 3 on. */
export const TEMPLATE_FIRST_DATA_ROW = 3;
const LISTS_SHEET = "Lists";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function widthsFor(columns: readonly string[], rows: readonly (readonly XlsxCell[])[]): number[] {
  return columns.map((header, i) => {
    let longest = header.length;
    for (const row of rows.slice(0, 300)) longest = Math.max(longest, String(row[i] ?? "").length);
    return clamp(longest + 2, 8, 48);
  });
}

function dataSheet(sheet: WorkbookSheet, rows: PlantExport["sheets"][keyof PlantExport["sheets"]]): XlsxSheet {
  const keys = sheet.columns.map((c) => c.key);
  const body = rows.map((r) => keys.map((k) => r[k] ?? null));
  return { name: sheet.name, rows: [keys, ...body], headerRows: [0], freezeRows: 1, widths: widthsFor(keys, body) };
}

export function exportWorkbook(data: PlantExport, info: { scopeName: string; exportedAt: string }, t: TFunction): XlsxSheet[] {
  const about: XlsxCell[][] = [
    [t("data.excel.export.title")],
    [t("data.excel.export.simulated")],
    [],
    [t("data.excel.export.scope"), info.scopeName],
    [t("data.excel.export.asOf"), data.asOf],
    [t("data.excel.export.exportedAt"), info.exportedAt],
    [],
    [t("data.excel.sheet"), t("data.excel.holds"), t("data.excel.rows")],
    ...PLANT_WORKBOOK.map((s) => [s.name, s.purpose, data.sheets[s.id].length]),
  ];
  return [
    { name: t("data.excel.aboutSheet"), rows: about, headerRows: [0, 7], noteRows: [1], widths: [28, 70, 10] },
    ...PLANT_WORKBOOK.map((s) => dataSheet(s, data.sheets[s.id])),
  ];
}

export function templateWorkbook(t: TFunction): XlsxSheet[] {
  const supplied = PLANT_WORKBOOK.filter((s) => s.supplied);

  // Each list of allowed values goes in its own column of a hidden sheet; drop-downs point there.
  const lists: string[][] = [];
  const listRef = (values: readonly string[]) => {
    let i = lists.findIndex((l) => l.length === values.length && l.every((v, j) => v === values[j]));
    if (i < 0) i = lists.push([...values]) - 1;
    const col = columnName(i);
    return `${sheetRef(LISTS_SHEET)}!$${col}$1:$${col}$${values.length}`;
  };

  const sheets: XlsxSheet[] = supplied.map((s) => {
    const keys = s.columns.map((c) => c.key);
    const explain = s.columns.map((c) =>
      [
        t(c.required ? "data.excel.template.required" : "data.excel.template.optional"),
        c.description,
        c.allowed ? t("data.excel.template.pick") : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    const example = s.columns.map((c) => (c.example === "" ? null : c.example));
    return {
      name: s.name,
      rows: [keys, explain, example],
      headerRows: [0],
      noteRows: [1],
      freezeRows: 2,
      widths: s.columns.map((c) => clamp(Math.max(c.key.length, String(c.example).length) + 4, 14, 36)),
      validations: s.columns.flatMap((c, i) =>
        c.allowed ? [{ column: i, fromRow: TEMPLATE_FIRST_DATA_ROW, toRow: TEMPLATE_ROWS, source: listRef(c.allowed) }] : [],
      ),
    };
  });

  const units = Quantity.options.map((q) => [q, CANONICAL_UNIT[q]]);
  const instructions: XlsxCell[][] = [
    [t("data.excel.template.title")],
    [t("data.excel.template.intro")],
    [],
    [t("data.excel.template.howTitle")],
    [t("data.excel.template.step1")],
    [t("data.excel.template.step2")],
    [t("data.excel.template.step3")],
    [t("data.excel.template.step4")],
    [t("data.excel.template.step5")],
    [],
    [t("data.excel.sheet"), t("data.excel.holds")],
    ...supplied.map((s) => [s.name, s.purpose]),
    [],
    [t("data.excel.template.quantity"), t("data.excel.template.unit")],
    ...units,
  ];
  const sheetTableHeader = 10;
  const unitHeader = sheetTableHeader + supplied.length + 2;
  const longest = Math.max(...lists.map((l) => l.length), 1);
  const listRows = Array.from({ length: longest }, (_, r) => lists.map((l) => l[r] ?? null));

  return [
    { name: t("data.excel.instructionsSheet"), rows: instructions, headerRows: [0, 3, sheetTableHeader, unitHeader], widths: [30, 90] },
    ...sheets,
    { name: LISTS_SHEET, rows: listRows, hidden: true },
  ];
}

/** e.g. pdm-plant-data-enterprise-2026-11-26-0815.xlsx */
export function exportFileName(scopeId: string, asOf: string): string {
  const stamp = asOf.slice(0, 16).replace("T", "-").replace(":", "");
  return `pdm-plant-data-${scopeId.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}-${stamp}.xlsx`;
}

export const TEMPLATE_FILE_NAME = "pdm-plant-data-template.xlsx";
