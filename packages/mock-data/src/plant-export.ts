/**
 * Fills the plant workbook (contracts: PLANT_WORKBOOK) from the running plant, for the Excel
 * download. One row object per line, keyed by the workbook's column keys; empty cells are null.
 */
import { CANONICAL_UNIT, ENTERPRISE_SCOPE, type Alarm, type Asset, type PlantExport, type User, type WorkbookRow } from "@pdm/contracts";
import { iso } from "./clock";
import type { AssetRecord } from "./model";
import type { World } from "./world";

const round = (v: number, places: number) => Number(v.toFixed(places));

export function plantExport(input: {
  world: World;
  now: number;
  scopeId: string | undefined;
  /** The assets in scope, in catalog order. */
  assets: readonly AssetRecord[];
  /** The asset with its condition right now. */
  assetNow: (asset: AssetRecord) => Asset;
  alarms: readonly Alarm[];
  users: readonly User[];
}): PlantExport {
  const { world, assets } = input;
  const siteIds = [...new Set(assets.map((a) => a.data.siteId))];
  const areaIds = [...new Set(assets.map((a) => a.data.areaId))];
  const inScope = new Set(assets.map((a) => a.data.id));
  const userName = (id: string | null) => (id ? (input.users.find((u) => u.id === id)?.name ?? id) : null);

  const sites: WorkbookRow[] = siteIds.map((id) => {
    const { def } = world.sites.get(id)!;
    return {
      site_id: def.code,
      site_name: def.name,
      region: world.regionName(def.regionId),
      business_unit: def.businessUnit,
      category: def.businessLine,
      timezone: def.timezone,
      latitude: def.lat,
      longitude: def.lon,
    };
  });

  const areas: WorkbookRow[] = areaIds.map((id) => {
    const node = world.nodes.get(id)!.node;
    return { area_id: id, site_id: node.parentId, area_name: node.name };
  });

  const assetRows: WorkbookRow[] = [];
  const sensors: WorkbookRow[] = [];
  const condition: WorkbookRow[] = [];
  for (const a of assets) {
    const d = a.data;
    assetRows.push({
      asset_id: d.id,
      asset_name: d.name,
      site_id: d.siteId,
      area_id: d.areaId,
      asset_class: d.assetClass,
      parent_asset_id: d.parentAssetId,
      manufacturer: d.manufacturer || null,
      model: d.model || null,
      serial_number: d.serialNumber || null,
      commissioned: d.commissionedAt.slice(0, 10),
      criticality: d.criticality,
    });
    for (const { tag } of a.tags) {
      const l = tag.limits;
      sensors.push({
        tag_id: tag.id,
        asset_id: tag.assetId,
        signal: tag.name,
        description: tag.description || null,
        quantity: tag.quantity,
        unit: CANONICAL_UNIT[tag.quantity],
        low_trip: l.lowTrip ?? null,
        low_alarm: l.lowAlarm ?? null,
        low_alert: l.lowAlert ?? null,
        high_alert: l.highAlert ?? null,
        high_alarm: l.highAlarm ?? null,
        high_trip: l.highTrip ?? null,
      });
    }
    const now = input.assetNow(a);
    condition.push({
      asset_id: d.id,
      health_state: now.health.state,
      health_score: round(now.health.score, 1),
      operating_status: now.operatingStatus,
      rul_p10_days: now.rul ? Math.round(now.rul.p10Days) : null,
      rul_p50_days: now.rul ? Math.round(now.rul.p50Days) : null,
      rul_p90_days: now.rul ? Math.round(now.rul.p90Days) : null,
    });
  }

  const alarms: WorkbookRow[] = input.alarms
    .filter((x) => x.state !== "cleared" && inScope.has(x.assetId))
    .sort((x, y) => y.raisedAt.localeCompare(x.raisedAt))
    .map((x) => ({
      alarm_id: x.id,
      asset_id: x.assetId,
      tag_id: x.tagId,
      priority: x.priority,
      state: x.state,
      kind: x.kind,
      message: x.message,
      value: x.value === null ? null : round(x.value, 3),
      limit: x.limit === null ? null : round(x.limit, 3),
      unit: x.quantity ? CANONICAL_UNIT[x.quantity] : null,
      raised_at: x.raisedAt,
      acknowledged_at: x.acknowledgedAt,
      acknowledged_by: userName(x.acknowledgedBy),
    }));

  return {
    asOf: iso(input.now),
    scopeId: input.scopeId ?? ENTERPRISE_SCOPE,
    sheets: { sites, areas, assets: assetRows, sensors, condition, alarms },
  };
}
