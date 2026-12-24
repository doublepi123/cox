import { describe, expect, it } from "vite-plus/test";

import {
  OMP_OFFICIAL_ROLE_CHAINS,
  OMP_ROLE_CHAIN_ALIASES,
  ompOfficialRoleChain,
  recommendOmpRoleModel,
  recommendOmpRoleModels,
  type OmpCatalogModel,
} from "./ompRoles.ts";

describe("OMP official role chains", () => {
  it("pins the 19.8.12 role chains", () => {
    expect(OMP_OFFICIAL_ROLE_CHAINS).toEqual({
      smol: [
        "stencil/deepseek/deepseek-v4.1-flash",
        "claude-haiku-5-5",
        "claude-haiku-5.5",
        "haiku-5-5",
        "haiku-5.5",
        "gemini-3.8-flash",
        "gemini-3-8-flash",
        "gemini-3.7-flash",
        "gemini-3-7-flash",
        "gemini-3.6-flash",
        "gemini-3-6-flash",
        "gemini-3.5-flash",
        "gemini-3-5-flash",
        "openai-codex/gpt-5.3-codex-spark",
        "openai-codex/gpt-6-luna",
        "gpt-6-luna",
        "gpt-5.3-codex-spark",
        "5.3-spark",
        "spark",
        "zai/glm-5.3-flash",
        "glm-5.3-flash",
        "gemini-3.5-flash-lite",
        "gemini-3-5-flash-lite",
        "flash-lite",
        "cerebras/gpt-oss-120b",
        "gpt-oss-120b",
        "oss-120b",
        "cerebras/zai-glm-4.7",
        "cerebras/zai-glm-4.6",
        "claude-haiku-4-5",
        "claude-haiku-4.5",
        "haiku-4-5",
        "haiku-4.5",
        "haiku",
        "openai-codex/gpt-5.6-luna",
        "gpt-5.6-luna",
        "-mini",
        "google-ai-ultra/gemini-3.5-flash-lite",
      ],
      slow: [
        "stencil/openai/gpt-6.3-astra",
        "openai-codex/gpt-6.3-astra",
        "openai-codex/gpt-6.2-sol",
        "gpt-6.2-sol",
        "anthropic/claude-opus-5-6",
        "claude-opus-5-6",
        "claude-opus-5.6",
        "opus-5-6",
        "opus-5.6",
        "anthropic/claude-fable-5-2",
        "claude-fable-5-2",
        "claude-fable-5.2",
        "fable-5.2",
        "fable-5-2",
        "anthropic/claude-fable-5-1",
        "claude-fable-5-1",
        "claude-fable-5.1",
        "fable-5.1",
        "fable-5-1",
        "anthropic/claude-fable-5",
        "claude-fable-5",
        "fable-5",
        "kimi-code/k3.1-pro",
        "kimi-k3.1-pro",
        "moonshotai/kimi-k3.1-pro",
        "kimi-code/k3",
        "kimi-k3",
        "moonshotai/kimi-k3",
        "k3",
        "zai/glm-5.4",
        "glm-5.4",
        "zai/glm-5.3",
        "glm-5.3",
        "anthropic/claude-opus-5-5",
        "claude-opus-5-5",
        "opus-5-5",
        "anthropic/claude-opus-5",
        "claude-opus-5",
        "opus-5",
        "gpt-5.6-sol",
        "gpt-5.5",
        "claude-opus-4-8",
        "claude-opus-4.8",
        "opus-4-8",
        "opus-4.8",
      ],
      advisor: [
        "stencil/openai/gpt-6.3-astra",
        "openai-codex/gpt-6.3-astra",
        "openai-codex/gpt-6.2-sol",
        "gpt-6.2-sol",
        "anthropic/claude-fable-5-2",
        "claude-fable-5-2",
        "claude-fable-5.2",
        "fable-5.2",
        "fable-5-2",
      ],
      image: [
        "openai/gpt-image-2",
        "openai-codex/gpt-image-2",
        "xai/grok-imagine-image",
        "xai-oauth/grok-imagine-image",
        "openrouter/google/gemini-nano-banana-3",
        "google/gemini-nano-banana-3",
        "deepinfra/black-forest-labs/FLUX-2-pro",
        "antigravity-cli/gemini-nano-banana-3",
        "stencil/xai/grok-imagine-image-2.0",
      ],
      web: [
        "web/parallel",
        "web/hosted",
        "web/exa",
        "web/firecrawl",
        "web/searxng",
        "web/startpage",
        "web/duckduckgo",
        "web/ecosia",
        "web/google",
        "web/mojeek",
        "web/public",
      ],
      judge: [
        "stencil/jev-1.16.0",
        "typesafe/jev-1.14.0",
        "opencode-go/jev-1.13-free",
        "opencode-zen/jev-1.13-free",
        "openrouter/typesafe/jev-1.16",
        "opencode-zen/jev-1.14",
        "@tiny",
        "@smol",
        "@default",
      ],
    });
  });

  it("pins the role aliases", () => {
    expect(OMP_ROLE_CHAIN_ALIASES).toEqual({
      advisor: "slow",
      tiny: "smol",
      memory: "smol",
      widget: "smol",
    });
  });

  it("follows aliases and returns undefined for roles without a chain", () => {
    expect(ompOfficialRoleChain("advisor")).toEqual([
      ...new Set([...OMP_OFFICIAL_ROLE_CHAINS.advisor, ...OMP_OFFICIAL_ROLE_CHAINS.slow]),
    ]);
    expect(ompOfficialRoleChain("tiny")).toBe(OMP_OFFICIAL_ROLE_CHAINS.smol);
    expect(ompOfficialRoleChain("memory")).toBe(OMP_OFFICIAL_ROLE_CHAINS.smol);
    expect(ompOfficialRoleChain("widget")).toBe(OMP_OFFICIAL_ROLE_CHAINS.smol);
    expect(ompOfficialRoleChain("smol")).toBe(OMP_OFFICIAL_ROLE_CHAINS.smol);
    expect(ompOfficialRoleChain("speech")).toBeUndefined();
    expect(ompOfficialRoleChain("dictation")).toBeUndefined();
    expect(ompOfficialRoleChain("unknown")).toBeUndefined();
  });
});

describe("recommendOmpRoleModel", () => {
  it("matches a bare exact id case-insensitively", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-haiku", provider: "cox", modelId: "Claude-Haiku-5-5" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-haiku",
      matchedPattern: "claude-haiku-5-5",
    });
  });

  it("matches bound cox models through the model id part of a provider-qualified pattern", () => {
    expect(
      recommendOmpRoleModel("slow", [
        { slug: "cox/cox-ms-fable", provider: "cox", modelId: "claude-fable-5-2" },
      ]),
    ).toEqual({
      role: "slow",
      selector: "cox/cox-ms-fable",
      matchedPattern: "anthropic/claude-fable-5-2",
    });
  });

  it("matches a bound cox model id across dotted and dashed revision spellings", () => {
    expect(
      recommendOmpRoleModel("slow", [
        { slug: "cox/cox-ms-fable", provider: "cox", modelId: "claude-fable-5.2" },
      ]),
    ).toEqual({
      role: "slow",
      selector: "cox/cox-ms-fable",
      matchedPattern: "anthropic/claude-fable-5-2",
    });
  });

  it("matches a bound cox upstream id that keeps a nested namespace", () => {
    expect(
      recommendOmpRoleModel("slow", [
        {
          slug: "cox/cox-ms-astra",
          provider: "cox",
          modelId: "openai/gpt-6.3-astra",
        },
      ]),
    ).toEqual({
      role: "slow",
      selector: "cox/cox-ms-astra",
      matchedPattern: "stencil/openai/gpt-6.3-astra",
    });
  });

  it("matches a bound cox model by the final segment of a nested provider-qualified pattern", () => {
    const catalog: ReadonlyArray<OmpCatalogModel> = [
      { slug: "cox/gpt-6.1-terra", provider: "cox", modelId: "gpt-6.1-terra" },
      { slug: "cox/gpt-6.2-sol", provider: "cox", modelId: "gpt-6.2-sol" },
      { slug: "cox/kimi-k3.1-pro", provider: "cox", modelId: "kimi-k3.1-pro" },
      { slug: "cox/gpt-6-luna", provider: "cox", modelId: "gpt-6-luna" },
      { slug: "cox/gpt-6.3-astra", provider: "cox", modelId: "gpt-6.3-astra" },
    ];
    expect(recommendOmpRoleModel("slow", catalog)).toEqual({
      role: "slow",
      selector: "cox/gpt-6.3-astra",
      matchedPattern: "stencil/openai/gpt-6.3-astra",
    });
    expect(recommendOmpRoleModel("smol", catalog)).toEqual({
      role: "smol",
      selector: "cox/gpt-6-luna",
      matchedPattern: "openai-codex/gpt-6-luna",
    });
  });

  it("prefers a full-remainder match over a final-segment match on bound models", () => {
    expect(
      recommendOmpRoleModel("slow", [
        { slug: "cox/cox-ms-tail", provider: "cox", modelId: "gpt-6.3-astra" },
        { slug: "cox/cox-ms-full", provider: "cox", modelId: "openai/gpt-6.3-astra" },
      ]),
    ).toEqual({
      role: "slow",
      selector: "cox/cox-ms-full",
      matchedPattern: "stencil/openai/gpt-6.3-astra",
    });
  });

  it("does not apply the final-segment fallback to standalone models", () => {
    expect(
      recommendOmpRoleModel("slow", [
        {
          slug: "stencil/gpt-6.3-astra",
          provider: "stencil",
          modelId: "gpt-6.3-astra",
        },
      ]),
    ).toBeUndefined();
  });

  it("requires the provider to match on standalone models", () => {
    expect(
      recommendOmpRoleModel("image", [
        {
          slug: "openrouter/gpt-image-2",
          provider: "openrouter",
          modelId: "gpt-image-2",
          kind: "image",
        },
      ]),
    ).toBeUndefined();
    expect(
      recommendOmpRoleModel("image", [
        {
          slug: "anthropic/claude-fable-5-2",
          provider: "anthropic",
          modelId: "claude-fable-5-2",
          kind: "image",
        },
      ]),
    ).toBeUndefined();
  });

  it("matches a standalone provider-qualified selector", () => {
    expect(
      recommendOmpRoleModel("image", [
        { slug: "openai/gpt-image-2", provider: "openai", modelId: "gpt-image-2", kind: "image" },
      ]),
    ).toEqual({
      role: "image",
      selector: "openai/gpt-image-2",
      matchedPattern: "openai/gpt-image-2",
    });
    expect(
      recommendOmpRoleModel("image", [
        {
          slug: "stencil/xai/grok-imagine-image-2.0",
          provider: "stencil",
          modelId: "xai/grok-imagine-image-2.0",
          kind: "image",
        },
      ]),
    ).toEqual({
      role: "image",
      selector: "stencil/xai/grok-imagine-image-2.0",
      matchedPattern: "stencil/xai/grok-imagine-image-2.0",
    });
  });

  it("matches partial fragments such as -mini, spark and haiku", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-mini", provider: "cox", modelId: "foo-mini" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-mini",
      matchedPattern: "-mini",
    });
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-spark", provider: "cox", modelId: "my-spark-model" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-spark",
      matchedPattern: "spark",
    });
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-haiku-custom", provider: "cox", modelId: "claude-haiku-custom" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-haiku-custom",
      matchedPattern: "haiku",
    });
  });

  it("prefers an earlier chain entry even when a later entry matches exactly", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-haiku", provider: "cox", modelId: "claude-haiku-4-5" },
        { slug: "cox/cox-ms-flash-lite", provider: "cox", modelId: "gemini-flash-lite-x" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-flash-lite",
      matchedPattern: "flash-lite",
    });
  });

  it("prefers alias ids over dated ids and the newest dated id among partial matches", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-dated", provider: "cox", modelId: "haiku-20250101" },
        { slug: "cox/cox-ms-alias", provider: "cox", modelId: "haiku-custom" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-alias",
      matchedPattern: "haiku",
    });
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-old", provider: "cox", modelId: "haiku-20250101" },
        { slug: "cox/cox-ms-new", provider: "cox", modelId: "haiku-20260101" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-new",
      matchedPattern: "haiku",
    });
  });

  it("prefers a higher-priority provider among ambiguous partial matches", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "openrouter/haiku", provider: "openrouter", modelId: "claude-haiku-relay" },
        { slug: "anthropic/haiku", provider: "anthropic", modelId: "claude-haiku-native" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "anthropic/haiku",
      matchedPattern: "haiku",
    });
  });

  it("resolves alias roles through their target chain", () => {
    const catalog: ReadonlyArray<OmpCatalogModel> = [
      { slug: "cox/cox-ms-fable", provider: "cox", modelId: "claude-fable-5-2" },
      { slug: "cox/cox-ms-haiku", provider: "cox", modelId: "claude-haiku-5-5" },
    ];
    expect(recommendOmpRoleModel("advisor", catalog)).toEqual({
      role: "advisor",
      selector: "cox/cox-ms-fable",
      matchedPattern: "anthropic/claude-fable-5-2",
      via: "slow",
    });
    expect(recommendOmpRoleModel("tiny", catalog)).toEqual({
      role: "tiny",
      selector: "cox/cox-ms-haiku",
      matchedPattern: "claude-haiku-5-5",
      via: "smol",
    });
    expect(recommendOmpRoleModel("memory", catalog)).toEqual({
      role: "memory",
      selector: "cox/cox-ms-haiku",
      matchedPattern: "claude-haiku-5-5",
      via: "smol",
    });
    expect(recommendOmpRoleModel("widget", catalog)).toEqual({
      role: "widget",
      selector: "cox/cox-ms-haiku",
      matchedPattern: "claude-haiku-5-5",
      via: "smol",
    });
  });

  it("tries the advisor chain before the slow chain", () => {
    const catalog: ReadonlyArray<OmpCatalogModel> = [
      { slug: "cox/cox-ms-opus", provider: "cox", modelId: "claude-opus-5-6" },
      { slug: "cox/cox-ms-fable", provider: "cox", modelId: "claude-fable-5-2" },
    ];
    expect(recommendOmpRoleModel("slow", catalog)).toEqual({
      role: "slow",
      selector: "cox/cox-ms-opus",
      matchedPattern: "anthropic/claude-opus-5-6",
    });
    expect(recommendOmpRoleModel("advisor", catalog)).toEqual({
      role: "advisor",
      selector: "cox/cox-ms-fable",
      matchedPattern: "anthropic/claude-fable-5-2",
      via: "slow",
    });
  });

  it("prefers the 19.8.12 smol GPT-6 Luna and Gemini 3.5 Flash-Lite entries", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-mini", provider: "cox", modelId: "gpt-5.4-mini" },
        { slug: "cox/cox-ms-luna", provider: "cox", modelId: "gpt-6-luna" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-luna",
      matchedPattern: "openai-codex/gpt-6-luna",
    });
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-old-lite", provider: "cox", modelId: "gemini-3.1-flash-lite" },
        { slug: "cox/cox-ms-new-lite", provider: "cox", modelId: "gemini-3.5-flash-lite" },
      ]),
    ).toEqual({
      role: "smol",
      selector: "cox/cox-ms-new-lite",
      matchedPattern: "gemini-3.5-flash",
    });
  });

  it("resolves judge role references and falls back to @default", () => {
    expect(
      recommendOmpRoleModel("judge", [
        { slug: "cox/cox-ms-haiku", provider: "cox", modelId: "claude-haiku-5-5" },
      ]),
    ).toEqual({
      role: "judge",
      selector: "@tiny",
      matchedPattern: "@tiny",
      via: "smol",
    });
    expect(recommendOmpRoleModel("judge", [])).toEqual({
      role: "judge",
      selector: "@default",
      matchedPattern: "@default",
      via: "default",
    });
  });

  it("filters the catalog by the role's accepted model kind", () => {
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-haiku", provider: "cox", modelId: "claude-haiku-5-5", kind: "image" },
      ]),
    ).toBeUndefined();
    expect(
      recommendOmpRoleModel("image", [
        { slug: "cox/cox-ms-image", provider: "cox", modelId: "gpt-image-2", kind: "image" },
      ]),
    ).toEqual({
      role: "image",
      selector: "cox/cox-ms-image",
      matchedPattern: "openai/gpt-image-2",
    });
    expect(
      recommendOmpRoleModel("image", [
        { slug: "cox/cox-ms-chat", provider: "cox", modelId: "gpt-image-2", kind: "chat" },
      ]),
    ).toBeUndefined();
    expect(
      recommendOmpRoleModel("web", [
        { slug: "cox/cox-ms-parallel", provider: "cox", modelId: "parallel", kind: "search" },
      ]),
    ).toEqual({
      role: "web",
      selector: "cox/cox-ms-parallel",
      matchedPattern: "web/parallel",
    });
    expect(
      recommendOmpRoleModel("web", [
        { slug: "cox/cox-ms-parallel", provider: "cox", modelId: "parallel", kind: "chat" },
      ]),
    ).toBeUndefined();
  });

  it("returns undefined when nothing matches", () => {
    expect(recommendOmpRoleModel("smol", [])).toBeUndefined();
    expect(
      recommendOmpRoleModel("smol", [
        { slug: "cox/cox-ms-unrelated", provider: "cox", modelId: "totally-unrelated" },
      ]),
    ).toBeUndefined();
    expect(recommendOmpRoleModel("speech", [])).toBeUndefined();
  });

  it("recommends for every role with a chain", () => {
    expect(
      recommendOmpRoleModels([
        { slug: "cox/cox-ms-haiku", provider: "cox", modelId: "claude-haiku-5-5" },
        { slug: "cox/cox-ms-fable", provider: "cox", modelId: "claude-fable-5-2" },
      ]),
    ).toEqual({
      smol: {
        role: "smol",
        selector: "cox/cox-ms-haiku",
        matchedPattern: "claude-haiku-5-5",
      },
      slow: {
        role: "slow",
        selector: "cox/cox-ms-fable",
        matchedPattern: "anthropic/claude-fable-5-2",
      },
      judge: {
        role: "judge",
        selector: "@tiny",
        matchedPattern: "@tiny",
        via: "smol",
      },
      advisor: {
        role: "advisor",
        selector: "cox/cox-ms-fable",
        matchedPattern: "anthropic/claude-fable-5-2",
        via: "slow",
      },
      tiny: {
        role: "tiny",
        selector: "cox/cox-ms-haiku",
        matchedPattern: "claude-haiku-5-5",
        via: "smol",
      },
      memory: {
        role: "memory",
        selector: "cox/cox-ms-haiku",
        matchedPattern: "claude-haiku-5-5",
        via: "smol",
      },
      widget: {
        role: "widget",
        selector: "cox/cox-ms-haiku",
        matchedPattern: "claude-haiku-5-5",
        via: "smol",
      },
    });
  });
});
