/**
 * The three asset categories: every site belongs to one business line (oil & gas, gas-to-power,
 * solar), so every asset does too. Groups the assets in scope by category → site → area, and
 * writes the whole register as a CSV (docs/05-mock-data/assets-by-category.csv).
 */
import {
  BusinessLine,
  type AssetCategoriesResponse,
  type AssetCategory,
  type AssetCategorySite,
  type AssetClassCount,
  type HealthCounts,
  type HealthState,
} from "@pdm/contracts";
import type { AssetRecord } from "./model";
import { emptyCounts, type Snapshot } from "./snapshot";
import type { World } from "./world";

/** Worst state first; offline and maintenance only count when nothing is running. */
const WORST_FIRST: readonly HealthState[] = ["critical", "warning", "degraded", "watch", "healthy"];

/** The worst health among some assets, the same way the hierarchy rolls it up. */
export function worstOf(counts: HealthCounts): HealthState {
  const running = WORST_FIRST.find((s) => counts[s] > 0);
  if (running) return running;
  return counts.offline + counts.maintenance > 0 ? "offline" : "healthy";
}

function classCounts(assets: readonly AssetRecord[]): AssetClassCount[] {
  const counts = new Map<AssetClassCount["assetClass"], number>();
  for (const a of assets) counts.set(a.data.assetClass, (counts.get(a.data.assetClass) ?? 0) + 1);
  return [...counts]
    .map(([assetClass, count]) => ({ assetClass, count }))
    .sort((x, y) => y.count - x.count || x.assetClass.localeCompare(y.assetClass));
}

function healthCounts(assets: readonly AssetRecord[], snapshot: Snapshot): HealthCounts {
  const counts = emptyCounts();
  for (const a of assets) counts[snapshot.conditions.get(a.data.id)?.health.state ?? "healthy"]++;
  return counts;
}

/** `assets` are the assets in the requested scope, in world order (catalog order). */
export function assetCategories(input: { world: World; snapshot: Snapshot; assets: readonly AssetRecord[] }): AssetCategoriesResponse {
  const { world, snapshot, assets } = input;
  const items: AssetCategory[] = BusinessLine.options.map((businessLine) => {
    const inLine = assets.filter((a) => a.data.businessLine === businessLine);
    const bySite = new Map<string, AssetRecord[]>();
    for (const a of inLine) {
      const list = bySite.get(a.data.siteId);
      if (list) list.push(a);
      else bySite.set(a.data.siteId, [a]);
    }
    const sites: AssetCategorySite[] = [...bySite].map(([siteId, siteAssets]) => {
      const def = world.sites.get(siteId)!.def;
      const byArea = new Map<string, number>();
      for (const a of siteAssets) byArea.set(a.data.areaId, (byArea.get(a.data.areaId) ?? 0) + 1);
      const counts = healthCounts(siteAssets, snapshot);
      return {
        siteId,
        siteName: def.name,
        regionName: world.regionName(def.regionId),
        businessUnit: def.businessUnit,
        assetCount: siteAssets.length,
        health: worstOf(counts),
        healthCounts: counts,
        areas: [...byArea].map(([areaId, assetCount]) => ({ areaId, name: world.nodes.get(areaId)?.node.name ?? areaId, assetCount })),
        classes: classCounts(siteAssets),
      };
    });
    const counts = healthCounts(inLine, snapshot);
    return { businessLine, assetCount: inLine.length, health: worstOf(counts), healthCounts: counts, classes: classCounts(inLine), sites };
  });
  return { items };
}

const CSV_COLUMNS = [
  "category",
  "region",
  "business_unit",
  "site_id",
  "site",
  "area",
  "asset_id",
  "asset_name",
  "asset_class",
  "parent_asset_id",
  "manufacturer",
  "model",
  "criticality",
] as const;

const CATEGORY_NAMES: Record<BusinessLine, string> = { oil_gas: "Oil & Gas", gas_to_power: "Gas-to-Power", solar: "Solar" };

/** RFC 4180: quote a field only when it has a comma, quote or line break. */
function csvField(value: string | number): string {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Every asset with the details that come from the seed alone (no health, which moves with the
 * simulation, and no commissioning date, which counts back from the start time),
 * grouped by category, then site and area in catalog order. Same seed → same file.
 */
export function assetRegisterCsv(world: World): string {
  const order = new Map(BusinessLine.options.map((b, i) => [b, i]));
  const assets = [...world.assets.values()]
    .map((a, i) => ({ a, i }))
    .sort((x, y) => order.get(x.a.data.businessLine)! - order.get(y.a.data.businessLine)! || x.i - y.i)
    .map(({ a }) => a);
  const rows = assets.map(({ data, site }) =>
    [
      CATEGORY_NAMES[data.businessLine],
      world.regionName(site.def.regionId),
      site.def.businessUnit,
      data.siteId,
      site.def.name,
      world.nodes.get(data.areaId)?.node.name ?? data.areaId,
      data.id,
      data.name,
      data.assetClass,
      data.parentAssetId ?? "",
      data.manufacturer,
      data.model,
      data.criticality,
    ]
      .map(csvField)
      .join(","),
  );
  // LF line endings: the repo stores every text file that way (.gitattributes).
  return [CSV_COLUMNS.join(","), ...rows].join("\n") + "\n";
}
