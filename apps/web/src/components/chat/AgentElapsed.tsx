import type { RuntimeSubagent } from "@t3tools/client-runtime/state/subagentRuntime";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { tickTextContent } from "~/lib/tickTextContent";
import { useFormattingLocale, useTranslation } from "../../i18n";

function formatElapsedSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return `${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  }
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function formatCompactElapsedSeconds(totalSeconds: number, decimal: Intl.NumberFormat): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  if (minutes >= 600) return `${Math.floor(minutes / 60)}h`;
  return `${decimal.format(Math.floor(minutes / 6) / 10)}h`;
}

export function AgentElapsed({
  agent,
  compact = false,
}: {
  agent: Pick<RuntimeSubagent, "status" | "startedAt" | "completedAt" | "cached" | "durationMs">;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const decimal = new Intl.NumberFormat(useFormattingLocale(), { maximumFractionDigits: 1 });
  const format = (totalSeconds: number) =>
    compact
      ? formatCompactElapsedSeconds(totalSeconds, decimal)
      : formatElapsedSeconds(totalSeconds);
  if (agent.cached) {
    const elapsedMs = deriveSubagentElapsedMs(agent, 0);
    return (
      <span className="tabular-nums">
        {t("Reused cached result")} ·{" "}
        {elapsedMs === null
          ? t("Original duration unknown")
          : t("Original duration {duration}", { duration: format(elapsedMs / 1000) })}
      </span>
    );
  }
  const live = isOrchestrationV2WorkActive(agent.status);
  const { status, startedAt, completedAt } = agent;
  if (deriveSubagentElapsedMs(agent, 0) === null) {
    return null;
  }
  return (
    <span
      ref={tickTextContent((nowMs) => {
        const elapsedMs = deriveSubagentElapsedMs({ status, startedAt, completedAt }, nowMs);
        return elapsedMs === null ? "" : format(elapsedMs / 1000);
      }, live)}
      className="tabular-nums"
    />
  );
}
