import { describe, expect, it } from "vite-plus/test";
import {
  applyOmpRoleRecommendations,
  applyOmpSettings,
  compareOmpVersions,
  concreteOmpRoleRecommendation,
  createsOmpRoleCycle,
  emptyOmpSettings,
  formatOmpSelector,
  inheritedOmpRecursionDepth,
  ompAutomaticRoleRecommendations,
  ompBooleanFromTriState,
  ompRecommendationCatalog,
  ompRoleInheritancePath,
  ompRoleRecommendations,
  ompRoleReferenceCycles,
  ompTriState,
  ompVersionGate,
  parseOmpSelector,
  readOmpSettings,
  resolveOmpInheritedRoleModel,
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
      taskCapEffortAtParent: false,
      thinkingTitles: true,
      advisorEnabled: false,
    };
    expect(applyOmpSettings({ binaryPath: "omp", editMode: "patch" }, draft)).toEqual({
      binaryPath: "omp",
      roleFallbacks: { default: [] },
      taskMaxConcurrency: 0,
      taskMaxRecursionDepth: -1,
      taskIsolation: false,
      taskCapEffortAtParent: false,
      thinkingTitles: true,
      advisorEnabled: false,
    });
    expect(applyOmpSettings({}, { ...emptyOmpSettings(), thinkingTitles: undefined })).toEqual({});
    expect(
      applyOmpSettings({}, { ...emptyOmpSettings(), taskCapEffortAtParent: undefined }),
    ).toEqual({});
  });

  it("round-trips supported values and removes reset fields without touching unrelated config", () => {
    const original = {
      binaryPath: "custom-omp",
      roleModels: { default: "cox/main:high" },
      roleFallbacks: { default: [] },
      taskIsolation: false,
      taskCapEffortAtParent: false,
      thinkingTitles: true,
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

  it("round-trips thinking titles and parent effort cap independently of unset values", () => {
    const unset = readOmpSettings({});
    expect(unset.thinkingTitles).toBeUndefined();
    expect(unset.taskCapEffortAtParent).toBeUndefined();
    const draft = {
      ...emptyOmpSettings(),
      thinkingTitles: false,
      taskCapEffortAtParent: false,
    };
    expect(readOmpSettings(applyOmpSettings({}, draft))).toEqual({
      ...unset,
      thinkingTitles: false,
      taskCapEffortAtParent: false,
    });
    expect(readOmpSettings({ thinkingTitles: false, taskCapEffortAtParent: true })).toEqual({
      ...unset,
      thinkingTitles: false,
      taskCapEffortAtParent: true,
    });
  });
});

describe("OMP official role recommendations", () => {
  const boundModels = [
    { slug: "cox/flash", modelId: "deepseek/deepseek-v4.1-flash" },
    { slug: "cox/fable", modelId: "claude-fable-5-2" },
    { slug: "cox/judge", modelId: "jev-1.16.0", kind: "image" as const },
  ];

  it("builds a chat-only bound catalog and splits standalone provider ids", () => {
    expect(ompRecommendationCatalog(boundModels, true)).toEqual([
      {
        slug: "cox/flash",
        provider: "cox",
        modelId: "deepseek/deepseek-v4.1-flash",
        kind: "chat",
      },
      { slug: "cox/fable", provider: "cox", modelId: "claude-fable-5-2", kind: "chat" },
      { slug: "cox/judge", provider: "cox", modelId: "jev-1.16.0", kind: "chat" },
    ]);
    expect(
      ompRecommendationCatalog(
        [
          { slug: "openrouter/google/gemini-nano-banana-3" },
          { slug: "web/parallel" },
          { slug: "local-model" },
        ],
        false,
      ),
    ).toEqual([
      {
        slug: "openrouter/google/gemini-nano-banana-3",
        provider: "openrouter",
        modelId: "google/gemini-nano-banana-3",
        kind: "image",
      },
      { slug: "web/parallel", provider: "web", modelId: "parallel", kind: "search" },
      { slug: "local-model", modelId: "local-model" },
    ]);
  });

  it("applies only selected concrete recommendations without writing follow roles", () => {
    const recommendations = ompRoleRecommendations(ompRecommendationCatalog(boundModels, true));
    expect(recommendations.smol?.selector).toBe("cox/flash");
    expect(recommendations.slow?.selector).toBe("cox/fable");
    expect(recommendations.judge?.selector).toBe("cox/judge");
    const draft = {
      ...emptyOmpSettings(),
      roleModels: { slow: "cox/main", advisor: "cox/custom" },
      roleFallbacks: { slow: ["cox/main"] },
    };
    const filled = applyOmpRoleRecommendations(draft, recommendations, {
      mode: "fill-unset",
      roles: ["smol", "slow", "judge", "advisor", "tiny", "memory", "widget"],
    });
    expect(filled.roleModels).toEqual({
      slow: "cox/main",
      advisor: "cox/custom",
      smol: "cox/flash",
      judge: "cox/judge",
    });
    expect(filled.roleFallbacks).toEqual({ slow: ["cox/main"] });
    expect(draft.roleModels).toEqual({ slow: "cox/main", advisor: "cox/custom" });
    expect(
      applyOmpRoleRecommendations(draft, recommendations, {
        mode: "overwrite",
        roles: ["smol", "slow", "judge"],
      }).roleModels,
    ).toEqual({
      slow: "cox/fable",
      advisor: "cox/custom",
      smol: "cox/flash",
      judge: "cox/judge",
    });
  });

  it("pins automatic picks and applies manual selectors independently of the mode", () => {
    const recommendations = { slow: { selector: "cox/kimi" } };
    expect(
      applyOmpRoleRecommendations(emptyOmpSettings(), recommendations, {
        mode: "fill-unset",
        roles: ["slow"],
      }).roleModels,
    ).toEqual({ slow: "cox/kimi" });
    expect(
      applyOmpRoleRecommendations(emptyOmpSettings(), recommendations, {
        mode: "fill-unset",
        roles: ["smol", "slow"],
        manualSelections: { smol: "cox/luna", slow: "cox/kimi" },
      }).roleModels,
    ).toEqual({ smol: "cox/luna", slow: "cox/kimi" });
    const customized = {
      ...emptyOmpSettings(),
      roleModels: { slow: "cox/terra", smol: "cox/old" },
    };
    expect(
      applyOmpRoleRecommendations(customized, recommendations, {
        mode: "fill-unset",
        roles: ["slow"],
      }).roleModels,
    ).toEqual({ slow: "cox/terra", smol: "cox/old" });
    expect(
      applyOmpRoleRecommendations(customized, recommendations, {
        mode: "fill-unset",
        roles: ["slow"],
        manualSelections: { slow: "cox/astra" },
      }).roleModels,
    ).toEqual({ slow: "cox/astra", smol: "cox/old" });
    expect(
      applyOmpRoleRecommendations(customized, recommendations, {
        mode: "fill-unset",
        roles: ["slow"],
        manualSelections: { slow: "" },
      }).roleModels,
    ).toEqual({ smol: "cox/old" });
    expect(
      applyOmpRoleRecommendations(emptyOmpSettings(), recommendations, {
        mode: "fill-unset",
        roles: ["image", "advisor"],
        manualSelections: { image: "openai/gpt-image-2", advisor: "cox/forbidden" },
      }).roleModels,
    ).toEqual({ image: "openai/gpt-image-2" });
  });

  it("uses the deterministic service preference shared with the server", () => {
    const catalog = ompRecommendationCatalog(
      [
        {
          slug: "cox/secondary",
          modelId: "claude-haiku-4-5",
          serviceId: "secondary",
          serviceName: "Secondary",
        },
        {
          slug: "cox/primary",
          modelId: "claude-haiku-4-5",
          serviceId: "primary",
          serviceName: "Primary",
        },
      ],
      true,
    );
    expect(
      ompAutomaticRoleRecommendations(catalog, { preferredServiceId: "primary" }).smol,
    ).toEqual({ selector: "cox/primary", serviceName: "Primary" });
    expect(ompAutomaticRoleRecommendations(catalog).smol).toEqual({
      selector: "cox/secondary",
      serviceName: "Secondary",
    });
  });

  it("ignores judge role references when no concrete judge model matches", () => {
    const recommendations = ompRoleRecommendations(
      ompRecommendationCatalog(boundModels.slice(0, 2), true),
    );
    expect(recommendations.judge?.selector).toBe("@tiny");
    expect(concreteOmpRoleRecommendation(recommendations.judge)).toBeUndefined();
    expect(
      applyOmpRoleRecommendations(emptyOmpSettings(), recommendations, {
        mode: "overwrite",
        roles: ["judge"],
      }).roleModels,
    ).toEqual({});
  });

  it("persists only an explicit opt-out from automatic role recommendations", () => {
    const disabled = { ...emptyOmpSettings(), autoRoleModels: false };
    expect(applyOmpSettings({ binaryPath: "omp" }, disabled)).toEqual({
      binaryPath: "omp",
      autoRoleModels: false,
    });
    expect(readOmpSettings({ autoRoleModels: false }).autoRoleModels).toBe(false);
    expect(applyOmpSettings({ autoRoleModels: false }, emptyOmpSettings())).toEqual({});
    expect(readOmpSettings({ autoRoleModels: true }).autoRoleModels).toBe(true);
  });
});

describe("OMP inherited role display", () => {
  const recommendations = {
    smol: { selector: "cox/auto-smol" },
    slow: { selector: "cox/auto-slow" },
    judge: { selector: "cox/auto-judge" },
  };

  it("keeps explicit role choices visible through native inheritance when automatic picks are off", () => {
    expect(ompRoleInheritancePath("memory")).toEqual(["tiny", "smol"]);
    for (const role of ["tiny", "memory", "widget"]) {
      expect(
        resolveOmpInheritedRoleModel(role, { smol: "cox/paid-smol" }, recommendations, false),
      ).toEqual({ selector: "cox/paid-smol", recommended: false });
    }
    expect(
      resolveOmpInheritedRoleModel(
        "memory",
        { tiny: "@smol", smol: "cox/paid-smol" },
        recommendations,
        false,
      ),
    ).toEqual({ selector: "cox/paid-smol", recommended: false });
    expect(
      resolveOmpInheritedRoleModel("advisor", { slow: "cox/paid-slow" }, recommendations, false),
    ).toEqual({ selector: "cox/paid-slow", recommended: false });
  });

  it("uses automatic picks only when enabled and otherwise leaves routing unknown", () => {
    expect(resolveOmpInheritedRoleModel("widget", {}, recommendations, true)).toEqual({
      selector: "cox/auto-smol",
      recommended: true,
    });
    expect(resolveOmpInheritedRoleModel("widget", {}, recommendations, false)).toBeUndefined();
    expect(resolveOmpInheritedRoleModel("smol", {}, recommendations, false)).toBeUndefined();
    expect(resolveOmpInheritedRoleModel("judge", {}, recommendations, false)).toBeUndefined();
    expect(resolveOmpInheritedRoleModel("advisor", {}, recommendations, false)).toBeUndefined();
  });

  it("resolves an explicit default reference without assuming what the default model is", () => {
    expect(
      resolveOmpInheritedRoleModel("advisor", { slow: "@default:high" }, recommendations, false),
    ).toEqual({ selector: "@default", recommended: false });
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
