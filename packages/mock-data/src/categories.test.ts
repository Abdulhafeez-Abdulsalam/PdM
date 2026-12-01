import { BusinessLine } from "@pdm/contracts";
import { describe, expect, it } from "vitest";
import { createMockBackend } from "./backend";
import { assetRegisterCsv } from "./categories";
import { SITES } from "./catalog/sites";
import { ApiFailure } from "./errors";

const START = Date.UTC(2026, 9, 10, 8);

describe("asset categories", () => {
  const b = createMockBackend({ seed: 42, startTime: START, realNow: () => 0 });
  const all = b.request("assets.categories", {});

  it("puts every asset in exactly one of the three categories", () => {
    expect(all.items.map((c) => c.businessLine)).toEqual(BusinessLine.options);
    const total = b.request("assets.list", { limit: 1 }).total;
    expect(all.items.reduce((n, c) => n + c.assetCount, 0)).toBe(total);
    for (const c of all.items) {
      expect(c.assetCount).toBe(b.request("assets.list", { businessLine: c.businessLine, limit: 1 }).total);
      // Every site in a category really is in that business line, and every site is somewhere.
      for (const s of c.sites) expect(SITES.find((d) => d.code === s.siteId)?.businessLine).toBe(c.businessLine);
    }
    expect(all.items.flatMap((c) => c.sites.map((s) => s.siteId)).sort()).toEqual(SITES.map((s) => s.code).sort());
  });

  it("adds up: sites to the category, areas and classes to the site, health counts to the total", () => {
    for (const c of all.items) {
      expect(c.sites.reduce((n, s) => n + s.assetCount, 0)).toBe(c.assetCount);
      expect(c.classes.reduce((n, k) => n + k.count, 0)).toBe(c.assetCount);
      expect(Object.values(c.healthCounts).reduce((n, k) => n + k, 0)).toBe(c.assetCount);
      for (const s of c.sites) {
        expect(s.areas.reduce((n, a) => n + a.assetCount, 0)).toBe(s.assetCount);
        expect(s.classes.reduce((n, k) => n + k.count, 0)).toBe(s.assetCount);
        expect(s.classes.map((k) => k.count)).toEqual([...s.classes.map((k) => k.count)].sort((x, y) => y - x));
      }
    }
  });

  it("matches the hierarchy's roll-up of each site's health", () => {
    for (const s of all.items.flatMap((c) => c.sites)) {
      const node = b.request("hierarchy.node", { nodeId: s.siteId });
      expect(s.healthCounts).toEqual(node.healthCounts);
      expect(s.health).toBe(node.health);
    }
  });

  it("follows the scope: one site leaves the other two categories empty", () => {
    const one = b.request("assets.categories", { scopeId: "CBC" });
    const [oilGas, power, solar] = one.items;
    expect(oilGas!.assetCount).toBe(0);
    expect(oilGas!.sites).toEqual([]);
    expect(solar!.assetCount).toBe(0);
    expect(power!.sites.map((s) => s.siteId)).toEqual(["CBC"]);
    expect(() => b.request("assets.categories", { scopeId: "NOPE" })).toThrowError(ApiFailure);
  });
});

describe("the asset register CSV", () => {
  it("is up to date in docs/05-mock-data (run `npm run export:assets -w @pdm/mock-data` after changing the plant)", async () => {
    // The default seed: the same plant as demo mode and a new server database.
    const { world } = createMockBackend({ startTime: START, realNow: () => 0 });
    const csv = assetRegisterCsv(world);
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe(
      "category,region,business_unit,site_id,site,area,asset_id,asset_name,asset_class,parent_asset_id,manufacturer,model,criticality",
    );
    expect(lines).toHaveLength(1 + world.assets.size);
    await expect(csv).toMatchFileSnapshot("../../../docs/05-mock-data/assets-by-category.csv");
  });
});
