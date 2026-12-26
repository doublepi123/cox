import type { ModelServiceRecovery } from "@t3tools/contracts";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";

export function ModelServiceRecoverySettings({
  value,
  disabled,
  onChange,
}: {
  readonly value: ModelServiceRecovery;
  readonly disabled: boolean;
  readonly onChange: (value: ModelServiceRecovery) => void;
}) {
  const { t } = useTranslation();
  const toggles = [
    ["retryEnabled", "Automatically retry temporary failures"],
    ["retryOn429", "Retry all 429 responses, including quota limits"],
    ["hedgeEnabled", "Start backup requests when responses are slow"],
  ] as const;
  const advanced = [
    ["retryNonTransientErrors", "Retry non-transient upstream errors (e.g. HTTP 400)"],
    ["retryToolRequests", "Retry failed requests with upstream tools"],
  ] as const;
  const fields = [
    ["hedgeDelayMs", "Backup delay (seconds)", 1000, 0.1, 600],
    ["reasoningHedgeDelayMs", "Reasoning backup delay (seconds)", 1000, 0.1, 600],
    ["maxAttempts", "Maximum attempts (including backups)", 1, 1, 100],
    ["budgetMs", "Recovery budget (seconds)", 1000, 0.1, 1800],
    ["responseHeadersTimeoutMs", "Response headers timeout (seconds)", 1000, 0.1, 1800],
    ["maxConcurrent", "Maximum concurrent requests", 1, 1, 10],
  ] as const;
  const [drafts, setDrafts] = useState<Partial<Record<(typeof fields)[number][0], string>>>({});
  const toggle = ([key, label]: (typeof toggles)[number] | (typeof advanced)[number]) => (
    <label key={key} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 text-sm">
      <Checkbox
        checked={value[key]}
        onCheckedChange={(checked) => onChange({ ...value, [key]: checked === true })}
      />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(label)}</span>
    </label>
  );
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-lg bg-muted/20 p-3">
      <legend className="px-1 text-sm font-medium">{t("Request recovery")}</legend>
      {toggles.map(toggle)}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          "Retries and backups share one budget. Backup requests may incur additional usage even when cancelled.",
        )}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          "The response headers timeout applies to each attempt within the remaining recovery budget. Normal streaming output is not limited by these timers.",
        )}
      </p>
      {value.retryOn429 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            "429 retries share the recovery budget and use the local retry interval instead of the service cooldown.",
          )}
        </p>
      ) : null}
      <details className="min-w-0 space-y-2 border-t border-border/50 pt-2">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
          {t("Recovery limits and timing")}
        </summary>
        {advanced.map(toggle)}
        {value.retryNonTransientErrors ? (
          <p className="text-xs text-muted-foreground">
            {t(
              "Requires automatic retries. Retries upstream 4xx/5xx errors before output starts, including invalid requests and authentication failures. 429 uses its separate switch. Attempts and recovery budget still apply; persistent errors may waste usage.",
            )}
          </p>
        ) : null}
        {value.retryToolRequests ? (
          <p className="text-xs text-muted-foreground">
            {t(
              "Failed requests with tools such as web search retry sequentially before output starts. Upstream tools may run again.",
            )}
          </p>
        ) : null}
        <div className="mt-1 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-1">
          {fields.map(([key, label, scale, min, max]) => (
            <label key={key} className="grid min-w-0 gap-1.5 text-sm">
              {t(label)}
              <div className="min-w-0">
                <Input
                  type="number"
                  required
                  min={min}
                  max={max}
                  step={scale === 1 ? 1 : 0.1}
                  value={drafts[key] ?? value[key] / scale}
                  onChange={(event) => {
                    const draft = event.target.value;
                    setDrafts((current) => ({ ...current, [key]: draft }));
                    if (draft !== "" && event.target.validity.valid) {
                      onChange({ ...value, [key]: Math.round(Number(draft) * scale) });
                    }
                  }}
                  onBlur={() => {
                    setDrafts((current) => {
                      const next = { ...current };
                      delete next[key];
                      return next;
                    });
                  }}
                />
              </div>
            </label>
          ))}
        </div>
      </details>
    </fieldset>
  );
}
