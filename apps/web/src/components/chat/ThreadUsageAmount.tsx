import type { ThreadUsageAmount } from "@t3tools/client-runtime/state/thread-usage";

import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";

export function hasThreadUsageAmount(amount: ThreadUsageAmount | null | undefined): boolean {
  return amount?.tokens != null || amount?.costUsd != null;
}

type TokenFractionDigits = 1 | 2;

const tokenFormatters = new Map<string, Intl.NumberFormat>();

const tokenFormatter = (
  locale: string | undefined,
  maximumFractionDigits?: TokenFractionDigits,
): Intl.NumberFormat => {
  const cacheKey = `${locale ?? ""}\u0000${maximumFractionDigits ?? "exact"}`;
  const cached = tokenFormatters.get(cacheKey);
  if (cached !== undefined) return cached;
  const formatter =
    maximumFractionDigits === undefined
      ? new Intl.NumberFormat(locale)
      : new Intl.NumberFormat(locale, { maximumFractionDigits });
  tokenFormatters.set(cacheKey, formatter);
  return formatter;
};

export function formatThreadUsageTokens(
  tokens: number,
  locale?: string,
  maximumFractionDigits: TokenFractionDigits = 1,
): string {
  if (tokens < 1000) return tokenFormatter(locale).format(tokens);
  const [divisor, suffix] =
    tokens >= 1_000_000_000
      ? ([1_000_000_000, "B"] as const)
      : tokens >= 1_000_000
        ? ([1_000_000, "M"] as const)
        : ([1000, "K"] as const);
  return `${tokenFormatter(locale, maximumFractionDigits).format(tokens / divisor)}${suffix}`;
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
