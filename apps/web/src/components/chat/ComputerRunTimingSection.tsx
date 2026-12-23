import { useTranslation } from "../../i18n";
import type { ComputerRunTiming } from "../../lib/computerRunTiming";

export function ComputerRunTimingSection({ timing }: { readonly timing: ComputerRunTiming }) {
  const { t, language } = useTranslation();
  const copy =
    language === "zh"
      ? {
          queue: "排队等待",
          approval: "等待批准",
          idle: "空闲等待",
          execution: "执行耗时",
          failures: "可处理的失败",
          none: "未记录",
        }
      : {
          queue: "Queue wait",
          approval: "Approval wait",
          idle: "Idle wait",
          execution: "Execution time",
          failures: "Actionable failures",
          none: "None recorded",
        };
  const ms = (value: number | undefined) =>
    value === undefined ? t("Not measured") : `${value.toLocaleString()} ms`;
  const failures = timing.actionableFailures;
  const failureSummary = failures?.length
    ? `${failures.reduce((total, entry) => total + entry.count, 0)} · ${failures
        .map((entry) => `${entry.reason} ×${entry.count}`)
        .join(", ")}`
    : copy.none;
  const fields = [
    [t("Run total (request to completion)"), ms(timing.elapsedMs)],
    [
      t("Model roundtrips observed"),
      timing.observedModelRoundtrips === undefined
        ? t("Not measured")
        : `${timing.observedModelRoundtrips} (${t("{measured}/{total} provider turns", {
            measured: timing.measuredProviderTurns,
            total: timing.providerTurns,
          })})`,
    ],
    [t("First observed model token"), ms(timing.firstTokenMs)],
    [
      t("Computer tool wall time"),
      timing.observedToolCalls === undefined
        ? t("Not measured")
        : `${ms(timing.toolWallMs)} · ${timing.observedToolCalls}`,
    ],
    [t("Recorded user wait"), ms(timing.observedUserWaitMs)],
    [copy.queue, ms(timing.queueMs)],
    [copy.approval, ms(timing.approvalMs)],
    [copy.idle, ms(timing.idleWaitMs)],
    [copy.execution, ms(timing.executionMs)],
    [copy.failures, failureSummary],
  ];
  return (
    <section className="min-w-0 px-3 py-2 text-xs">
      <details>
        <summary className="cursor-pointer text-muted-foreground">
          {t("Computer run timing")} · #{timing.runOrdinal}
        </summary>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          {fields.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}
