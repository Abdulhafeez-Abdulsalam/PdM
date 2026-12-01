import { PLANT_WORKBOOK } from "@pdm/contracts";
import { describe, expect, it } from "vitest";
import { createMockBackend } from "./backend";

describe("plant export (data.export)", () => {
  const b = createMockBackend({ seed: 42, startTime: Date.UTC(2026, 9, 10, 8), realNow: () => 0 });
  const all = b.request("data.export", {});

  it("fills every sheet with exactly the workbook's columns", () => {
    for (const sheet of PLANT_WORKBOOK) {
      const rows = all.sheets[sheet.id];
      expect(rows.length, sheet.id).toBeGreaterThan(0);
      for (const row of rows) expect(Object.keys(row)).toEqual(sheet.columns.map((c) => c.key));
      for (const c of sheet.columns) {
        for (const row of rows) {
          const v = row[c.key];
          if (c.required) expect(v, `${sheet.id}.${c.key}`).not.toBeNull();
          if (c.allowed && v !== null) expect(c.allowed, `${sheet.id}.${c.key}`).toContain(String(v));
        }
      }
    }
  });

  it("covers the whole plant, and every reference between sheets resolves", () => {
    const { sites, areas, assets, sensors, condition, alarms } = all.sheets;
    expect(sites).toHaveLength(12);
    expect(assets).toHaveLength(b.request("assets.list", { limit: 1 }).total);
    expect(sensors).toHaveLength(b.world.tags.size);
    expect(condition).toHaveLength(assets.length);
    const ids = (rows: typeof sites, key: string) => new Set(rows.map((r) => r[key]));
    const siteIds = ids(sites, "site_id");
    const areaIds = ids(areas, "area_id");
    const assetIds = ids(assets, "asset_id");
    for (const a of areas) expect(siteIds).toContain(a.site_id);
    for (const a of assets) {
      expect(siteIds).toContain(a.site_id);
      expect(areaIds).toContain(a.area_id);
      if (a.parent_asset_id !== null) expect(assetIds).toContain(a.parent_asset_id);
    }
    for (const s of sensors) expect(assetIds).toContain(s.asset_id);
    for (const a of alarms) {
      expect(assetIds).toContain(a.asset_id);
      expect(a.state).not.toBe("cleared");
    }
  });

  it("shows edited limits, and follows the scope", () => {
    const tag = [...b.world.tags.values()].find((t) => t.tag.limits.highAlarm !== undefined)!.tag;
    b.request("admin.setLimits", { tagId: tag.id, limits: { ...tag.limits, highAlarm: tag.limits.highAlarm! + 1 } });
    const row = b.request("data.export", {}).sheets.sensors.find((s) => s.tag_id === tag.id)!;
    expect(row.high_alarm).toBe(tag.limits.highAlarm);

    const one = b.request("data.export", { scopeId: "CBC" });
    expect(one.scopeId).toBe("CBC");
    expect(one.sheets.sites.map((s) => s.site_id)).toEqual(["CBC"]);
    expect(new Set(one.sheets.assets.map((a) => a.site_id))).toEqual(new Set(["CBC"]));
  });
});
