/**
 * Importing a plant from a filled-in template: pick the .xlsx, see every problem by sheet, row
 * and column (or what the plant would bring in), then, as System Admin, switch PdM to it. Also
 * shows which plant is running, with a way back to the demo plant.
 *
 * The browser checks the file itself for instant feedback; the simulation checks it again
 * before loading it, so a hand-crafted request can't slip a bad plant in.
 */
import { useApiContext, useApiQuery } from "@pdm/api-client";
import { checkPlantWorkbook, type ImportIssue, type PlantDefinition, type PlantPreview, type PlantSummary } from "@pdm/contracts";
import { Button, Modal, cx } from "@pdm/ui";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { AlertTriangle, CheckCircle2, Download, RotateCcw, Upload, XCircle } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatAgo, formatNumber } from "../../shared/format";
import { usePreferences } from "../../shared/preferences";
import { canDo } from "../../shared/roles/roles";
import { useSimNow } from "../../shared/sim-time";
import { useSetGlobalSearch } from "../../shared/time-range";

/** Problems listed on the page; the rest are in the download. */
const SHOWN_ISSUES = 100;

interface Checked {
  fileName: string;
  issues: ImportIssue[];
  errorCount: number;
  plant: PlantDefinition | null;
  preview: PlantPreview | null;
}

function summaryText(t: TFunction, s: PlantSummary): string {
  return t("data.import.summary", {
    sites: formatNumber(s.sites),
    areas: formatNumber(s.areas),
    assets: formatNumber(s.assets),
    sensors: formatNumber(s.sensors),
  });
}

export function CurrentPlant() {
  const { t } = useTranslation();
  const { api } = useApiContext();
  const queryClient = useQueryClient();
  const setSearch = useSetGlobalSearch();
  const isAdmin = usePreferences((p) => canDo(p.role, "admin.manage"));
  const plant = useApiQuery("data.plant", {});
  const { now } = useSimNow();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const p = plant.data;
  if (!p) return null;

  async function reset() {
    setBusy(true);
    setFailed(false);
    try {
      await api.request("data.resetPlant", {});
      setConfirm(false);
      setSearch({ scope: undefined });
      await queryClient.invalidateQueries();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-sunken px-3 py-2 text-sm">
      <span>
        <span className="text-fg-muted">{t("data.import.runningOn")}</span> <strong>{p.name}</strong> · {summaryText(t, p.summary)}
        {p.source === "imported" && p.loadedAt && (
          <span className="text-fg-muted">
            {" "}
            · {t("data.import.loaded", { ago: formatAgo(Date.parse(p.loadedAt), now), who: p.loadedBy ?? "?" })}
          </span>
        )}
      </span>
      {p.source === "imported" && isAdmin && (
        <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
          <RotateCcw aria-hidden className="size-4" />
          {t("data.import.backToDemo")}
        </Button>
      )}
      <Modal open={confirm} onOpenChange={setConfirm} title={t("data.import.backTitle")} closeLabel={t("common.close")}>
        <p className="mb-4 text-sm">{t("data.import.backBody")}</p>
        {failed && (
          <p role="alert" className="mb-3 text-sm text-health-critical">
            {t("data.import.failed")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void reset()}>
            {t("data.import.backToDemo")}
          </Button>
        </div>
      </Modal>
    </div>
  );
}

export function PlantImport() {
  const { t } = useTranslation();
  const { api } = useApiContext();
  const queryClient = useQueryClient();
  const setSearch = useSetGlobalSearch();
  const isAdmin = usePreferences((p) => canDo(p.role, "admin.manage"));
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [result, setResult] = useState<Checked | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  async function check(file: File) {
    setChecking(true);
    setReadError(null);
    setResult(null);
    setApplied(null);
    try {
      const { readXlsx, XlsxReadError } = await import("../../shared/xlsx-read");
      let raw;
      try {
        raw = readXlsx(new Uint8Array(await file.arrayBuffer()));
      } catch (error) {
        setReadError(t(`data.import.read.${error instanceof XlsxReadError ? error.reason : "damaged"}`));
        return;
      }
      const { plant, issues, errorCount } = checkPlantWorkbook(raw, file.name);
      // The simulation's own check, and how many signals it has a model for.
      const preview = plant ? await api.request("data.previewPlant", { plant }) : null;
      // Should agree with the browser's check; if it doesn't, the simulation's word is final.
      const refused = preview !== null && !preview.ok;
      setResult({
        fileName: file.name,
        issues: refused ? preview.issues : issues,
        errorCount: refused ? preview.issues.filter((i) => i.severity === "error").length : errorCount,
        plant: refused ? null : plant,
        preview,
      });
    } catch {
      setReadError(t("data.import.failed"));
    } finally {
      setChecking(false);
      if (input.current) input.current.value = "";
    }
  }

  async function apply() {
    if (!result?.plant) return;
    setApplying(true);
    setApplyError(null);
    try {
      const info = await api.request("data.importPlant", { plant: result.plant });
      setConfirm(false);
      setResult(null);
      setApplied(t("data.import.done", { name: info.name, summary: summaryText(t, info.summary) }));
      setSearch({ scope: undefined });
      await queryClient.invalidateQueries();
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : t("data.import.failed"));
    } finally {
      setApplying(false);
    }
  }

  async function downloadIssues() {
    if (!result) return;
    const [{ buildXlsx, downloadFile }] = await Promise.all([import("../../shared/xlsx")]);
    const header = [
      t("data.import.col.severity"),
      t("data.import.col.sheet"),
      t("data.import.col.row"),
      t("data.import.col.column"),
      t("data.import.col.problem"),
    ];
    const rows = result.issues.map((i) => [t(`data.import.severity.${i.severity}`), i.sheet, i.row, i.column, i.message]);
    downloadFile(
      buildXlsx([
        { name: t("data.import.problemsSheet"), rows: [header, ...rows], headerRows: [0], freezeRows: 1, widths: [10, 16, 8, 18, 100] },
      ]),
      `${result.fileName.replace(/\.xlsx$/i, "")}-problems.xlsx`,
    );
  }

  const errors = result?.issues.filter((i) => i.severity === "error") ?? [];
  const warnings = result?.issues.filter((i) => i.severity === "warning") ?? [];
  const ordered = [...errors, ...warnings];

  return (
    <div className="mt-4 border-t border-line pt-4">
      <h3 className="font-semibold">{t("data.import.title")}</h3>
      <p className="mb-3 text-sm text-fg-muted">{t("data.import.intro")}</p>
      <label
        htmlFor={inputId}
        className={cx(
          "inline-flex cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-sm font-medium focus-within:outline-2 focus-within:outline-accent hover:bg-sunken",
          checking && "pointer-events-none opacity-60",
        )}
      >
        <Upload aria-hidden className="size-4" />
        {checking ? t("data.import.checking") : t("data.import.choose")}
        <input
          ref={input}
          id={inputId}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          disabled={checking}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void check(file);
          }}
        />
      </label>

      <div role="status" className="mt-2 text-sm">
        {readError && <p className="text-health-critical">{readError}</p>}
        {applied && (
          <p className="flex items-center gap-1.5 text-health-healthy">
            <CheckCircle2 aria-hidden className="size-4" />
            {applied}
          </p>
        )}
        {result && (
          <p className={cx("flex items-center gap-1.5 font-medium", result.plant ? "text-health-healthy" : "text-health-critical")}>
            {result.plant ? <CheckCircle2 aria-hidden className="size-4" /> : <XCircle aria-hidden className="size-4" />}
            {result.plant
              ? t("data.import.ready", { file: result.fileName, count: warnings.length })
              : t("data.import.notReady", { file: result.fileName, count: errors.length })}
          </p>
        )}
      </div>

      {result?.plant && result.preview && (
        <div className="mt-2 text-sm">
          <p>{summaryText(t, result.preview.summary)}</p>
          <p className="text-fg-muted">
            {result.preview.summary.byCategory
              .filter((c) => c.assets > 0)
              .map((c) =>
                t("data.import.categoryCount", { name: t(`businessLine.${c.category}`), assets: formatNumber(c.assets), count: c.assets }),
              )
              .join(" · ")}
          </p>
          <p className="text-fg-muted">
            {t("data.import.signals", {
              modelled: formatNumber(result.preview.modelledSensors),
              steady: formatNumber(result.preview.steadySensors),
            })}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {isAdmin ? (
              <Button variant="primary" onClick={() => setConfirm(true)}>
                {t("data.import.use")}
              </Button>
            ) : (
              <p className="text-fg-muted">{t("data.import.adminOnly")}</p>
            )}
          </div>
        </div>
      )}

      {ordered.length > 0 && (
        <div className="mt-3">
          <div className="-mx-4 max-h-96 overflow-auto">
            <table className="w-full min-w-[640px] text-sm">
              <caption className="sr-only">{t("data.import.tableCaption", { file: result!.fileName })}</caption>
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-line text-left text-xs text-fg-muted">
                  <th scope="col" className="px-4 py-1 font-medium">
                    {t("data.import.col.severity")}
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    {t("data.import.col.sheet")}
                  </th>
                  <th scope="col" className="py-1 pr-3 text-right font-medium">
                    {t("data.import.col.row")}
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    {t("data.import.col.column")}
                  </th>
                  <th scope="col" className="py-1 pr-4 font-medium">
                    {t("data.import.col.problem")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {ordered.slice(0, SHOWN_ISSUES).map((i, n) => (
                  <tr key={n} className="border-b border-line align-top last:border-0">
                    <td className="px-4 py-1.5">
                      <span
                        className={cx(
                          "inline-flex items-center gap-1",
                          i.severity === "error" ? "font-medium text-health-critical" : "text-health-warning",
                        )}
                      >
                        {i.severity === "error" ? (
                          <XCircle aria-hidden className="size-3.5" />
                        ) : (
                          <AlertTriangle aria-hidden className="size-3.5" />
                        )}
                        {t(`data.import.severity.${i.severity}`)}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3">{i.sheet}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{i.row ?? "—"}</td>
                    <td className="py-1.5 pr-3 font-mono text-xs">{i.column ?? "—"}</td>
                    <td className="py-1.5 pr-4">{i.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            {ordered.length > SHOWN_ISSUES && (
              <span className="text-fg-muted">
                {t("data.import.showing", { shown: SHOWN_ISSUES, total: formatNumber(ordered.length) })}
              </span>
            )}
            <Button size="sm" onClick={() => void downloadIssues()}>
              <Download aria-hidden className="size-4" />
              {t("data.import.downloadProblems")}
            </Button>
          </div>
        </div>
      )}

      <Modal
        open={confirm}
        onOpenChange={setConfirm}
        title={t("data.import.confirmTitle", { name: result?.plant?.name ?? "" })}
        closeLabel={t("common.close")}
      >
        <p className="mb-2 text-sm">{t("data.import.confirmBody")}</p>
        {result?.preview && <p className="mb-4 text-sm font-medium">{summaryText(t, result.preview.summary)}</p>}
        {applyError && (
          <p role="alert" className="mb-3 text-sm text-health-critical">
            {applyError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={applying} onClick={() => void apply()}>
            {applying ? t("data.import.switching") : t("data.import.use")}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
