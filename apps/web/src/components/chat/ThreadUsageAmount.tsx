import type { ThreadUsageAmount } from "@t3tools/client-runtime/state/thread-usage";

import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";

export function hasThreadUsageAmount(amount: ThreadUsageAmount | null | undefined): boolean {
  return amount?.tokens != null || amount?.costUsd != null;
}

export function formatThreadUsageTokens(tokens: number, locale?: string): string {
  if (tokens < 1000) return new Intl.NumberFormat(locale).format(tokens);
  const [divisor, suffix] =
    tokens >= 1_000_000_000
      ? ([1_000_000_000, "B"] as const)
      : tokens >= 1_000_000
        ? ([1_000_000, "M"] as const)
        : ([1000, "K"] as const);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(tokens / divisor)}${suffix}`;
}

export function formatThreadUsageCost(costUsd: number): string {
  if (costUsd > 0 && costUsd < 0.0001) return "<$0.0001";
  const formatted = costUsd.toFixed(4);
  if (costUsd !== 0 && Number(formatted) === 0) return "<$0.0001";
  return `$${formatted.replace(/\.?0+$/u, "")}`;
}

export function ThreadUsageAmountView({
  amount,
  className,
  showTokenUnit = false,
}: {
  readonly amount: ThreadUsageAmount;
  readonly className?: string | undefined;
  readonly showTokenUnit?: boolean | undefined;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  if (!hasThreadUsageAmount(amount)) return null;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 flex-nowrap items-center gap-1.5 whitespace-nowrap tabular-nums",
        className,
      )}
    >
      <span
        title={
          amount.tokens === null
            ? undefined
            : `${amount.tokens.toLocaleString(locale)} ${t("Tokens")}`
        }
      >
        {amount.tokens === null ? "—" : formatThreadUsageTokens(amount.tokens, locale)}
        {showTokenUnit && amount.tokens !== null ? ` ${t("Tokens")}` : null}
      </span>
      <span>
        {amount.costUsd === null
          ? "—"
          : `${amount.estimated ? "≈" : ""}${formatThreadUsageCost(amount.costUsd)}`}
      </span>
      {amount.partial ? <span className="text-muted-foreground">{t("Partial")}</span> : null}
    </span>
  );
}
