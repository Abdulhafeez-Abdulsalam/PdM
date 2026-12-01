/**
 * Assets by category: the three business lines (oil & gas, gas-to-power, solar), each with its
 * sites, their areas and how many of each kind of equipment. Follows the page scope, so picking
 * a region shows only that region's sites. Every count links to those assets in the registry.
 */
import { useApiQuery } from "@pdm/api-client";
import type { AssetCategory, AssetClassCount } from "@pdm/contracts";
import { HealthBadge, Skeleton } from "@pdm/ui";
import { keepPreviousData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { AssetsNav } from "./AssetsNav";
import { formatNumber } from "../../shared/format";
import { groupHealthLabel } from "../../shared/health";
import { useGlobalSearch } from "../../shared/time-range";
import { DashboardWidget } from "../../shared/widgets/DashboardWidget";

export function AssetCategoriesPage() {
  const { t } = useTranslation();
  const { scopeId } = useGlobalSearch();
  const categories = useApiQuery("assets.categories", { scopeId }, { placeholderData: keepPreviousData, refetchInterval: 60_000 });

  useEffect(() => {
    document.title = `${t("assetCategories.title")} · ${t("app.name")}`;
  }, [t]);

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-4">
      <header>
        <h1 className="text-2xl font-semibold">{t("assetCategories.title")}</h1>
        <p className="text-fg-muted">{t("assetCategories.intro")}</p>
      </header>
      <AssetsNav />
      {(["oil_gas", "gas_to_power", "solar"] as const).map((line) => {
        const category = categories.data?.items.find((c) => c.businessLine === line);
        const name = t(`businessLine.${line}`);
        return (
          <DashboardWidget
            key={line}
            title={name}
            query={categories}
            isEmpty={category?.assetCount === 0}
            emptyText={t("assetCategories.none", { name: name.toLowerCase() })}
            skeleton={<Skeleton className="h-40" />}
            actions={
              category && category.assetCount > 0 ? (
                <HealthBadge state={category.health} label={groupHealthLabel(t, category.health, category.healthCounts)} />
              ) : undefined
            }
          >
            {category && <CategoryBody category={category} name={name} t={t} dim={categories.isPlaceholderData} />}
          </DashboardWidget>
        );
      })}
    </div>
  );
}

function CategoryBody({ category, name, t, dim }: { category: AssetCategory; name: string; t: TFunction; dim: boolean }) {
  const line = category.businessLine;
  return (
    <div className={`flex flex-col gap-3 ${dim ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm">
          {t("assetCategories.summary", {
            assets: t("assetCategories.assets", { count: category.assetCount, formatted: formatNumber(category.assetCount) }),
            sites: t("assetCategories.sites", { count: category.sites.length }),
          })}
        </p>
        <Link
          to="/assets"
          search={(prev: Record<string, unknown>) => ({ ...prev, category: line })}
          className="text-sm text-accent underline"
        >
          {t("assetCategories.viewAll", {
            formatted: formatNumber(category.assetCount),
            name: name.toLowerCase(),
            count: category.assetCount,
          })}
        </Link>
      </div>

      <ClassList label={t("assetCategories.byClass")} classes={category.classes} t={t} />

      <div className="-mx-4 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <caption className="sr-only">{t("assetCategories.sitesTable", { name })}</caption>
          <thead>
            <tr className="border-y border-line text-left text-xs text-fg-muted">
              <th scope="col" className="px-4 py-2 font-medium">
                {t("assetCategories.col.site")}
              </th>
              <th scope="col" className="py-2 font-medium">
                {t("assetCategories.col.region")}
              </th>
              <th scope="col" className="py-2 font-medium">
                {t("assetCategories.col.businessUnit")}
              </th>
              <th scope="col" className="py-2 font-medium">
                {t("assetCategories.col.areas")}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {t("assetCategories.col.assets")}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t("assetCategories.col.health")}
              </th>
            </tr>
          </thead>
          <tbody>
            {category.sites.map((s) => (
              <tr key={s.siteId} className="border-b border-line align-top last:border-0">
                <th scope="row" className="px-4 py-2 text-left font-medium">
                  {s.siteName} <span className="font-mono text-xs text-fg-muted">{s.siteId}</span>
                </th>
                <td className="py-2">{s.regionName}</td>
                <td className="py-2">{s.businessUnit}</td>
                <td className="py-2 text-xs text-fg-muted">
                  {s.areas.map((a) => t("assetCategories.areaCount", { name: a.name, count: a.assetCount })).join(" · ")}
                </td>
                <td className="py-2 text-right tabular-nums">
                  <Link
                    to="/assets"
                    search={(prev: Record<string, unknown>) => ({ ...prev, scope: s.siteId, category: line })}
                    aria-label={t("assetCategories.viewSite", { count: s.assetCount, site: s.siteName })}
                    className="text-accent underline"
                  >
                    {formatNumber(s.assetCount)}
                  </Link>
                </td>
                <td className="px-4 py-2">
                  <HealthBadge state={s.health} label={groupHealthLabel(t, s.health, s.healthCounts)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ClassList({ label, classes, t }: { label: string; classes: readonly AssetClassCount[]; t: TFunction }) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium text-fg-muted">{label}</h3>
      <ul className="flex flex-wrap gap-1.5">
        {classes.map((c) => (
          <li key={c.assetClass} className="rounded-md border border-line bg-sunken px-2 py-0.5 text-xs">
            {t("assetCategories.classCount", { name: t(`assetClass.${c.assetClass}`), count: formatNumber(c.count) })}
          </li>
        ))}
      </ul>
    </div>
  );
}
