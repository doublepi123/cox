import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { ChevronDownIcon } from "lucide-react";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { costTypeSegments, speedCostSegments, tokenTypeSegments } from "./usageBreakdown";
import { SpeedPremium } from "./UsageModelDialog";
import { UsageShareBar } from "./UsageShareBar";

export function UsageComposition({ usage }: { readonly usage: MergedUsage }) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const { cacheSavingsStatus, cacheSavingsUsd } = usage.costQuality;
  const savings = formatUsd(cacheSavingsUsd, locale);
  const figures = [
    { label: t("Uncached input"), value: formatTokens(usage.uncachedInputTokens, locale) },
    { label: t("Cached input"), value: formatTokens(usage.cachedInputTokens, locale) },
    { label: t("Output"), value: formatTokens(usage.outputTokens, locale) },
    {
      label: t("Cache savings"),
      value:
        cacheSavingsStatus === "unavailable"
          ? t("Unavailable")
          : cacheSavingsStatus === "partial"
            ? t("{amount} (partial)", { amount: savings })
            : savings,
    },
  ];
  return (
    <details className="group/composition border-y">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium hover:text-foreground [&::-webkit-details-marker]:hidden">
        {t("Usage composition")}
        <ChevronDownIcon className="size-4 text-muted-foreground group-open/composition:rotate-180" />
      </summary>
      <dl className="grid grid-cols-2 gap-4 pb-5 sm:grid-cols-4">
        {figures.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-base font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-x-10 gap-y-6 pb-5 md:grid-cols-2">
        <UsageShareBar
          label={t("Tokens by type")}
          segments={tokenTypeSegments(usage)}
          format={(value) => formatTokens(value, locale)}
        />
        <UsageShareBar
          label={t("Cost by type")}
          segments={costTypeSegments(usage.categoryCost)}
          format={(value) => formatUsd(value, locale)}
        />
        {usage.speedCost.fast + usage.speedCost.ultrafast > 0 && (
          <UsageShareBar
            label={t("Cost by speed")}
            segments={speedCostSegments(usage.speedCost)}
            format={(value) => formatUsd(value, locale)}
            aside={<SpeedPremium premiumUsd={usage.speedCost.premium} />}
          />
        )}
      </div>
    </details>
  );
}
