import { describe, expect, it } from "vite-plus/test";

import {
  canonicalOmoCategoryAssignments,
  canonicalOmoCategoryRoleSettings,
  OMO_LEGACY_CATEGORY_NAMES,
  OMO_MAIN_AGENT_CHAIN,
  OMO_NATIVE_AGENT_ROLES,
  OMO_NATIVE_CATEGORY_ROLES,
  omoNativeAgentRoles,
  omoNativeCategoryRoles,
  omoRoleInfo,
  omoVersionHasCurrentRoleCatalog,
  officialOmoAssignment,
  officialOmoFallbackChain,
  type OmoCatalogModel,
  type OmoRoleInfo,
} from "./omoRoles.ts";

function roleNamed(kind: "agent" | "category", name: string): OmoRoleInfo {
  const role = omoRoleInfo(kind, name);
  if (!role) throw new Error(`missing ${kind} role ${name}`);
  return role;
}

describe("officialOmoAssignment", () => {
  const catalog: ReadonlyArray<OmoCatalogModel> = [
    { slug: "cox/gpt-6.2-astra", reasoningLevels: ["off", "low", "medium", "high"] },
    { slug: "cox/deepseek-v4.1-flash", reasoningLevels: ["off", "high"] },
    { slug: "cox/gpt-6-luna", reasoningLevels: ["low"] },
  ];

  it("matches a catalog slug exactly and keeps the rung reasoning when supported", () => {
    expect(officialOmoAssignment(roleNamed("category", "deep"), catalog)).toEqual({
      model: "cox/gpt-6.2-astra",
      reasoning: "medium",
    });
  });

  it("normalizes dots to dashes in both the rung id and the catalog slug", () => {
    expect(
      officialOmoAssignment(
        [{ model: "gpt-6.1-sol", reasoning: "low" }],
        [{ slug: "cox/gpt-6-1-sol", reasoningLevels: ["low"] }],
      ),
    ).toEqual({ model: "cox/gpt-6-1-sol", reasoning: "low" });
  });

  it("falls back to the id without -fast when the exact id is missing", () => {
    expect(
      officialOmoAssignment([{ model: "gpt-6.2-astra-fast", reasoning: "medium" }], catalog),
    ).toEqual({ model: "cox/gpt-6.2-astra", reasoning: "medium" });
  });

  it("matches deepseek-flash through the deepseek-v4.1-flash alias", () => {
    expect(officialOmoAssignment([{ model: "deepseek-flash", reasoning: "off" }], catalog)).toEqual(
      { model: "cox/deepseek-v4.1-flash", reasoning: "off" },
    );
  });

  it("returns up to three distinct official fallback slugs after the primary", () => {
    const role = [
      { model: "gpt-6.2-sol", reasoning: "medium" as const },
      { model: "gpt-6.2-sol-fast", reasoning: "medium" as const },
      { model: "gpt-6.1-sol", reasoning: "medium" as const },
      { model: "gpt-6.1-sol-fast", reasoning: "medium" as const },
      { model: "gpt-5.6-sol", reasoning: "medium" as const },
      { model: "gpt-5.5-sol", reasoning: "medium" as const },
    ];
    const models = [
      { slug: "cox/gpt-6-2-sol" },
      { slug: "cox/gpt-6-1-sol" },
      { slug: "cox/gpt-5-6-sol" },
      { slug: "cox/gpt-5-5-sol" },
    ];

    expect(officialOmoFallbackChain(role, models, "cox/gpt-6-2-sol")).toEqual([
      "cox/gpt-6-1-sol",
      "cox/gpt-5-6-sol",
      "cox/gpt-5-5-sol",
    ]);
  });

  it("snaps unsupported reasoning to the nearest supported level, ties going higher", () => {
    expect(
      officialOmoAssignment(
        [{ model: "gpt-6-luna", reasoning: "max" }],
        [{ slug: "cox/gpt-6-luna", reasoningLevels: ["low", "high"] }],
      ),
    ).toEqual({ model: "cox/gpt-6-luna", reasoning: "high" });
    expect(
      officialOmoAssignment(
        [{ model: "gpt-6-luna", reasoning: "medium" }],
        [{ slug: "cox/gpt-6-luna", reasoningLevels: ["low", "high"] }],
      ),
    ).toEqual({ model: "cox/gpt-6-luna", reasoning: "high" });
  });

  it("returns an empty reasoning when the model lists no reasoning levels", () => {
    expect(
      officialOmoAssignment(
        [{ model: "gpt-6-luna", reasoning: "low" }],
        [{ slug: "cox/gpt-6-luna" }],
      ),
    ).toEqual({ model: "cox/gpt-6-luna", reasoning: "" });
  });

  it("returns undefined when no rung matches the catalog", () => {
    expect(
      officialOmoAssignment(roleNamed("agent", "explore"), [{ slug: "cox/glm-5.3" }]),
    ).toBeUndefined();
  });

  it("resolves the legacy deep-low and deep-high category names to the deep info", () => {
    const deep = omoRoleInfo("category", "deep");
    expect(deep?.name).toBe("deep");
    expect(omoRoleInfo("category", "deep-low")).toBe(deep);
    expect(omoRoleInfo("category", "deep-high")).toBe(deep);
    expect(omoRoleInfo("agent", "deep-low")).toBeUndefined();
  });

  it("keeps retired roles before 5.1.168 and maps them to current roles afterwards", () => {
    expect(omoRoleInfo("agent", "librarian", "5.1.108")?.name).toBe("librarian");
    expect(omoRoleInfo("agent", "librarian", "5.1.164")?.officialChain).toHaveLength(6);
    expect(omoRoleInfo("agent", "librarian", "5.1.168")).toBeUndefined();
    expect(omoRoleInfo("agent", "librarian", "5.1.180")).toBeUndefined();
    expect(omoRoleInfo("category", "ultrabrain", "5.1.164")?.name).toBe("ultrabrain");
    expect(omoRoleInfo("category", "ultrabrain", "5.1.168")?.name).toBe("deep");
    expect(omoRoleInfo("category", "ultrabrain", "5.1.180")?.officialChain).toEqual(
      omoRoleInfo("category", "deep", "5.1.180")?.officialChain,
    );
    expect(omoRoleInfo("category", "artistry", "5.1.180")?.name).toBe("visual-engineering");
    expect(omoRoleInfo("category", "writing", "5.1.180")?.name).toBe("unspecified-low");
    expect(omoRoleInfo("category", "git", "5.1.180")?.name).toBe("quick");
    expect(omoRoleInfo("category", "git", "5.1.164")).toBeUndefined();
  });
});

describe("OMO Native role catalog", () => {
  it("keeps the official main-agent and role chains non-empty", () => {
    expect(OMO_MAIN_AGENT_CHAIN.length).toBeGreaterThan(0);
    expect(OMO_NATIVE_AGENT_ROLES.every((role) => role.officialChain.length > 0)).toBe(true);
    expect(OMO_NATIVE_CATEGORY_ROLES.every((role) => role.officialChain.length > 0)).toBe(true);
  });

  it("switches to the v5.1.168 catalog only at or above that version", () => {
    expect(omoVersionHasCurrentRoleCatalog("5.1.108")).toBe(false);
    expect(omoVersionHasCurrentRoleCatalog("5.1.164")).toBe(false);
    expect(omoVersionHasCurrentRoleCatalog("5.1.167")).toBe(false);
    expect(omoVersionHasCurrentRoleCatalog("5.1.168")).toBe(true);
    expect(omoVersionHasCurrentRoleCatalog("v5.1.180")).toBe(true);
    expect(omoVersionHasCurrentRoleCatalog(undefined)).toBe(false);
    expect(omoVersionHasCurrentRoleCatalog("unknown")).toBe(false);
    expect(omoNativeAgentRoles("5.1.164").map((role) => role.name)).toEqual([
      "explore",
      "librarian",
      "plan-consultant",
      "plan-reviewer",
    ]);
    expect(omoNativeAgentRoles("5.1.168").map((role) => role.name)).toEqual([
      "explore",
      "plan-consultant",
      "plan-reviewer",
    ]);
    expect(omoNativeCategoryRoles("5.1.164").map((role) => role.name)).toEqual([
      "visual-engineering",
      "architect",
      "ultrabrain",
      "deep",
      "artistry",
      "quick",
      "unspecified-low",
      "unspecified-high",
      "writing",
    ]);
    expect(omoNativeCategoryRoles("5.1.180").map((role) => role.name)).toEqual([
      "visual-engineering",
      "architect",
      "deep",
      "quick",
      "unspecified-low",
      "unspecified-high",
    ]);
  });
});

function chainTable(roles: ReadonlyArray<OmoRoleInfo>) {
  return roles.map((role) => [role.name, role.officialChain] as const);
}

describe("OMO Native v5.1.188 role chains", () => {
  it("pins the agent chains", () => {
    expect(chainTable(OMO_NATIVE_AGENT_ROLES)).toEqual([
      [
        "explore",
        [
          { model: "kimi-for-coding-highspeed", reasoning: "off" },
          { model: "gpt-6-luna-fast", reasoning: "low" },
          { model: "claude-haiku-5-5", reasoning: "medium" },
          { model: "deepseek-flash", reasoning: "max" },
          { model: "qwen3.7-plus" },
          { model: "minimax-m2.7" },
        ],
      ],
      [
        "plan-consultant",
        [
          { model: "claude-fable-5-2", reasoning: "max" },
          { model: "claude-fable-5-1", reasoning: "max" },
          { model: "claude-opus-5-6", reasoning: "max" },
          { model: "claude-opus-5-5", reasoning: "max" },
          { model: "kimi-k3.1-pro", reasoning: "max" },
          { model: "kimi-k3", reasoning: "max" },
        ],
      ],
      [
        "plan-reviewer",
        [
          { model: "gpt-6.3-astra", reasoning: "xhigh" },
          { model: "gpt-6.3-astra", reasoning: "high" },
          { model: "claude-opus-5-6", reasoning: "max" },
          { model: "claude-opus-5-5", reasoning: "max" },
          { model: "gemini-4-argon", reasoning: "high" },
          { model: "gemini-3.1-pro", reasoning: "high" },
          { model: "glm-5.2" },
        ],
      ],
    ]);
  });

  it("pins the category chains", () => {
    expect(chainTable(OMO_NATIVE_CATEGORY_ROLES)).toEqual([
      [
        "visual-engineering",
        [
          { model: "claude-fable-5-2", reasoning: "max" },
          { model: "claude-fable-5-1", reasoning: "max" },
          { model: "claude-opus-5-6", reasoning: "max" },
          { model: "claude-opus-5-5", reasoning: "max" },
          { model: "kimi-k3.1-pro", reasoning: "max" },
        ],
      ],
      [
        "architect",
        [
          { model: "claude-fable-5-2", reasoning: "xhigh" },
          { model: "claude-fable-5-1", reasoning: "xhigh" },
        ],
      ],
      [
        "deep",
        [
          { model: "gpt-6.3-astra", reasoning: "medium" },
          { model: "gpt-6.2-astra", reasoning: "medium" },
        ],
      ],
      [
        "quick",
        [
          { model: "gpt-6-luna-fast", reasoning: "low" },
          { model: "claude-haiku-5-5", reasoning: "medium" },
          { model: "deepseek-flash", reasoning: "off" },
          { model: "qwen3.6-flash", reasoning: "low" },
          { model: "minimax-m3" },
          { model: "minimax-m2.7" },
          { model: "grok-4.20-0309-non-reasoning" },
          { model: "glm-5.3-flash", reasoning: "low" },
          { model: "mimo-v2.6-flash", reasoning: "low" },
        ],
      ],
      [
        "unspecified-low",
        [
          { model: "claude-sonnet-5-5", reasoning: "medium" },
          { model: "mimo-v2.6-pro", reasoning: "high" },
          { model: "grok-4.7", reasoning: "xhigh" },
          { model: "glm-5.3", reasoning: "high" },
          { model: "gpt-6.2-sol", reasoning: "medium" },
          { model: "gpt-6.1-sol", reasoning: "medium" },
          { model: "gpt-5.6-sol", reasoning: "medium" },
          { model: "claude-sonnet-5", reasoning: "low" },
          { model: "qwen3.8-max", reasoning: "xhigh" },
          { model: "qwen3.8-max", reasoning: "high" },
          { model: "deepseek-v4-pro", reasoning: "max" },
          { model: "mimo-v2.5-pro", reasoning: "high" },
        ],
      ],
      [
        "unspecified-high",
        [
          { model: "claude-opus-5-6", reasoning: "medium" },
          { model: "claude-opus-5-5", reasoning: "medium" },
          { model: "glm-5.3", reasoning: "max" },
          { model: "kimi-k3.1-pro", reasoning: "max" },
        ],
      ],
    ]);
  });

  it("pins the main-agent chain to the daily-normal profile", () => {
    expect(OMO_MAIN_AGENT_CHAIN).toEqual([
      { model: "claude-opus-5-6", reasoning: "medium" },
      { model: "claude-fable-5-2", reasoning: "medium" },
      { model: "kimi-k3.1-pro", reasoning: "max" },
    ]);
  });

  it("keeps Opus 5.5 behind Opus 5.6 for catalogues without the new model", () => {
    const consultant = roleNamed("agent", "plan-consultant");
    expect(
      officialOmoAssignment(consultant, [
        { slug: "cox/claude-opus-5-5", reasoningLevels: ["max"] },
      ]),
    ).toEqual({ model: "cox/claude-opus-5-5", reasoning: "max" });
  });

  it("pins the retired chains that runtimes before 5.1.168 still use", () => {
    expect(omoRoleInfo("agent", "librarian", "5.1.164")?.officialChain).toEqual([
      { model: "kimi-for-coding-highspeed", reasoning: "off" },
      { model: "gpt-6-luna-fast", reasoning: "low" },
      { model: "claude-haiku-5-5", reasoning: "medium" },
      { model: "deepseek-flash", reasoning: "max" },
      { model: "qwen3.7-plus" },
      { model: "minimax-m2.7" },
    ]);
    expect(omoRoleInfo("category", "ultrabrain", "5.1.164")?.officialChain).toEqual([
      { model: "gpt-6.3-astra", reasoning: "max" },
      { model: "gpt-6.2-astra", reasoning: "max" },
    ]);
    expect(omoRoleInfo("category", "artistry", "5.1.164")?.officialChain).toEqual([
      { model: "claude-fable-5-2", reasoning: "max" },
      { model: "claude-fable-5-1", reasoning: "max" },
      { model: "claude-opus-5-5", reasoning: "max" },
      { model: "kimi-k3.1-pro", reasoning: "max" },
    ]);
    expect(omoRoleInfo("category", "writing", "5.1.164")?.officialChain).toEqual([
      { model: "gemini-4-argon", reasoning: "low" },
      { model: "claude-opus-5-5", reasoning: "low" },
      { model: "claude-opus-4-6", reasoning: "max" },
    ]);
  });
});

describe("canonicalOmoCategoryAssignments", () => {
  it("lists the legacy deep category names", () => {
    expect(OMO_LEGACY_CATEGORY_NAMES).toEqual(["deep-low", "deep-high"]);
  });

  it("keeps an existing deep key and drops the legacy keys", () => {
    expect(
      canonicalOmoCategoryAssignments({
        "deep-low": "cox/low",
        deep: "cox/deep",
        "deep-high": "cox/high",
        quick: "cox/quick",
      }),
    ).toEqual({ deep: "cox/deep", quick: "cox/quick" });
  });

  it("moves the first legacy key in saved order onto deep", () => {
    expect(
      canonicalOmoCategoryAssignments({ "deep-high": "cox/high", "deep-low": "cox/low" }),
    ).toEqual({ deep: "cox/high" });
    expect(
      canonicalOmoCategoryAssignments({ "deep-low": "cox/low", "deep-high": "cox/high" }),
    ).toEqual({ deep: "cox/low" });
    expect(canonicalOmoCategoryAssignments({ "deep-high": ["cox/high"], quick: [] })).toEqual({
      deep: ["cox/high"],
      quick: [],
    });
  });

  it("returns other keys unchanged when no deep key is present", () => {
    expect(canonicalOmoCategoryAssignments({ quick: "cox/quick" })).toEqual({
      quick: "cox/quick",
    });
  });

  it("maps the v5.1.168 retired category aliases for current runtimes", () => {
    expect(
      canonicalOmoCategoryAssignments(
        { artistry: "cox/a", writing: "cox/w", git: "cox/g", ultrabrain: "cox/u" },
        "5.1.180",
      ),
    ).toEqual({
      "visual-engineering": "cox/a",
      "unspecified-low": "cox/w",
      quick: "cox/g",
      deep: "cox/u",
    });
    expect(
      canonicalOmoCategoryAssignments(
        {
          deep: "cox/deep",
          ultrabrain: "cox/old",
          quick: "cox/quick",
          git: "cox/old-git",
          "visual-engineering": "cox/visual",
          artistry: "cox/old-artistry",
        },
        "5.1.180",
      ),
    ).toEqual({ deep: "cox/deep", quick: "cox/quick", "visual-engineering": "cox/visual" });
    expect(
      canonicalOmoCategoryAssignments(
        { "deep-high": "cox/high", ultrabrain: "cox/u", "deep-low": "cox/low" },
        "5.1.180",
      ),
    ).toEqual({ deep: "cox/high" });
    expect(
      canonicalOmoCategoryAssignments(
        { artistry: "cox/a", writing: "cox/w", ultrabrain: "cox/u", git: "cox/g" },
        "5.1.164",
      ),
    ).toEqual({ artistry: "cox/a", writing: "cox/w", ultrabrain: "cox/u", git: "cox/g" });
  });
});

describe("canonicalOmoCategoryRoleSettings", () => {
  it("chooses current category names across models, reasoning and fallbacks as one role", () => {
    expect(
      canonicalOmoCategoryRoleSettings(
        {
          models: { deep: "cox/current", ultrabrain: "cox/old" },
          reasoning: { ultrabrain: "max" },
          fallbacks: { ultrabrain: ["cox/backup"] },
        },
        "5.1.180",
      ),
    ).toEqual({
      models: { deep: "cox/current" },
      reasoning: {},
      fallbacks: {},
    });
  });

  it("suppresses aliases across fields when only another field names the current role", () => {
    expect(
      canonicalOmoCategoryRoleSettings(
        {
          models: { ultrabrain: "cox/old", quick: "cox/quick" },
          reasoning: { deep: "max" },
          fallbacks: { "deep-low": ["cox/backup"] },
        },
        "5.1.180",
      ),
    ).toEqual({
      models: { quick: "cox/quick" },
      reasoning: { deep: "max" },
      fallbacks: {},
    });
  });

  it("folds aliases across fields when the current role is absent everywhere", () => {
    expect(
      canonicalOmoCategoryRoleSettings(
        {
          models: { ultrabrain: "cox/old" },
          reasoning: { "deep-high": "max" },
          fallbacks: { "deep-low": ["cox/backup"] },
        },
        "5.1.180",
      ),
    ).toEqual({
      models: { deep: "cox/old" },
      reasoning: { deep: "max" },
      fallbacks: { deep: ["cox/backup"] },
    });
  });
});
