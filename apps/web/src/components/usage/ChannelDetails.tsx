import type { UsageModelChannel } from "@t3tools/contracts";
import { formatCount, formatPercent } from "@t3tools/shared/usageFormat";
import { useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { firstOutput, meanLatency } from "./usageChannelMetrics";

export function ChannelDetails({ channel: c }: { readonly channel: UsageModelChannel }) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const [manualCopy, setManualCopy] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setManualCopy(true),
  });
  const count = (value: number) => formatCount(value, locale);
  const ms = (value: number | null) => (value === null ? "—" : `${count(value)} ms`);
  const result = (successes: number, attempts: number) =>
    attempts ? `${count(successes)} (${formatPercent(successes / attempts, 1, locale)})` : "—";
  const identity = [
    c.serviceName,
    c.channelName ?? c.channelId,
    c.logicalModelId ? `${c.logicalModelId} → ${c.model}` : c.model,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="space-y-2 text-xs wrap-anywhere">
      <p className="font-medium">{identity}</p>
      <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
        <span className="select-text">
          {[c.instanceId, c.serviceId, c.channelId].filter(Boolean).join(" / ")}
        </span>
        {manualCopy ? (
          <p role="status" className="text-foreground">
            {t("Clipboard unavailable. Select and copy the service ID:")}{" "}
            <span className="select-all font-mono">{c.serviceId}</span>
          </p>
        ) : (
          <button
            type="button"
            className="min-h-7 text-foreground underline"
            title={c.serviceId}
            onClick={() => copyToClipboard(c.serviceId)}
          >
            {isCopied ? t("Copied") : t("Copy service ID")}
          </button>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-3 @3xl/channels:grid-cols-4">
        {[
          [t("Attempts"), count(c.attempts)],
          [t("Successes"), result(c.successes, c.attempts)],
          [
            t("Failovers (success rate)"),
            c.failovers && c.successfulFailovers !== undefined
              ? `${count(c.failovers)} (${formatPercent(c.successfulFailovers / c.failovers, 1, locale)})`
              : count(c.failovers),
          ],
          [t("Tokens"), c.reportedAttempts ? count(c.totalTokens) : "—"],
          [t("Mean time to first output"), ms(firstOutput(c))],
          [t("Mean latency"), ms(meanLatency(c))],
          [t("Unreported attempts"), count(c.attempts - c.reportedAttempts)],
          [t("Priced attempts"), `${count(c.pricedAttempts)} / ${count(c.attempts)}`],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
