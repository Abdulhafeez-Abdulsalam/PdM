import {
  PLANT_WORKBOOK,
  checkPlantWorkbook,
  endpoints,
  mayRequest,
  type EndpointName,
  type PlantDefinition,
  type RawWorkbook,
} from "@pdm/contracts";
import { describe, expect, it } from "vitest";
import { createMockBackend, type LoggedCommand } from "./backend";
import { HOUR } from "./clock";
import { ApiFailure } from "./errors";

const START = Date.UTC(2026, 10, 26, 8);
const backend = () => createMockBackend({ seed: 42, startTime: START, realNow: () => START, role: "system_admin" });

/** The demo plant's own export, read back as if from the workbook. */
function exportedWorkbook(b = backend()): RawWorkbook {
  const data = b.request("data.export", {});
  const sheets: RawWorkbook["sheets"] = {};
  for (const spec of PLANT_WORKBOOK.filter((s) => s.supplied)) {
    sheets[spec.name] = { headers: spec.columns.map((c) => c.key), rows: data.sheets[spec.id].map((cells, i) => ({ row: i + 2, cells })) };
  }
  return { sheets };
}

/** A small plant with things the simulation has no model for. */
const SMALL: PlantDefinition = {
  name: "small.xlsx",
  sites: [
    {
      siteId: "NF",
      name: "North Field",
      region: "Europe",
      businessUnit: "Upstream",
      category: "oil_gas",
      timezone: "Europe/London",
      latitude: 57.1,
      longitude: 1.5,
    },
    {
      siteId: "SOL",
      name: "Sunny Ridge",
      region: "Africa",
      businessUnit: "Renewables",
      category: "solar",
      timezone: "Africa/Lagos",
      latitude: 9.1,
      longitude: 7.4,
    },
  ],
  areas: [
    { areaId: "NF-PAD", siteId: "NF", name: "Pad A" },
    { areaId: "SOL-B1", siteId: "SOL", name: "Block 1" },
  ],
  assets: [
    {
      assetId: "NF-P1",
      name: "Export pump",
      siteId: "NF",
      areaId: "NF-PAD",
      assetClass: "pump",
      parentAssetId: null,
      manufacturer: "Acme",
      model: "X1",
      serialNumber: "S1",
      commissioned: "2012-05-01",
      criticality: 4,
    },
    {
      assetId: "SOL-INV1",
      name: "Inverter 1",
      siteId: "SOL",
      areaId: "SOL-B1",
      assetClass: "inverter",
      parentAssetId: null,
      manufacturer: null,
      model: null,
      serialNumber: null,
      commissioned: null,
      criticality: 3,
    },
    {
      assetId: "SOL-STR1",
      name: "String 1",
      siteId: "SOL",
      areaId: "SOL-B1",
      assetClass: "pv_string",
      parentAssetId: "SOL-INV1",
      manufacturer: null,
      model: null,
      serialNumber: null,
      commissioned: null,
      criticality: 1,
    },
  ],
  sensors: [
    {
      tagId: "NF-P1.BRG1_VIB",
      assetId: "NF-P1",
      signal: "BRG1_VIB",
      description: null,
      quantity: "vibration_velocity",
      limits: { highAlert: 4.5, highAlarm: 7.1 },
    },
    {
      tagId: "NF-P1.SEAL_LEAK",
      assetId: "NF-P1",
      signal: "SEAL_LEAK",
      description: "Seal leak rate",
      quantity: "liquid_flow",
      limits: { highAlert: 2, highAlarm: 3 },
    },
    { tagId: "SOL-INV1.AC_POWER", assetId: "SOL-INV1", signal: "AC_POWER", description: null, quantity: "power", limits: {} },
  ],
};

describe("importing a plant", () => {
  it("round-trips the demo plant through the workbook: same sites, assets and sensors", () => {
    const b = backend();
    const { plant, issues } = checkPlantWorkbook(exportedWorkbook(b), "demo-copy.xlsx");
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
    const before = b.request("data.plant", {});
    expect(before).toMatchObject({ source: "demo", loadedAt: null });

    const preview = b.request("data.previewPlant", { plant: plant! });
    expect(preview.ok).toBe(true);
    expect(preview.steadySensors).toBe(0); // every demo signal has a model
    const after = b.request("data.importPlant", { plant: plant! });
    expect(after).toMatchObject({ source: "imported", name: "demo-copy.xlsx", summary: before.summary });
    expect(after.loadedBy).toBeTruthy();

    const exported = b.request("data.export", {}).sheets;
    // Region names come from the imported plant, not the built-in catalog.
    expect(exported.sites.map((r) => r.region)).toEqual(plant!.sites.map((r) => r.region));
    expect(b.request("assets.categories", {}).items[0]!.sites[0]!.regionName).toBe(plant!.sites[0]!.region);
    // Same assets (an imported site lists whole equipment before its parts, so the order differs).
    expect(exported.assets.map((a) => a.asset_id).sort()).toEqual(plant!.assets.map((a) => a.assetId).sort());
    expect(exported.sensors.find((s) => s.tag_id === plant!.sensors[0]!.tagId)).toMatchObject({
      high_alarm: plant!.sensors[0]!.limits.highAlarm ?? null,
    });
  });

  it("runs a small plant with unmodelled signals: every read works, readings flow, alarms can sound", () => {
    const b = backend();
    b.request("data.importPlant", { plant: SMALL });
    expect(b.request("data.previewPlant", { plant: SMALL })).toMatchObject({ modelledSensors: 2, steadySensors: 1 });
    expect(b.request("hierarchy.children", { nodeId: "enterprise" }).items.map((n) => n.name)).toEqual(["Europe", "Africa"]);
    expect(b.request("assets.get", { assetId: "SOL-STR1" })).toMatchObject({ parentAssetId: "SOL-INV1", businessLine: "solar" });
    expect(b.request("assets.get", { assetId: "NF-P1" })).toMatchObject({ manufacturer: "Acme", criticality: 4 });

    for (let h = 0; h < 6; h++) {
      b.clock.jumpTo(START + (h + 1) * HOUR);
      b.tick();
    }
    const leak = b.request("timeseries.latest", { tagIds: ["NF-P1.SEAL_LEAK"] }).values[0]!;
    expect(leak.value).toBeGreaterThan(0);
    expect(leak.value).toBeLessThan(2); // steady, inside its limits

    // Every read endpoint either answers or refuses its input; none may break. Tried bare, and
    // with real IDs from this plant (unknown keys are ignored by each endpoint's input schema).
    const filled = (assetId: string, siteId: string, areaId: string, tagId: string, assetClass: string) => ({
      assetId,
      siteId,
      scopeId: siteId,
      nodeId: siteId,
      areaId,
      tagId,
      tagIds: [tagId],
      assetClass,
      class: assetClass,
      hoursAgo: 0,
    });
    const inputs = [
      {},
      filled("NF-P1", "NF", "NF-PAD", "NF-P1.SEAL_LEAK", "pump"),
      filled("SOL-INV1", "SOL", "SOL-B1", "SOL-INV1.AC_POWER", "inverter"),
      filled("SOL-STR1", "SOL", "SOL-B1", "SOL-INV1.AC_POWER", "pv_string"),
    ];
    const answered = new Set<string>();
    for (const name of Object.keys(endpoints) as EndpointName[]) {
      if (endpoints[name].method !== "GET" || name === "copilot.ask" || name === "briefing.daily") continue;
      for (const input of inputs) {
        try {
          b.request(name, input as never);
          answered.add(name);
        } catch (error) {
          if (!(error instanceof ApiFailure) || error.code === "internal")
            throw new Error(`${name} ${JSON.stringify(input)}: ${(error as Error).message}`);
        }
      }
    }
    expect([...answered]).toEqual(
      expect.arrayContaining(["assets.get", "assets.performance", "assets.failures", "twin.area", "operations.solar", "data.export"]),
    );
    expect(() => b.control({ type: "start_storyline" })).toThrowError(/needs gas turbine CBC-GT-101/);
  });

  it("refuses a plant with problems, and only a System Admin may import", () => {
    const b = backend();
    const broken = { ...SMALL, assets: SMALL.assets.map((a) => (a.assetId === "SOL-STR1" ? { ...a, parentAssetId: "NOPE" } : a)) };
    expect(b.request("data.previewPlant", { plant: broken }).ok).toBe(false);
    expect(() => b.request("data.importPlant", { plant: broken })).toThrowError(/1 problem/);
    expect(b.request("data.plant", {}).source).toBe("demo");
    const ask = { workOrderStatus: () => null };
    expect(mayRequest("system_admin", "data.importPlant", { plant: SMALL }, ask)).toBe(true);
    expect(mayRequest("plant_manager", "data.importPlant", { plant: SMALL }, ask)).toBe(false);
    expect(mayRequest("plant_manager", "data.previewPlant", { plant: SMALL }, ask)).toBe(true);
    expect(mayRequest("reliability_engineer", "data.resetPlant", {}, ask)).toBe(false);
  });

  it("keeps people's roles and the audit log, and can go back to the demo plant", () => {
    const b = backend();
    const someone = b.request("users.list", { role: "field_technician", limit: 1 }).items[0]!;
    b.request("admin.setUserRole", { userId: someone.id, role: "maintenance_planner" });
    b.request("data.importPlant", { plant: SMALL });
    expect(b.request("users.list", { role: "maintenance_planner", limit: 50 }).items.map((u) => u.id)).toContain(someone.id);
    const back = b.request("data.resetPlant", {});
    expect(back).toMatchObject({ source: "demo", summary: { sites: 12 } });
    const actions = b.request("admin.audit", { limit: 10 }).items.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["admin.setUserRole", "data.importPlant", "data.resetPlant"]));
  });

  it("is rebuilt exactly by replaying the change log (what the server does on restart)", () => {
    const log: LoggedCommand[] = [];
    const a = backend();
    a.onCommand = (entry) => log.push(entry);
    a.clock.jumpTo(START + HOUR);
    a.tick();
    a.request("data.importPlant", { plant: SMALL });
    a.clock.jumpTo(START + 3 * HOUR);
    a.tick();
    const alarm = a.request("alarms.list", { limit: 1 }).items[0];
    if (alarm) a.request("alarms.acknowledge", { alarmIds: [alarm.id] });

    const b = backend();
    for (const entry of log) b.replay(entry);
    b.clock.jumpTo(a.now());
    b.tick();
    expect(b.request("data.plant", {})).toEqual(a.request("data.plant", {}));
    expect(b.request("assets.list", { limit: 10 })).toEqual(a.request("assets.list", { limit: 10 }));
    expect(b.request("alarms.list", { limit: 20 })).toEqual(a.request("alarms.list", { limit: 20 }));
  });
});
