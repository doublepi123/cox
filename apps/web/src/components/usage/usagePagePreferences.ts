import { UsageProviderKind } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import type { UsageChartMetric } from "./UsageProviderChart";

const STORAGE_KEY = "cox:usage-page-preferences:v1";
const UsagePagePreferencesSchema = Schema.Struct({
  metric: Schema.Literals(["cost", "tokens", "channels", "limits"]),
  overviewMetric: Schema.optional(Schema.Literals(["cost", "tokens"])),
  channelTrend: Schema.optional(
    Schema.Literals(["attempts", "tokens", "cost", "success", "first"]),
  ),
  windowDays: Schema.Literals([1, 7, 30, 90]),
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
});
export type UsagePagePreferences = Omit<
  typeof UsagePagePreferencesSchema.Type,
  "metric" | "overviewMetric"
> & {
  readonly view: "overview" | "channels" | "limits";
  readonly metric: UsageChartMetric;
};

const DEFAULT_PREFERENCES: UsagePagePreferences = {
  view: "channels",
  metric: "tokens",
  windowDays: 30,
};

export function readUsagePagePreferences(): UsagePagePreferences {
  try {
    const saved = getLocalStorageItem(STORAGE_KEY, UsagePagePreferencesSchema);
    if (!saved) return DEFAULT_PREFERENCES;
    const { metric, overviewMetric, ...rest } = saved;
    return metric === "channels" || metric === "limits"
      ? { ...rest, view: metric, metric: overviewMetric ?? "tokens" }
      : { ...rest, view: "overview", metric };
  } catch (error) {
    console.error("Could not read Usage page preferences.", error);
    return DEFAULT_PREFERENCES;
  }
}

export function saveUsagePagePreferences(preferences: UsagePagePreferences): void {
  try {
    const { view, metric, ...rest } = preferences;
    setLocalStorageItem(
      STORAGE_KEY,
      view === "overview" ? { ...rest, metric } : { ...rest, metric: view, overviewMetric: metric },
      UsagePagePreferencesSchema,
    );
  } catch (error) {
    console.error("Could not save Usage page preferences.", error);
  }
}
