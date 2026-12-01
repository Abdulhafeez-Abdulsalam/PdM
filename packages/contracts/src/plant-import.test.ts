import { describe, expect, it } from "vitest";
import {
  checkPlantDefinition,
  checkPlantWorkbook,
  excelSerialToDate,
  summarisePlant,
  type RawCell,
  type RawWorkbook,
} from "./plant-import";
import { PLANT_WORKBOOK, type WorkbookSheetId } from "./plant-workbook";

type Rows = Record<string, RawCell>[];

/** A small, valid plant laid out as the template: headers, the explanation row, then data from row 3. */
function workbook(edit: Partial<Record<WorkbookSheetId, (rows: Rows) => Rows>> = {}): RawWorkbook {
  const data: Record<"sites" | "areas" | "assets" | "sensors", Rows> = {
    sites: [
      {
        site_id: "S1",
        site_name: "North Field",
        region: "Europe",
        business_unit: "Upstream",
        category: "oil_gas",
        timezone: "Europe/London",
        latitude: 57.1,
        longitude: 1.5,
      },
    ],
    areas: [{ area_id: "S1-PAD", site_id: "S1", area_name: "Pad A" }],
    assets: [
      {
        asset_id: "S1-P-1",
        asset_name: "Pump 1",
        site_id: "S1",
        area_id: "S1-PAD",
        asset_class: "pump",
        criticality: 3,
        commissioned: "2015-04-01",
      },
      { asset_id: "S1-C-1", asset_name: "Compressor 1", site_id: "S1", area_id: "S1-PAD", asset_class: "compressor", criticality: "4" },
    ],
    sensors: [
      {
        tag_id: "S1-P-1.BRG1_VIB",
        asset_id: "S1-P-1",
        signal: "BRG1_VIB",
        quantity: "vibration_velocity",
        unit: "mm/s",
        high_alert: 4.5,
        high_alarm: 7.1,
      },
      { tag_id: "S1-C-1.DISCH_P", asset_id: "S1-C-1", signal: "DISCH_P", quantity: "pressure", unit: "bar", low_alarm: 20, high_alarm: 80 },
    ],
  };
  const sheets: RawWorkbook["sheets"] = {};
  for (const spec of PLANT_WORKBOOK.filter((s) => s.supplied)) {
    const rows = (edit[spec.id] ?? ((r) => r))(data[spec.id as keyof typeof data]);
    const explain = Object.fromEntries(spec.columns.map((c) => [c.key, `${c.required ? "Required." : "Optional."} ${c.description}`]));
    sheets[spec.name] = {
      headers: spec.columns.map((c) => c.key),
      rows: [{ row: 2, cells: explain }, ...rows.map((cells, i) => ({ row: i + 3, cells }))],
    };
  }
  return { sheets };
}

const messages = (wb: RawWorkbook) =>
  checkPlantWorkbook(wb, "test.xlsx").issues.map((i) => `${i.severity} ${i.sheet} ${i.row ?? "-"} ${i.column ?? "-"}: ${i.message}`);

describe("checking a plant workbook", () => {
  it("accepts a valid workbook, skipping the explanation row, and reads numbers given as text", () => {
    const result = checkPlantWorkbook(workbook(), "test.xlsx");
    expect(result.issues).toEqual([]);
    expect(result.plant).toMatchObject({ name: "test.xlsx", sites: [{ siteId: "S1", row: 3 }] });
    expect(result.plant!.assets[1]!.criticality).toBe(4);
    expect(result.plant!.sensors[0]!.limits).toEqual({ highAlert: 4.5, highAlarm: 7.1 });
    expect(summarisePlant(result.plant!)).toMatchObject({
      sites: 1,
      assets: 2,
      sensors: 2,
      byCategory: [{ category: "oil_gas", sites: 1, assets: 2 }, {}, {}],
    });
  });

  it("reports missing sheets and columns", () => {
    const wb = workbook();
    delete wb.sheets["Areas"];
    wb.sheets["Sites"]!.headers = wb.sheets["Sites"]!.headers.filter((h) => h !== "timezone");
    const m = messages(wb);
    expect(m).toContain('error Areas - -: The workbook has no "Areas" sheet. Start from the PdM template, which has one.');
    expect(m).toContainEqual(expect.stringMatching(/^error Sites 1 timezone: Column "timezone" is missing/));
  });

  it("reports cell problems by sheet, row and column", () => {
    const m = messages(
      workbook({
        assets: (rows) => [
          { ...rows[0], asset_class: "boiler", criticality: 7.5, commissioned: "31/02/2020" },
          { ...rows[1], asset_id: "bad id!", asset_name: "" },
        ],
        sites: (rows) => [{ ...rows[0], latitude: "57,1" }],
      }),
    );
    expect(m).toContainEqual(expect.stringMatching(/^error Assets 3 asset_class: "boiler" isn't allowed/));
    expect(m).toContain("error Assets 3 criticality: criticality must be a whole number, not 7.5.");
    expect(m).toContainEqual(expect.stringMatching(/^error Assets 3 commissioned: "31\/02\/2020" isn't a date/));
    expect(m).toContainEqual(expect.stringMatching(/^error Assets 4 asset_id: "bad id!" can't be used as an ID/));
    expect(m).toContain("error Assets 4 asset_name: asset_name is required.");
    expect(m).toContainEqual(expect.stringMatching(/^error Sites 3 latitude: "57,1" isn't a number/));
    // Deeper checks wait until these are fixed, and say so.
    expect(m.at(-1)).toMatch(/^warning Workbook - -: Checks between sheets/);
  });

  it("flags the template's example row left in place", () => {
    const example = Object.fromEntries(PLANT_WORKBOOK[0]!.columns.map((c) => [c.key, c.example]));
    expect(messages(workbook({ sites: (rows) => [example, ...rows] }))).toContain(
      "error Sites 3 -: This is still the template's example row. Replace it with real data or delete it.",
    );
  });

  it("checks units, rising limits, duplicates and references between sheets", () => {
    const m = messages(
      workbook({
        sensors: (rows) => [
          { ...rows[0], unit: "bar" },
          { ...rows[1], low_alarm: 90 },
          { ...rows[1], asset_id: "NOPE" },
        ],
        assets: (rows) => [rows[0]!, { ...rows[1], area_id: "MISSING" }, { ...rows[1], asset_id: "S1-PAD" }],
      }),
    );
    expect(m).toContain("error Sensors 3 unit: A vibration_velocity sensor's values must be in mm/s, not bar.");
    // The unit error stops the deeper checks; fix it and look again.
    const m2 = messages(
      workbook({
        sensors: (rows) => [rows[0]!, { ...rows[1], low_alarm: 90 }, { ...rows[1], tag_id: "S1-C-1.DISCH_P", asset_id: "NOPE" }],
        assets: (rows) => [rows[0]!, { ...rows[1], area_id: "MISSING" }, { ...rows[1], asset_id: "S1-PAD" }],
      }),
    );
    expect(m2).toContain("error Sensors 4 high_alarm: high_alarm (80) must be above low_alarm (90).");
    expect(m2).toContain('error Sensors 5 tag_id: Tag "S1-C-1.DISCH_P" is listed twice.');
    expect(m2).toContain('error Sensors 5 asset_id: There is no asset "NOPE" on the Assets sheet.');
    expect(m2).toContain('error Assets 4 area_id: There is no area "MISSING" on the Areas sheet.');
    expect(m2).toContain('error Assets 5 asset_id: "S1-PAD" is already used (Areas row 3). Every site, area and asset needs its own ID.');
  });

  it("checks parts, time zones, and IDs that clash with the ones PdM makes", () => {
    const m = messages(
      workbook({
        sites: (rows) => [{ ...rows[0], timezone: "Mars/Olympus", site_id: "R-1" }],
        areas: (rows) => [{ ...rows[0], site_id: "R-1" }],
        assets: (rows) => [
          { ...rows[0], site_id: "R-1", parent_asset_id: "S1-C-1" },
          { ...rows[1], site_id: "R-1", parent_asset_id: "S1-P-1" },
        ],
      }),
    );
    expect(m).toContain(
      'error Sites 3 site_id: "R-1" is already used (the ID PdM gives region "Europe"). Every site, area and asset needs its own ID.',
    );
    expect(m).toContain('error Sites 3 timezone: "Mars/Olympus" isn\'t a time zone. Use an IANA name such as Europe/London.');
    expect(m).toContainEqual(expect.stringMatching(/^error Assets 3 parent_asset_id: "S1-C-1" is itself part of another asset/));
  });

  it("warns about sites, areas and assets with nothing under them", () => {
    const m = messages(
      workbook({ sensors: (rows) => [rows[0]!], areas: (rows) => [...rows, { area_id: "S1-EMPTY", site_id: "S1", area_name: "Empty" }] }),
    );
    expect(m).toEqual([
      'warning Areas 4 area_id: Area "S1-EMPTY" has no assets.',
      'warning Assets 4 asset_id: Asset "S1-C-1" has no sensors, so it will show no readings.',
    ]);
  });

  it("checks a definition sent without a workbook (as the server does)", () => {
    const plant = checkPlantWorkbook(workbook(), "x").plant!;
    const { row: _row, ...noRow } = plant.areas[0]!;
    const bad = { ...plant, areas: [noRow, { ...noRow }] };
    expect(checkPlantDefinition(bad).issues).toContainEqual(
      expect.objectContaining({
        severity: "error",
        sheet: "Areas",
        row: null,
        column: "area_id",
        message: '"S1-PAD" is already used (Areas). Every site, area and asset needs its own ID.',
      }),
    );
  });

  it("turns Excel date numbers into dates", () => {
    expect(excelSerialToDate(42095)).toBe("2015-04-01");
    expect(excelSerialToDate(40633, true)).toBe("2015-04-01");
  });
});
