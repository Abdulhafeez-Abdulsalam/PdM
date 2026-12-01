/**
 * "Plant data in Excel": download the plant as it is now, or the blank template that defines
 * the data a real plant must supply. The Excel code loads only on click.
 */
import { useApiContext, useApiQuery } from "@pdm/api-client";
import { Button } from "@pdm/ui";
import { Download, FileSpreadsheet } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../shared/format";
import { useGlobalSearch } from "../../shared/time-range";
import { CurrentPlant, PlantImport } from "./PlantImport";

type Kind = "export" | "template";

export function PlantDataExcel() {
  const { t } = useTranslation();
  const { api } = useApiContext();
  const { scopeId } = useGlobalSearch();
  const scope = useApiQuery("hierarchy.node", { nodeId: scopeId });
  const scopeName = scope.data?.name ?? scopeId;
  const [busy, setBusy] = useState<Kind | null>(null);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);

  async function download(kind: Kind) {
    setBusy(kind);
    setMessage(null);
    try {
      const [{ buildXlsx, downloadFile }, layout] = await Promise.all([import("../../shared/xlsx"), import("./plant-workbook-file")]);
      if (kind === "template") {
        downloadFile(buildXlsx(layout.templateWorkbook(t)), layout.TEMPLATE_FILE_NAME);
        setMessage({ text: t("data.excel.templateDone", { file: layout.TEMPLATE_FILE_NAME }), failed: false });
      } else {
        const data = await api.request("data.export", { scopeId });
        const file = layout.exportFileName(data.scopeId, data.asOf);
        downloadFile(buildXlsx(layout.exportWorkbook(data, { scopeName, exportedAt: new Date().toISOString() }, t)), file);
        setMessage({ text: t("data.excel.exportDone", { file, assets: formatNumber(data.sheets.assets.length) }), failed: false });
      }
    } catch {
      setMessage({ text: t("data.excel.failed"), failed: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="plant-excel" className="rounded-lg border border-line bg-surface p-4">
      <h2 id="plant-excel" className="flex items-center gap-2 font-semibold">
        <FileSpreadsheet aria-hidden className="size-4" />
        {t("data.excel.title")}
      </h2>
      <p className="mb-3 text-sm text-fg-muted">{t("data.excel.intro")}</p>
      <CurrentPlant />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void download("export")} disabled={busy !== null}>
          <Download aria-hidden className="size-4" />
          {busy === "export" ? t("data.excel.preparing") : t("data.excel.exportButton", { scope: scopeName })}
        </Button>
        <Button onClick={() => void download("template")} disabled={busy !== null}>
          <Download aria-hidden className="size-4" />
          {busy === "template" ? t("data.excel.preparing") : t("data.excel.templateButton")}
        </Button>
      </div>
      <p role="status" className={`mt-2 min-h-5 text-sm ${message?.failed ? "text-health-critical" : "text-fg-muted"}`}>
        {message?.text}
      </p>
      <PlantImport />
    </section>
  );
}
