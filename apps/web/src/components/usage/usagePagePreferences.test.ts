import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";

const key = "cox:usage-page-preferences:v1";
let values: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem">;

beforeEach(() => {
  values = new Map();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Usage page preferences", () => {
  it("round-trips hidden providers and reads older saves without them", () => {
    saveUsagePagePreferences({
      view: "overview",
      metric: "cost",
      windowDays: 7,
      hiddenProviders: ["codex"],
    });
    expect(readUsagePagePreferences().hiddenProviders).toEqual(["codex"]);

    values.set(key, '{"metric":"tokens","windowDays":30}');
    expect(readUsagePagePreferences()).toEqual({
      view: "overview",
      metric: "tokens",
      windowDays: 30,
    });
  });

  it("remembers the selected view without discarding either chart selection", () => {
    const saved = {
      view: "limits",
      metric: "cost",
      channelTrend: "success",
      windowDays: 90,
      hiddenProviders: ["claude"],
    } as const;
    saveUsagePagePreferences(saved);
    expect(readUsagePagePreferences()).toEqual(saved);
  });

  // regression: #10189 an invalid saved usage selection was never replaced
  it.each([
    "not-json",
    '{"metric":"unknown","windowDays":7}',
    '{"metric":"cost","windowDays":365}',
  ])("replaces invalid preferences on the next save: %s", (value) => {
    values.set(key, value);
    expect(readUsagePagePreferences()).toEqual({
      view: "channels",
      metric: "tokens",
      windowDays: 30,
    });
    saveUsagePagePreferences({ view: "overview", metric: "tokens", windowDays: 7 });
    expect(readUsagePagePreferences()).toEqual({
      view: "overview",
      metric: "tokens",
      windowDays: 7,
    });
  });
});
