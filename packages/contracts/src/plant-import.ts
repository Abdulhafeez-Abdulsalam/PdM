/**
 * Importing a plant from a filled-in plant workbook (see plant-workbook.ts).
 *
 * 1. The browser reads the .xlsx into raw rows (RawWorkbook) and runs `checkPlantWorkbook`:
 *    every rule the template states, each problem tied to its sheet, row and column.
 * 2. If there are no errors it has a PlantDefinition, which it can preview (data.previewPlant)
 *    and then apply (data.importPlant).
 * 3. The backend never trusts the browser: data.importPlant runs `checkPlantDefinition` again.
 *
 * Both checks live here so the browser, the simulation and the server agree on the rules.
 */
import { z } from "zod";
import { AssetClass } from "./assets";
import { BusinessLine, Timestamp } from "./common";
import { PLANT_WORKBOOK, type WorkbookColumn, type WorkbookSheetId } from "./plant-workbook";
import { CANONICAL_UNIT, Quantity } from "./quantities";
import { TagLimits } from "./tags";

// ── Limits ──────────────────────────────────────────────────────────────────

/** Most a plant may have: the simulation recomputes every asset each simulated second. */
export const IMPORT_LIMITS = { sites: 200, areas: 2000, assets: 5000, sensors: 30000 } as const;
/** How many problems are reported before the check stops listing them. */
export const MAX_REPORTED_ISSUES = 1000;

/** IDs end up in URLs and in the hierarchy: letters, digits, dot, dash, underscore; 1–64 characters. */
export const IMPORT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ImportId = z.string().regex(IMPORT_ID);

/** IDs the app makes for the hierarchy above sites, so the checker can refuse clashes. */
export const ENTERPRISE_NODE_ID = "enterprise";
export const importedRegionId = (index: number) => `R-${index + 1}`;
export const importedBusinessUnitId = (regionId: string, businessUnit: string) =>
  `BU-${regionId.slice(2)}-${businessUnit.replace(/[^A-Za-z0-9]+/g, "").toUpperCase()}`;

// ── The imported plant ─────────────────────────────────────────────────────

/** Where an item came from in the workbook (its Excel row), for messages. */
const SourceRow = z.number().int().min(1).optional();

export const ImportedSite = z.object({
  siteId: ImportId,
  name: z.string().min(1).max(200),
  region: z.string().min(1).max(100),
  businessUnit: z.string().min(1).max(100),
  category: BusinessLine,
  timezone: z.string().min(1).max(64),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  row: SourceRow,
});
export type ImportedSite = z.infer<typeof ImportedSite>;

export const ImportedArea = z.object({ areaId: ImportId, siteId: ImportId, name: z.string().min(1).max(200), row: SourceRow });
export type ImportedArea = z.infer<typeof ImportedArea>;

export const ImportedAsset = z.object({
  assetId: ImportId,
  name: z.string().min(1).max(200),
  siteId: ImportId,
  areaId: ImportId,
  assetClass: AssetClass,
  parentAssetId: ImportId.nullable(),
  manufacturer: z.string().max(200).nullable(),
  model: z.string().max(200).nullable(),
  serialNumber: z.string().max(200).nullable(),
  /** YYYY-MM-DD */
  commissioned: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  criticality: z.number().int().min(1).max(5),
  row: SourceRow,
});
export type ImportedAsset = z.infer<typeof ImportedAsset>;

export const ImportedSensor = z.object({
  tagId: ImportId,
  assetId: ImportId,
  signal: z.string().min(1).max(64),
  description: z.string().max(200).nullable(),
  quantity: Quantity,
  limits: TagLimits,
  row: SourceRow,
});
export type ImportedSensor = z.infer<typeof ImportedSensor>;

export const PlantDefinition = z.object({
  /** What people call it, e.g. the workbook's file name. */
  name: z.string().min(1).max(200),
  sites: z.array(ImportedSite).min(1).max(IMPORT_LIMITS.sites),
  areas: z.array(ImportedArea).min(1).max(IMPORT_LIMITS.areas),
  assets: z.array(ImportedAsset).min(1).max(IMPORT_LIMITS.assets),
  sensors: z.array(ImportedSensor).max(IMPORT_LIMITS.sensors),
});
export type PlantDefinition = z.infer<typeof PlantDefinition>;

// ── Problems ────────────────────────────────────────────────────────────────

export const ImportIssue = z.object({
  severity: z.enum(["error", "warning"]),
  /** The sheet's tab name, as in the workbook. */
  sheet: z.string(),
  /** The Excel row, when the problem is in one row. */
  row: z.number().int().min(1).nullable(),
  /** The column key, when the problem is in one cell or column. */
  column: z.string().nullable(),
  message: z.string().min(1),
});
export type ImportIssue = z.infer<typeof ImportIssue>;

/** What a plant would bring in, for the preview. */
export const PlantSummary = z.object({
  sites: z.number().int(),
  areas: z.number().int(),
  assets: z.number().int(),
  sensors: z.number().int(),
  byCategory: z.array(z.object({ category: BusinessLine, sites: z.number().int(), assets: z.number().int() })),
});
export type PlantSummary = z.infer<typeof PlantSummary>;

export const PlantPreview = z.object({
  ok: z.boolean(),
  issues: z.array(ImportIssue),
  summary: PlantSummary,
  /** Sensors the simulation has a model for (realistic readings and faults) vs. a steady value. */
  modelledSensors: z.number().int(),
  steadySensors: z.number().int(),
});
export type PlantPreview = z.infer<typeof PlantPreview>;

/** Which plant PdM is running on. */
export const PlantInfo = z.object({
  source: z.enum(["demo", "imported"]),
  name: z.string(),
  /** When it was loaded (simulated time), and by whom; null for the demo plant built at start. */
  loadedAt: Timestamp.nullable(),
  loadedBy: z.string().nullable(),
  summary: PlantSummary,
});
export type PlantInfo = z.infer<typeof PlantInfo>;

export const ImportPlantRequest = z.object({ plant: PlantDefinition });
export type ImportPlantRequest = z.infer<typeof ImportPlantRequest>;

// ── Reading a workbook ──────────────────────────────────────────────────────

export type RawCell = string | number | boolean | null;
export interface RawSheet {
  /** Row 1, as written. */
  headers: string[];
  /** Every row after the first, with its Excel row number; cells keyed by header. */
  rows: { row: number; cells: Record<string, RawCell> }[];
}
export interface RawWorkbook {
  /** Keyed by tab name, as in the file. */
  sheets: Record<string, RawSheet>;
  /** The workbook counts dates from 1904 (old Mac Excel) rather than 1900. */
  date1904?: boolean;
}

type Kind = "id" | "text" | "number" | "integer" | "date";
const KIND: Record<string, Kind> = {
  site_id: "id",
  area_id: "id",
  asset_id: "id",
  parent_asset_id: "id",
  tag_id: "id",
  latitude: "number",
  longitude: "number",
  criticality: "integer",
  commissioned: "date",
  low_trip: "number",
  low_alarm: "number",
  low_alert: "number",
  high_alert: "number",
  high_alarm: "number",
  high_trip: "number",
};
const kindOf = (c: WorkbookColumn): Kind => KIND[c.key] ?? "text";

/** Excel stores dates as days since 1899-12-30 (or 1904-01-01). */
export function excelSerialToDate(serial: number, date1904 = false): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return new Date(epoch + Math.round(serial) * 86_400_000).toISOString().slice(0, 10);
}

const isRealDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

class Issues {
  readonly list: ImportIssue[] = [];
  private errors = 0;
  add(severity: ImportIssue["severity"], sheet: string, row: number | null, column: string | null, message: string) {
    if (severity === "error") this.errors++;
    if (this.list.length < MAX_REPORTED_ISSUES) this.list.push({ severity, sheet, row, column, message });
  }
  error = (sheet: string, row: number | null, column: string | null, message: string) => this.add("error", sheet, row, column, message);
  warn = (sheet: string, row: number | null, column: string | null, message: string) => this.add("warning", sheet, row, column, message);
  get hasErrors() {
    return this.errors > 0;
  }
  get errorCount() {
    return this.errors;
  }
}

const sheetName = (id: WorkbookSheetId) => PLANT_WORKBOOK.find((s) => s.id === id)!.name;

/** Rows 2 of the template explain each column; skipped when still there. */
const isExplanationRow = (cells: Record<string, RawCell>) => {
  const texts = Object.values(cells).filter((v) => v !== null && v !== "");
  return texts.length > 0 && texts.every((v) => typeof v === "string" && /^(Required|Optional)\./.test(v));
};

type Clean = Record<string, string | number | null>;

/** Reads one sheet's rows into typed values, reporting cell-level problems. */
function readSheet(raw: RawWorkbook, id: WorkbookSheetId, issues: Issues): { row: number; values: Clean }[] | null {
  const spec = PLANT_WORKBOOK.find((s) => s.id === id)!;
  const name = Object.keys(raw.sheets).find((n) => n.trim().toLowerCase() === spec.name.toLowerCase());
  if (!name) {
    issues.error(spec.name, null, null, `The workbook has no "${spec.name}" sheet. Start from the PdM template, which has one.`);
    return null;
  }
  const sheet = raw.sheets[name]!;
  const headers = sheet.headers.map((h) => h.trim().toLowerCase());
  const missing = spec.columns.filter((c) => c.required && !headers.includes(c.key));
  for (const c of missing)
    issues.error(spec.name, 1, c.key, `Column "${c.key}" is missing from row 1. Keep the template's column names as they are.`);
  if (missing.length) return null;
  const known = new Set(spec.columns.map((c) => c.key));
  for (const h of headers)
    if (h && !known.has(h)) issues.warn(spec.name, 1, h, `Column "${h}" isn't part of the template, so it is ignored.`);

  const out: { row: number; values: Clean }[] = [];
  let sawExample = false;
  for (const { row, cells: rawCells } of sheet.rows) {
    const cells: Record<string, RawCell> = {};
    for (const [k, v] of Object.entries(rawCells)) cells[k.trim().toLowerCase()] = typeof v === "string" ? v.trim() : v;
    if (Object.values(cells).every((v) => v === null || v === "")) continue;
    if (row === 2 && isExplanationRow(cells)) continue;
    // The template's example is its first data row; a later row with the same values is real data
    // (the examples are taken from the demo plant, so an exported demo plant contains them).
    const first = out.length === 0 && !sawExample;
    const isExample = first && spec.columns.every((c) => c.example === "" || String(cells[c.key] ?? "") === String(c.example));
    if (isExample) {
      sawExample = true;
      issues.error(spec.name, row, null, "This is still the template's example row. Replace it with real data or delete it.");
      continue;
    }

    const values: Clean = {};
    for (const c of spec.columns) {
      const v = cells[c.key] ?? null;
      const empty = v === null || v === "";
      if (empty) {
        if (c.required) issues.error(spec.name, row, c.key, `${c.key} is required.`);
        values[c.key] = null;
        continue;
      }
      const kind = kindOf(c);
      if (kind === "number" || kind === "integer") {
        const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
        if (!Number.isFinite(n)) {
          issues.error(spec.name, row, c.key, `"${String(v)}" isn't a number. Use digits, with a full stop for decimals.`);
          values[c.key] = null;
          continue;
        }
        if (kind === "integer" && !Number.isInteger(n)) {
          issues.error(spec.name, row, c.key, `${c.key} must be a whole number, not ${n}.`);
          values[c.key] = null;
          continue;
        }
        values[c.key] = n;
      } else if (kind === "date") {
        const s = typeof v === "number" ? excelSerialToDate(v, raw.date1904) : String(v);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !isRealDate(s)) {
          issues.error(spec.name, row, c.key, `"${String(v)}" isn't a date. Write it as YYYY-MM-DD.`);
          values[c.key] = null;
          continue;
        }
        values[c.key] = s;
      } else {
        const s = String(v);
        if (kind === "id" && !IMPORT_ID.test(s)) {
          issues.error(
            spec.name,
            row,
            c.key,
            `"${s}" can't be used as an ID: use 1–64 letters, digits, dots, dashes or underscores, starting with a letter or digit.`,
          );
          values[c.key] = null;
          continue;
        }
        values[c.key] = s;
      }
      if (c.allowed && !c.allowed.includes(String(values[c.key]))) {
        const shown = c.allowed.length <= 8 ? c.allowed.join(", ") : `${c.allowed.slice(0, 8).join(", ")}… (see the drop-down)`;
        issues.error(spec.name, row, c.key, `"${String(v)}" isn't allowed for ${c.key}. Use one of: ${shown}.`);
        values[c.key] = null;
      }
    }
    out.push({ row, values });
  }
  // (An untouched example row has already been reported; saying "no data" as well adds nothing.)
  if (out.length === 0 && !sawExample) issues.error(spec.name, null, null, `The "${spec.name}" sheet has no data rows.`);
  return out;
}

const str = (v: string | number | null | undefined) => (v === null || v === undefined ? null : String(v));

/**
 * Checks a workbook read from Excel against every rule of the template, and builds the plant
 * when it passes. Problems point at the sheet, row and column to fix.
 */
export function checkPlantWorkbook(
  raw: RawWorkbook,
  name: string,
): { plant: PlantDefinition | null; issues: ImportIssue[]; errorCount: number } {
  const issues = new Issues();
  const sites = readSheet(raw, "sites", issues);
  const areas = readSheet(raw, "areas", issues);
  const assets = readSheet(raw, "assets", issues);
  const sensors = readSheet(raw, "sensors", issues);
  // The unit is only in the workbook (PdM keeps values in the standard unit), so it is checked here.
  for (const { row, values: v } of sensors ?? []) {
    const quantity = v.quantity as Quantity | null;
    if (quantity && v.unit !== null && v.unit !== CANONICAL_UNIT[quantity])
      issues.error(
        sheetName("sensors"),
        row,
        "unit",
        `A ${quantity} sensor's values must be in ${CANONICAL_UNIT[quantity]}, not ${String(v.unit)}.`,
      );
  }
  if (!sites || !areas || !assets || !sensors || issues.hasErrors) {
    if (sites && areas && assets && sensors)
      issues.warn(
        "Workbook",
        null,
        null,
        "Checks between sheets (duplicate IDs, references, limits) run once the problems above are fixed.",
      );
    return { plant: null, issues: issues.list, errorCount: issues.errorCount };
  }

  const plant: PlantDefinition = {
    name,
    sites: sites.map(({ row, values: v }) => ({
      siteId: str(v.site_id)!,
      name: str(v.site_name)!,
      region: str(v.region)!,
      businessUnit: str(v.business_unit)!,
      category: str(v.category) as BusinessLine,
      timezone: str(v.timezone)!,
      latitude: v.latitude as number,
      longitude: v.longitude as number,
      row,
    })),
    areas: areas.map(({ row, values: v }) => ({ areaId: str(v.area_id)!, siteId: str(v.site_id)!, name: str(v.area_name)!, row })),
    assets: assets.map(({ row, values: v }) => ({
      assetId: str(v.asset_id)!,
      name: str(v.asset_name)!,
      siteId: str(v.site_id)!,
      areaId: str(v.area_id)!,
      assetClass: str(v.asset_class) as AssetClass,
      parentAssetId: str(v.parent_asset_id),
      manufacturer: str(v.manufacturer),
      model: str(v.model),
      serialNumber: str(v.serial_number),
      commissioned: str(v.commissioned),
      criticality: v.criticality as number,
      row,
    })),
    sensors: sensors.map(({ row, values: v }) => {
      const limits: TagLimits = {};
      for (const [key, field] of LIMIT_COLUMNS) if (typeof v[key] === "number") limits[field] = v[key];
      return {
        tagId: str(v.tag_id)!,
        assetId: str(v.asset_id)!,
        signal: str(v.signal)!,
        description: str(v.description),
        quantity: str(v.quantity) as Quantity,
        limits,
        row,
      };
    }),
  };
  const checked = checkPlantDefinition(plant);
  return { plant: checked.errorCount === 0 ? plant : null, issues: checked.issues, errorCount: checked.errorCount };
}

const LIMIT_COLUMNS = [
  ["low_trip", "lowTrip"],
  ["low_alarm", "lowAlarm"],
  ["low_alert", "lowAlert"],
  ["high_alert", "highAlert"],
  ["high_alarm", "highAlarm"],
  ["high_trip", "highTrip"],
] as const;

/**
 * The rules between rows and sheets: unique IDs, references that resolve, a sensible hierarchy,
 * rising limits, units that match the quantity, real time zones, and the size limits. Run on
 * the browser's side for feedback and again by the simulation before it loads the plant.
 */
export function checkPlantDefinition(plant: PlantDefinition): { issues: ImportIssue[]; errorCount: number } {
  const issues = new Issues();
  const S = sheetName("sites"),
    A = sheetName("areas"),
    AS = sheetName("assets"),
    SE = sheetName("sensors");
  const r = (x: { row?: number }) => x.row ?? null;

  for (const [list, sheet, max] of [
    [plant.sites, S, IMPORT_LIMITS.sites],
    [plant.areas, A, IMPORT_LIMITS.areas],
    [plant.assets, AS, IMPORT_LIMITS.assets],
    [plant.sensors, SE, IMPORT_LIMITS.sensors],
  ] as const) {
    if (list.length > max) issues.error(sheet, null, null, `${list.length} rows is more than PdM can simulate (at most ${max}).`);
  }

  // Sites, areas and assets share one set of IDs (they are all places in the hierarchy).
  const nodeOwner = new Map<string, string>();
  const claim = (id: string, sheet: string, row: number | null, column: string) => {
    const key = id.toLowerCase();
    const owner = nodeOwner.get(key);
    if (owner) issues.error(sheet, row, column, `"${id}" is already used (${owner}). Every site, area and asset needs its own ID.`);
    else nodeOwner.set(key, `${sheet}${row ? ` row ${row}` : ""}`);
  };
  nodeOwner.set(ENTERPRISE_NODE_ID, "the whole company");
  const regions = [...new Set(plant.sites.map((s) => s.region))];
  regions.forEach((name, i) => nodeOwner.set(importedRegionId(i).toLowerCase(), `the ID PdM gives region "${name}"`));
  for (const s of plant.sites) {
    const bu = importedBusinessUnitId(importedRegionId(regions.indexOf(s.region)), s.businessUnit).toLowerCase();
    if (!nodeOwner.has(bu)) nodeOwner.set(bu, `the ID PdM gives business unit "${s.businessUnit}"`);
  }

  const sites = new Map<string, (typeof plant.sites)[number]>();
  for (const s of plant.sites) {
    claim(s.siteId, S, r(s), "site_id");
    sites.set(s.siteId, s);
    if (!isValidTimeZone(s.timezone))
      issues.error(S, r(s), "timezone", `"${s.timezone}" isn't a time zone. Use an IANA name such as Europe/London.`);
    if (s.latitude < -90 || s.latitude > 90) issues.error(S, r(s), "latitude", "Latitude must be between −90 and 90.");
    if (s.longitude < -180 || s.longitude > 180) issues.error(S, r(s), "longitude", "Longitude must be between −180 and 180.");
  }

  const areas = new Map<string, (typeof plant.areas)[number]>();
  for (const a of plant.areas) {
    claim(a.areaId, A, r(a), "area_id");
    areas.set(a.areaId, a);
    if (!sites.has(a.siteId)) issues.error(A, r(a), "site_id", `There is no site "${a.siteId}" on the ${S} sheet.`);
  }

  const assets = new Map<string, (typeof plant.assets)[number]>();
  for (const a of plant.assets) {
    claim(a.assetId, AS, r(a), "asset_id");
    assets.set(a.assetId, a);
  }
  const used = { sites: new Set<string>(), areas: new Set<string>() };
  for (const a of plant.assets) {
    if (!sites.has(a.siteId)) issues.error(AS, r(a), "site_id", `There is no site "${a.siteId}" on the ${S} sheet.`);
    const area = areas.get(a.areaId);
    if (!area) issues.error(AS, r(a), "area_id", `There is no area "${a.areaId}" on the ${A} sheet.`);
    else if (area.siteId !== a.siteId)
      issues.error(AS, r(a), "area_id", `Area "${a.areaId}" is at site ${area.siteId}, but this asset is at ${a.siteId}.`);
    used.sites.add(a.siteId);
    used.areas.add(a.areaId);
    if (a.parentAssetId !== null) {
      const parent = assets.get(a.parentAssetId);
      if (a.parentAssetId === a.assetId) issues.error(AS, r(a), "parent_asset_id", "An asset can't be its own parent.");
      else if (!parent) issues.error(AS, r(a), "parent_asset_id", `There is no asset "${a.parentAssetId}" on the ${AS} sheet.`);
      else if (parent.parentAssetId !== null)
        issues.error(AS, r(a), "parent_asset_id", `"${a.parentAssetId}" is itself part of another asset. PdM supports one level of parts.`);
      else if (parent.siteId !== a.siteId || parent.areaId !== a.areaId)
        issues.error(AS, r(a), "parent_asset_id", `"${a.parentAssetId}" is in a different area; a part must be in its parent's area.`);
    }
  }
  for (const s of plant.sites) if (!used.sites.has(s.siteId)) issues.warn(S, r(s), "site_id", `Site "${s.siteId}" has no assets.`);
  for (const a of plant.areas) if (!used.areas.has(a.areaId)) issues.warn(A, r(a), "area_id", `Area "${a.areaId}" has no assets.`);

  const tags = new Set<string>();
  const sensored = new Set<string>();
  const order = LIMIT_COLUMNS.map(([key, field]) => ({ key, field }));
  for (const s of plant.sensors) {
    if (tags.has(s.tagId.toLowerCase())) issues.error(SE, r(s), "tag_id", `Tag "${s.tagId}" is listed twice.`);
    tags.add(s.tagId.toLowerCase());
    if (!assets.has(s.assetId)) issues.error(SE, r(s), "asset_id", `There is no asset "${s.assetId}" on the ${AS} sheet.`);
    sensored.add(s.assetId);
    const set = order.filter((o) => s.limits[o.field] !== undefined);
    for (let i = 1; i < set.length; i++) {
      const lo = set[i - 1]!,
        hi = set[i]!;
      if (s.limits[hi.field]! <= s.limits[lo.field]!)
        issues.error(SE, r(s), hi.key, `${hi.key} (${s.limits[hi.field]}) must be above ${lo.key} (${s.limits[lo.field]}).`);
    }
  }
  for (const a of plant.assets)
    if (!sensored.has(a.assetId)) issues.warn(AS, r(a), "asset_id", `Asset "${a.assetId}" has no sensors, so it will show no readings.`);

  return { issues: issues.list, errorCount: issues.errorCount };
}

/** Counts for the preview and for "which plant is this". */
export function summarisePlant(plant: Pick<PlantDefinition, "sites" | "areas" | "assets" | "sensors">): PlantSummary {
  const siteCategory = new Map(plant.sites.map((s) => [s.siteId, s.category]));
  return {
    sites: plant.sites.length,
    areas: plant.areas.length,
    assets: plant.assets.length,
    sensors: plant.sensors.length,
    byCategory: BusinessLine.options.map((category) => ({
      category,
      sites: plant.sites.filter((s) => s.category === category).length,
      assets: plant.assets.filter((a) => siteCategory.get(a.siteId) === category).length,
    })),
  };
}
