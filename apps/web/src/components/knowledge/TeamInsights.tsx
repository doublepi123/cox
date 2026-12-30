import { formatWorkflowDuration } from "@t3tools/shared/orchestrationTiming";
import { useMemo } from "react";
import { useTranslation } from "~/i18n";
import { formatThreadUsageCost } from "../chat/ThreadUsageAmount";
import { Button } from "../ui/button";
import { teamRoleStats, type TeamHistory } from "./TeamInsights.logic";

export { rankTeamModels } from "./TeamInsights.logic";
export { useTeamHistory } from "./TeamInsights.history";

export function TeamInsights({ details }: { readonly details: TeamHistory }) {
  const { t, language } = useTranslation();
  const rows = useMemo(() => teamRoleStats(details), [details]);
  if (!rows.length && !details.loading && !details.retry) return null;
  const zh = language === "zh";
  return (
    <section className="grid min-w-0 gap-2 py-2 text-sm wrap-anywhere">
      <strong>{zh ? "项目近期角色统计" : "Recent role history across this project"}</strong>
      {details.loading && <p role="status">{t("Loading…")}</p>}
      {details.retry && (
        <div role="status" className="flex flex-wrap items-center gap-2">
          {zh ? "部分团队记录加载失败。" : "Some team runs could not be loaded."}
          <Button variant="outline" size="sm-touch" onClick={details.retry}>
            {t("Retry")}
          </Button>
        </div>
      )}
      {rows.map((row) => (
        <div key={row.role} className="grid min-w-0 gap-1 tabular-nums">
          <span className="font-medium">{row.name}</span>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            <span>
              {zh ? "任务成功" : "Task successes"}:{" "}
              {row.tasks ? `${row.successes}/${row.tasks}` : t("Unknown")}
            </span>
            <span>
              {zh ? "返工或复查" : "Rework or recheck"}: {row.reworked}
            </span>
            <span>
              {zh ? "团队验收" : "Team acceptance"}:{" "}
              {row.verified ? `${row.accepted}/${row.verified}` : t("Unknown")}
            </span>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            <span>
              {t("Duration")}:{" "}
              {row.duration === null ? t("Unknown") : formatWorkflowDuration(row.duration, t)}
              {row.missingTime && row.duration !== null && ` (${t("Partial")})`}
            </span>
            <span>
              {t("Reported")}:{" "}
              {row.reported === null ? t("Unknown") : formatThreadUsageCost(row.reported)}
            </span>
            {row.estimated !== null && (
              <span>
                {t("Estimated")}: {formatThreadUsageCost(row.estimated)}
              </span>
            )}
            {row.incomplete && <span>{t("Partial")}</span>}
          </div>
        </div>
      ))}
    </section>
  );
}
