import { PLANT_WORKBOOK } from "@pdm/contracts";
import { createMockBackend } from "@pdm/mock-data";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { strFromU8, unzipSync } from "fflate";
import i18next from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePreferences } from "../../shared/preferences";
import { buildXlsx, columnName } from "../../shared/xlsx";
import { TEST_SEED, TEST_START, renderApp } from "../../test/render-app";
import { TEMPLATE_ROWS, exportFileName, exportWorkbook, templateWorkbook } from "./plant-workbook-file";

const probe = () => createMockBackend({ seed: TEST_SEED, startTime: TEST_START, realNow: () => TEST_START });
const t = i18next.t.bind(i18next);
const unzip = (bytes: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(bytes)).map(([k, v]) => [k, strFromU8(v)]));

describe("the xlsx writer", () => {
  it("names columns like Excel", () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
  });

  it("writes a valid package: text escaped, numbers as numbers, empty cells left out", () => {
    const files = unzip(buildXlsx([{ name: "One", rows: [["a & <b>", 1.5, null, "x\u0001y"]], headerRows: [0], freezeRows: 1 }]));
    expect(Object.keys(files).sort()).toEqual(
      [
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/_rels/workbook.xml.rels",
        "xl/styles.xml",
        "xl/workbook.xml",
        "xl/worksheets/sheet1.xml",
      ].sort(),
    );
    const sheet = files["xl/worksheets/sheet1.xml"]!;
    expect(sheet).toContain("a &amp; &lt;b&gt;");
    expect(sheet).toContain('<c r="B1" s="1"><v>1.5</v></c>');
    expect(sheet).toContain(">xy<"); // control character dropped
    expect(sheet).toContain('state="frozen"');
  });

  it("refuses sheet names Excel would reject", () => {
    expect(() => buildXlsx([{ name: "a/b", rows: [] }])).toThrow(/Bad sheet name/);
    expect(() => buildXlsx([{ name: "x".repeat(32), rows: [] }])).toThrow(/Bad sheet name/);
    expect(() =>
      buildXlsx([
        { name: "A", rows: [] },
        { name: "a", rows: [] },
      ]),
    ).toThrow(/Duplicate/);
    expect(() => buildXlsx([{ name: "A", rows: [], hidden: true }])).toThrow(/visible/);
  });
});

describe("the plant workbooks", () => {
  it("exports every sheet with one row per record, after an About sheet", () => {
    const data = probe().request("data.export", {});
    const sheets = exportWorkbook(data, { scopeName: "Enterprise", exportedAt: "2026-12-01T10:00:00Z" }, t);
    expect(sheets.map((s) => s.name)).toEqual(["About", ...PLANT_WORKBOOK.map((s) => s.name)]);
    for (const s of PLANT_WORKBOOK) {
      const sheet = sheets.find((x) => x.name === s.name)!;
      expect(sheet.rows[0]).toEqual(s.columns.map((c) => c.key));
      expect(sheet.rows).toHaveLength(1 + data.sheets[s.id].length);
    }
    expect(exportFileName("CBC", "2026-11-26T08:15:30.000Z")).toBe("pdm-plant-data-cbc-2026-11-26-0815.xlsx");
  });

  it("makes a template of only the supplied sheets, with explanations, an example and drop-downs", () => {
    const sheets = templateWorkbook(t);
    const supplied = PLANT_WORKBOOK.filter((s) => s.supplied);
    expect(sheets.map((s) => s.name)).toEqual(["Instructions", ...supplied.map((s) => s.name), "Lists"]);
    expect(sheets.at(-1)!.hidden).toBe(true);
    const assets = sheets.find((s) => s.name === "Assets")!;
    expect(assets.rows).toHaveLength(3);
    expect(String(assets.rows[1]![0])).toMatch(/^Required\./);
    const classCol = supplied.find((s) => s.id === "assets")!.columns.findIndex((c) => c.key === "asset_class");
    const v = assets.validations!.find((x) => x.column === classCol)!;
    expect(v).toMatchObject({ fromRow: 3, toRow: TEMPLATE_ROWS });
    expect(v.source).toMatch(/^'Lists'!\$[A-Z]+\$1:\$[A-Z]+\$\d+$/);

    const files = unzip(buildXlsx(sheets));
    expect(files["xl/workbook.xml"]).toContain('name="Lists" sheetId="6" state="hidden"');
    expect(files["xl/worksheets/sheet4.xml"]).toContain('<dataValidation type="list"');
  });
});

describe("downloading from the Data page", () => {
  const clicked: string[] = [];
  beforeEach(() => {
    usePreferences.setState({ role: "system_admin", theme: "light", units: "si" });
    clicked.length = 0;
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("downloads the data for the current scope, and the blank template", async () => {
    const user = userEvent.setup();
    renderApp("/data?scope=CBC");
    await user.click(await screen.findByRole("button", { name: "Download data: Coastal Bend CCGT" }));
    expect(await screen.findByText(/^Downloaded pdm-plant-data-cbc-.*\.xlsx \(70 assets\)\.$/)).toHaveAttribute("role", "status");
    await user.click(screen.getByRole("button", { name: "Download blank template" }));
    expect(await screen.findByText("Downloaded pdm-plant-data-template.xlsx.")).toHaveAttribute("role", "status");
    expect(clicked).toEqual([expect.stringMatching(/^pdm-plant-data-cbc-/), "pdm-plant-data-template.xlsx"]);
  });
});
