import { describe, expect, it } from "vite-plus/test";
import {
  applyOmpSettings,
  compareOmpVersions,
  createsOmpRoleCycle,
  emptyOmpSettings,
  formatOmpSelector,
  inheritedOmpRecursionDepth,
  ompBooleanFromTriState,
  ompRoleReferenceCycles,
  ompTriState,
  ompVersionGate,
  parseOmpSelector,
  readOmpSettings,
  resolveOmpRoleModel,
  withOmpThinkingLevel,
} from "./ompSettings.logic";

describe("OMP selectors", () => {
  it("parses and formats models, role references and thinking levels", () => {
    expect(parseOmpSelector(" cox/abc:high ")).toEqual({
      target: "cox/abc",
      thinkingLevel: "high",
    });
    expect(parseOmpSelector("@plan:low")).toEqual({ target: "@plan", thinkingLevel: "low" });
    expect(parseOmpSelector("cox/abc")).toEqual({ target: "cox/abc" });
    expect(parseOmpSelector(" ")).toBeUndefined();
    expect(formatOmpSelector("cox/abc:low", "max")).toBe("cox/abc:max");
    expect(formatOmpSelector("@plan", "high")).toBe("@plan:high");
    expect(withOmpThinkingLevel("cox/abc:low", "")).toBe("cox/abc");
    expect(parseOmpSelector("ollama/qwen:7b")).toEqual({ target: "ollama/qwen:7b" });
    expect(parseOmpSelector("cox/x:high")).toEqual({
      target: "cox/x",
      thinkingLevel: "high",
    });
    expect(parseOmpSelector("cox/x:7b", ["cox/x:7b"])).toEqual({ target: "cox/x:7b" });
    expect(parseOmpSelector("cox/x:max", new Set(["cox/x:max"]))).toEqual({
      target: "cox/x:max",
    });
    expect(formatOmpSelector("ollama/qwen:7b", "high")).toBe("ollama/qwen:7b:high");
    expect(formatOmpSelector("cox/x:max", "high", ["cox/x:max"])).toBe("cox/x:max:high");
    expect(withOmpThinkingLevel("cox/x:max", "", ["cox/x:max"])).toBe("cox/x:max");
  });

  it("resolves a role reference while retaining the first explicit thinking level", () => {
    expect(
      resolveOmpRoleModel("default", {
        default: "@plan:high",
        plan: "cox/planner:low",
      }),
    ).toEqual({ target: "cox/planner", thinkingLevel: "high" });
  });
});

describe("OMP role reference cycles", () => {
  it("rejects direct and indirect cycles before they are saved", () => {
    expect(createsOmpRoleCycle({}, "default", "default")).toBe(true);
    expect(createsOmpRoleCycle({ plan: "@default" }, "default", "plan")).toBe(true);
    expect(createsOmpRoleCycle({ plan: "@task", task: "@default" }, "default", "plan")).toBe(true);
    expect(createsOmpRoleCycle({ plan: "cox/planner" }, "default", "plan")).toBe(false);
  });

  it("marks every role that reaches a cycle", () => {
    expect(
      [
        ...ompRoleReferenceCycles({
          default: "@plan",
          plan: "@task",
          task: "@plan",
          vision: "@task",
        }),
      ].sort(),
    ).toEqual(["default", "plan", "task", "vision"]);
  });
});

describe("OMP draft mapping", () => {
  it("distinguishes inherit from false, zero and an explicitly empty fallback list", () => {
    const draft = {
      ...emptyOmpSettings(),
      roleFallbacks: { default: [] },
      taskMaxConcurrency: 0,
      taskMaxRecursionDepth: -1,
      taskIsolation: false,
      advisorEnabled: false,
    };
    expect(applyOmpSettings({ binaryPath: "omp", editMode: "patch" }, draft)).toEqual({
      binaryPath: "omp",
      roleFallbacks: { default: [] },
      taskMaxConcurrency: 0,
      taskMaxRecursionDepth: -1,
      taskIsolation: false,
      advisorEnabled: false,
    });
  });

  it("round-trips supported values and removes reset fields without touching unrelated config", () => {
    const original = {
      binaryPath: "custom-omp",
      roleModels: { default: "cox/main:high" },
      roleFallbacks: { default: [] },
      taskIsolation: false,
      evalPython: true,
    };
    expect(readOmpSettings(applyOmpSettings({}, readOmpSettings(original)))).toEqual(
      readOmpSettings(original),
    );
    expect(applyOmpSettings(original, emptyOmpSettings())).toEqual({ binaryPath: "custom-omp" });
  });

  it("does not persist empty selectors used to stage custom roles and agents", () => {
    const config = applyOmpSettings(
      { binaryPath: "omp" },
      {
        ...emptyOmpSettings(),
        roleModels: { custom: "", default: "cox/main" },
        agentModels: { helper: "" },
        modelPresets: { draft: { modelRoles: { custom: "", plan: "@default" } } },
      },
    );
    expect(config).toEqual({
      binaryPath: "omp",
      roleModels: { default: "cox/main" },
      modelPresets: { draft: { modelRoles: { plan: "@default" } } },
    });
    expect(
      applyOmpSettings(
        {},
        {
          ...emptyOmpSettings(),
          modelPresets: {
            draft: { modelRoles: {}, defaultThinkingLevel: undefined },
          },
        },
      ),
    ).toEqual({ modelPresets: { draft: { modelRoles: {} } } });
  });

  it("serializes preset management independently of the optional default preset", () => {
    const config = applyOmpSettings(
      {},
      {
        ...emptyOmpSettings(),
        modelPresets: {
          legacy: { modelRoles: { default: "cox/main" }, defaultThinkingLevel: "high" },
        },
      },
    );
    expect(config).toEqual({
      modelPresets: {
        legacy: { modelRoles: { default: "cox/main" }, defaultThinkingLevel: "high" },
      },
    });
    expect(config).not.toHaveProperty("modelPreset");
  });

  it("maps tri-state controls without collapsing false into inherit", () => {
    expect(ompTriState(undefined)).toBe("inherit");
    expect(ompTriState(false)).toBe("off");
    expect(ompTriState(true)).toBe("on");
    expect(ompBooleanFromTriState("inherit")).toBeUndefined();
    expect(ompBooleanFromTriState("off")).toBe(false);
    expect(ompBooleanFromTriState("on")).toBe(true);
  });
});

describe("OMP version gates", () => {
  it("compares numeric versions and leaves unknown versions available", () => {
    expect(compareOmpVersions("v19.8.6", "19.8.6")).toBe(0);
    expect(compareOmpVersions("19.8.5", "19.8.6")).toBeLessThan(0);
    expect(compareOmpVersions("20.0.0", "19.8.6")).toBeGreaterThan(0);
    expect(ompVersionGate("18.20.2", "19.8.6")).toBe("19.8.6");
    expect(ompVersionGate(undefined, "19.8.6")).toBeUndefined();
  });

  it("explains the inherited recursion default for each OMP generation", () => {
    expect(inheritedOmpRecursionDepth("18.20.2")).toBe(2);
    expect(inheritedOmpRecursionDepth("19.8.6")).toBe(1);
    expect(inheritedOmpRecursionDepth(undefined)).toBeUndefined();
  });
});
