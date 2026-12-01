/**
 * The plant workbook: one definition of the sheets and columns used to move plant data in and
 * out of PdM as Excel.
 *
 * - The **export** (data.export) fills every sheet from the running plant.
 * - The **template** has only the sheets a plant supplies (`supplied: true`), empty, with an
 *   explanation and an example under each header. It is the definition of the data a real
 *   plant must provide; a future import will check uploads against these same columns.
 */
import { z } from "zod";
import { AlarmKind, AlarmPriority, AlarmState } from "./alarms";
import { AssetClass, OperatingStatus } from "./assets";
import { BusinessLine, HealthState, ScopeId, Timestamp } from "./common";
import { CANONICAL_UNIT, Quantity } from "./quantities";

export const WorkbookSheetId = z.enum(["sites", "areas", "assets", "sensors", "condition", "alarms"]);
export type WorkbookSheetId = z.infer<typeof WorkbookSheetId>;

export interface WorkbookColumn {
  /** The header in the sheet; also the key of each exported row. snake_case, never renamed lightly. */
  key: string;
  description: string;
  required: boolean;
  /** When set, the only values allowed (the template offers them as a drop-down). */
  allowed?: readonly string[];
  example: string | number;
}

export interface WorkbookSheet {
  id: WorkbookSheetId;
  /** The tab name (Excel allows at most 31 characters). */
  name: string;
  purpose: string;
  /** true: the plant supplies this sheet, so it is in the template. false: PdM works it out. */
  supplied: boolean;
  columns: readonly WorkbookColumn[];
}

const limit = (key: string, what: string): WorkbookColumn => ({
  key,
  description: `${what}, in the sensor's unit. Leave empty if there is none. Limits must rise from low_trip to high_trip.`,
  required: false,
  example: "",
});

export const PLANT_WORKBOOK: readonly WorkbookSheet[] = [
  {
    id: "sites",
    name: "Sites",
    purpose: "One row per site (a plant, field, farm or terminal).",
    supplied: true,
    columns: [
      {
        key: "site_id",
        description: "Short unique code for the site, e.g. CBC. Used to link areas and assets.",
        required: true,
        example: "CBC",
      },
      { key: "site_name", description: "The site's full name.", required: true, example: "Coastal Bend CCGT" },
      { key: "region", description: "The region the site belongs to.", required: true, example: "North America" },
      { key: "business_unit", description: "The business unit that runs the site.", required: true, example: "Power Generation" },
      {
        key: "category",
        description: "Which of the three categories the site belongs to.",
        required: true,
        allowed: BusinessLine.options,
        example: "gas_to_power",
      },
      {
        key: "timezone",
        description: "IANA time zone, e.g. America/Chicago. Used for local shift times.",
        required: true,
        example: "America/Chicago",
      },
      { key: "latitude", description: "Decimal degrees, −90 to 90.", required: true, example: 27.8 },
      { key: "longitude", description: "Decimal degrees, −180 to 180.", required: true, example: -97.4 },
    ],
  },
  {
    id: "areas",
    name: "Areas",
    purpose: "One row per area or unit within a site (a GT train, a well pad, a solar block).",
    supplied: true,
    columns: [
      { key: "area_id", description: "Unique code for the area, e.g. CBC-GT1.", required: true, example: "CBC-GT1" },
      { key: "site_id", description: "The site it belongs to: a site_id from the Sites sheet.", required: true, example: "CBC" },
      { key: "area_name", description: "The area's name.", required: true, example: "GT Train 1" },
    ],
  },
  {
    id: "assets",
    name: "Assets",
    purpose: "One row per piece of equipment.",
    supplied: true,
    columns: [
      { key: "asset_id", description: "The plant tag, unique across the company, e.g. CBC-GT-101.", required: true, example: "CBC-GT-101" },
      { key: "asset_name", description: "A readable name.", required: true, example: "Gas Turbine CBC-GT-101" },
      { key: "site_id", description: "A site_id from the Sites sheet.", required: true, example: "CBC" },
      { key: "area_id", description: "An area_id from the Areas sheet, in the same site.", required: true, example: "CBC-GT1" },
      { key: "asset_class", description: "The type of equipment.", required: true, allowed: AssetClass.options, example: "gas_turbine" },
      {
        key: "parent_asset_id",
        description: "For parts of a larger asset (e.g. a PV string under its inverter): that asset's asset_id. Otherwise empty.",
        required: false,
        example: "",
      },
      { key: "manufacturer", description: "The maker.", required: false, example: "Meridian Turbines" },
      { key: "model", description: "The maker's model.", required: false, example: "MT-7F" },
      { key: "serial_number", description: "The maker's serial number.", required: false, example: "GT481516" },
      { key: "commissioned", description: "Date it entered service, as YYYY-MM-DD.", required: false, example: "2014-06-01" },
      {
        key: "criticality",
        description: "Consequence if it fails: 1 (low) to 5 (severe).",
        required: true,
        allowed: ["1", "2", "3", "4", "5"],
        example: 5,
      },
    ],
  },
  {
    id: "sensors",
    name: "Sensors",
    purpose: "One row per measured signal (tag) on an asset, with its alarm limits.",
    supplied: true,
    columns: [
      { key: "tag_id", description: "Unique tag, conventionally <asset_id>.<SIGNAL>.", required: true, example: "CBC-GT-101.EXH_TEMP" },
      { key: "asset_id", description: "An asset_id from the Assets sheet.", required: true, example: "CBC-GT-101" },
      { key: "signal", description: "Short signal name, e.g. EXH_TEMP.", required: true, example: "EXH_TEMP" },
      { key: "description", description: "What it measures, in words.", required: false, example: "Exhaust temperature" },
      {
        key: "quantity",
        description: "What kind of measurement it is.",
        required: true,
        allowed: Quantity.options,
        example: "temperature",
      },
      {
        key: "unit",
        description: "The unit of the values and limits. Must be the standard unit for the quantity (see the Instructions sheet).",
        required: true,
        allowed: [...new Set(Object.values(CANONICAL_UNIT))],
        example: "degC",
      },
      limit("low_trip", "Low trip"),
      limit("low_alarm", "Low alarm"),
      limit("low_alert", "Low alert"),
      { ...limit("high_alert", "High alert"), example: 580 },
      { ...limit("high_alarm", "High alarm"), example: 600 },
      { ...limit("high_trip", "High trip"), example: 620 },
    ],
  },
  {
    id: "condition",
    name: "Asset condition",
    purpose: "Each asset's condition at the moment of the export, as PdM works it out.",
    supplied: false,
    columns: [
      { key: "asset_id", description: "The asset.", required: true, example: "CBC-GT-101" },
      { key: "health_state", description: "Health in words.", required: true, allowed: HealthState.options, example: "watch" },
      { key: "health_score", description: "Health from 0 (failed) to 100 (as new).", required: true, example: 78 },
      {
        key: "operating_status",
        description: "Running, stopped, and so on.",
        required: true,
        allowed: OperatingStatus.options,
        example: "running",
      },
      {
        key: "rul_p10_days",
        description: "Remaining useful life, pessimistic estimate (10% chance of failing sooner).",
        required: false,
        example: 40,
      },
      { key: "rul_p50_days", description: "Remaining useful life, middle estimate.", required: false, example: 95 },
      { key: "rul_p90_days", description: "Remaining useful life, optimistic estimate.", required: false, example: 160 },
    ],
  },
  {
    id: "alarms",
    name: "Active alarms",
    purpose: "Every alarm that hasn't cleared, at the moment of the export.",
    supplied: false,
    columns: [
      { key: "alarm_id", description: "The alarm.", required: true, example: "AL-000123" },
      { key: "asset_id", description: "The asset it is on.", required: true, example: "CBC-GT-101" },
      { key: "tag_id", description: "The sensor that triggered it, if any.", required: false, example: "CBC-GT-101.EXH_TEMP" },
      { key: "priority", description: "P1 (most urgent) to P4.", required: true, allowed: AlarmPriority.options, example: "p2" },
      { key: "state", description: "Where it is in its life.", required: true, allowed: AlarmState.options, example: "active_unacked" },
      { key: "kind", description: "What raised it.", required: true, allowed: AlarmKind.options, example: "high" },
      { key: "message", description: "What the alarm says.", required: true, example: "Exhaust temperature high" },
      { key: "value", description: "The value that triggered it, in the unit column's unit.", required: false, example: 604 },
      { key: "limit", description: "The limit it crossed.", required: false, example: 600 },
      { key: "unit", description: "Unit of value and limit.", required: false, example: "degC" },
      { key: "raised_at", description: "When it was raised (UTC).", required: true, example: "2026-11-26T08:15:00Z" },
      { key: "acknowledged_at", description: "When someone acknowledged it (UTC), if they have.", required: false, example: "" },
      { key: "acknowledged_by", description: "Who acknowledged it.", required: false, example: "" },
    ],
  },
];

export const workbookSheet = (id: WorkbookSheetId): WorkbookSheet => PLANT_WORKBOOK.find((s) => s.id === id)!;

export const WorkbookCell = z.union([z.string(), z.number(), z.null()]);
export type WorkbookCell = z.infer<typeof WorkbookCell>;
export const WorkbookRow = z.record(z.string(), WorkbookCell);
export type WorkbookRow = z.infer<typeof WorkbookRow>;

export const PlantExportParams = z.object({ scopeId: ScopeId.optional() });
export type PlantExportParams = z.infer<typeof PlantExportParams>;

export const PlantExport = z.object({
  /** Simulated time the data describes. */
  asOf: Timestamp,
  /** The scope exported (a hierarchy node id). */
  scopeId: ScopeId,
  sheets: z.object(
    Object.fromEntries(WorkbookSheetId.options.map((id) => [id, z.array(WorkbookRow)])) as Record<
      WorkbookSheetId,
      z.ZodArray<typeof WorkbookRow>
    >,
  ),
});
export type PlantExport = z.infer<typeof PlantExport>;
