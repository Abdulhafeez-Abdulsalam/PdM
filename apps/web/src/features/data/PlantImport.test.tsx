import { checkPlantWorkbook } from "@pdm/contracts";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18next from "i18next";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { usePreferences } from "../../shared/preferences";
import { buildXlsx } from "../../shared/xlsx";
import { XlsxReadError, columnIndex, readXlsx } from "../../shared/xlsx-read";
import { renderApp } from "../../test/render-app";
import { templateWorkbook } from "./plant-workbook-file";

/** The template filled in and saved by Excel itself: shared strings, a date typed as a date. */
// Tests run from the web app's folder (its npm scripts, and turbo, start them there).
const filled = () => new Uint8Array(readFileSync(join(process.cwd(), "src/test/fixtures/filled-template.xlsx")));
const t = i18next.t.bind(i18next);
const asFile = (bytes: Uint8Array, name: string) =>
  new File([bytes as BlobPart], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

describe("reading a workbook", () => {
  it("reads a file Excel saved, dates included, into a plant that passes every check", () => {
    const raw = readXlsx(filled());
    expect(Object.keys(raw.sheets)).toEqual(expect.arrayContaining(["Instructions", "Sites", "Areas", "Assets", "Sensors"]));
    const { plant, issues } = checkPlantWorkbook(raw, "filled-template.xlsx");
    // The one thing worth a look: the PV string has no sensors of its own.
    expect(issues).toEqual([
      {
        severity: "warning",
        sheet: "Assets",
        row: 6,
        column: "asset_id",
        message: 'Asset "SR-STR-1" has no sensors, so it will show no readings.',
      },
    ]);
    expect(plant!.sites.map((s) => s.siteId)).toEqual(["NF", "KP", "SR"]);
    expect(plant!.assets[0]).toMatchObject({ assetId: "NF-P-1", commissioned: "2014-06-01", criticality: 4, row: 3 });
    expect(plant!.assets[3]).toMatchObject({ assetId: "SR-STR-1", parentAssetId: "SR-INV-1" });
    expect(plant!.sensors[0]!.limits).toEqual({ highAlert: 4.5, highAlarm: 7.1, highTrip: 11.2 });
  });

  it("reads PdM's own files, and an untouched template fails on its example rows", () => {
    const { plant, issues } = checkPlantWorkbook(readXlsx(buildXlsx(templateWorkbook(t))), "blank.xlsx");
    expect(plant).toBeNull();
    expect(issues.filter((i) => /example row/.test(i.message)).map((i) => `${i.sheet} ${i.row}`)).toEqual([
      "Sites 3",
      "Areas 3",
      "Assets 3",
      "Sensors 3",
    ]);
  });

  it("refuses files that aren't Excel workbooks, and names columns like Excel", () => {
    expect(() => readXlsx(new TextEncoder().encode("site_id,site_name\nNF,North"))).toThrow(XlsxReadError);
    expect(() => readXlsx(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow(XlsxReadError);
    expect(["A1", "Z9", "AA10", "AB2"].map(columnIndex)).toEqual([0, 25, 26, 27]);
    // No warnings reads as a plain "ready", not "(0 warnings to look at)".
    expect(t("data.import.ready", { file: "a.xlsx", count: 0 })).toBe("a.xlsx is ready to import.");
  });
});

describe("importing on the Data page", () => {
  beforeEach(() => usePreferences.setState({ role: "system_admin", theme: "light", units: "si" }));

  it("checks the file, switches PdM to it after confirming, and goes back to the demo plant", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp("/data");
    expect(await screen.findByText("Demo plant (simulated)")).toBeInTheDocument();

    await user.upload(screen.getByLabelText("Choose a filled-in template (.xlsx)"), asFile(filled(), "acme.xlsx"));
    expect(await screen.findByText("acme.xlsx is ready to import (1 warning to look at).")).toBeInTheDocument();
    expect(screen.getByText("3 sites, 3 areas, 4 assets, 4 sensors")).toBeInTheDocument();
    expect(screen.getByText(/3 sensors have a simulation model.*1 will read a steady value/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use this plant" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch PdM to acme.xlsx?" });
    await user.click(within(dialog).getByRole("button", { name: "Use this plant" }));
    expect(await screen.findByText("PdM now runs on acme.xlsx: 3 sites, 3 areas, 4 assets, 4 sensors.")).toBeInTheDocument();
    expect(backend.request("data.plant", {})).toMatchObject({ source: "imported", name: "acme.xlsx" });
    expect(await screen.findByText(/imported .* by /)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to the demo plant" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Go back to the demo plant?" })).getByRole("button", {
        name: "Back to the demo plant",
      }),
    );
    expect(await screen.findByText("Demo plant (simulated)")).toBeInTheDocument();
    expect(backend.request("data.plant", {}).source).toBe("demo");
  });

  it("lists every problem by sheet, row and column, and only a System Admin may switch", async () => {
    usePreferences.setState({ role: "reliability_engineer" });
    const user = userEvent.setup();
    renderApp("/data");
    await user.upload(
      await screen.findByLabelText("Choose a filled-in template (.xlsx)"),
      asFile(buildXlsx(templateWorkbook(t)), "blank.xlsx"),
    );
    expect(await screen.findByText("blank.xlsx has 4 problems to fix before it can be imported.")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Problems found in blank.xlsx" });
    const first = within(table).getAllByRole("row")[1]!;
    expect(
      within(first)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["Error", "Sites", "3", "—", "This is still the template's example row. Replace it with real data or delete it."]);
    expect(screen.queryByRole("button", { name: "Use this plant" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download the list (Excel)" })).toBeInTheDocument();

    await user.upload(screen.getByLabelText("Choose a filled-in template (.xlsx)"), asFile(filled(), "acme.xlsx"));
    expect(await screen.findByText("Only a System Admin can switch PdM to this plant.")).toBeInTheDocument();
  });

  it("says plainly when the file isn't an Excel workbook", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderApp("/data");
    await user.upload(
      await screen.findByLabelText("Choose a filled-in template (.xlsx)"),
      new File(["a,b\n1,2"], "plant.csv", { type: "text/csv" }),
    );
    expect(await screen.findByText(/That isn’t an Excel workbook \(\.xlsx\)/)).toBeInTheDocument();
  });
});
