import { describe, expect, it } from "vitest";
import { PLANT_WORKBOOK, WorkbookSheetId } from "./plant-workbook";

describe("the plant workbook definition", () => {
  it("has one sheet per id, with names Excel accepts", () => {
    expect(PLANT_WORKBOOK.map((s) => s.id)).toEqual(WorkbookSheetId.options);
    for (const s of PLANT_WORKBOOK) {
      expect(s.name.length).toBeLessThanOrEqual(31);
      for (const bad of ["[", "]", ":", "*", "?", "/", "\\"]) expect(s.name).not.toContain(bad);
    }
  });

  it("has unique snake_case column keys, and examples that obey their own allowed values", () => {
    for (const s of PLANT_WORKBOOK) {
      const keys = s.columns.map((c) => c.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const c of s.columns) {
        expect(c.key).toMatch(/^[a-z][a-z0-9_]*$/);
        if (c.allowed && c.example !== "") expect(c.allowed).toContain(String(c.example));
        if (c.required) expect(c.example).not.toBe("");
      }
    }
  });
});
