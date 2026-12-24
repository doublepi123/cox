import { describe, expect, it } from "vite-plus/test";
import { PiRpcError, PiRpcTimeoutError } from "@t3tools/provider-pi/server";
import * as Schema from "effect/Schema";
import { OmoSettings } from "../settings.ts";
import { omoModelRoutingRows, omoProbeFailureMessage } from "./status.ts";
import { configuredOmoRoutingRows } from "./routing.ts";
import { omoProfileModelName } from "./statusModels.ts";

const settings = Schema.decodeSync(OmoSettings);

it("names the model an OMO profile resolves to in the bound inventory", () => {
  const managed = settings({
    modelProfile: "daily-normal",
    modelServiceManaged: true,
    customModels: [
      { slug: "cox/cox-ms-opus", name: "Claude Opus 5.6" },
      { slug: "cox/cox-ms-glm" },
    ],
    modelServiceUpstreamIds: { "cox/cox-ms-opus": "claude-opus-5-6", "cox/cox-ms-glm": "glm-5.3" },
  });
  const opus = {
    provider: "cox",
    id: "cox-ms-opus",
    name: "Claude Opus 5.6 · Anthropic",
    reasoning: true,
  };
  const glm = { provider: "cox", id: "cox-ms-glm", name: "GLM-5.3", reasoning: true };
  expect(omoProfileModelName(managed, [glm, opus])).toBe("Daily · Normal → Claude Opus 5.6");
  expect(omoProfileModelName(managed, [glm])).toBe("Daily · Normal → no matching model");
  expect(omoProfileModelName(managed, undefined)).toBe("OMO profile: Daily · Normal");
  expect(omoProfileModelName(settings({}), [opus])).toBe("OMO default");
});

it("reads versioned OMO routing rows without turning RPC errors into assignments", () => {
  const rows = [
    {
      kind: "agent",
      name: "explore",
      effective: "cox/local-fixture",
      source: "override",
      variant: "low",
    },
    {
      kind: "category",
      name: "quick",
      effective: "openai/gpt-5-mini",
      source: "provider-fallback",
    },
    { kind: "category", name: "deep", effective: null, source: "unresolved" },
  ];
  expect(omoModelRoutingRows({ schemaVersion: 1, rows })).toEqual(rows);
  expect(
    omoModelRoutingRows({ kind: "error", code: "config_invalid", message: "invalid" }),
  ).toBeUndefined();
});

it("falls back to the configured role routing for the detected runtime version", () => {
  const configured = settings({
    provider: "cox",
    model: "main",
    categoryModels: { ultrabrain: "cox/u" },
  });
  const current = configuredOmoRoutingRows(configured, "5.1.180");
  expect(current.filter((row) => row.kind === "agent").map((row) => row.name)).toEqual([
    "explore",
    "plan-consultant",
    "plan-reviewer",
  ]);
  expect(current.filter((row) => row.kind === "category").map((row) => row.name)).toEqual([
    "visual-engineering",
    "architect",
    "deep",
    "quick",
    "unspecified-low",
    "unspecified-high",
  ]);
  expect(current.find((row) => row.kind === "category" && row.name === "deep")).toMatchObject({
    effective: "cox/u",
    source: "override",
  });
  const previous = configuredOmoRoutingRows(configured, "5.1.164");
  expect(previous.filter((row) => row.kind === "agent").map((row) => row.name)).toContain(
    "librarian",
  );
  expect(
    previous.find((row) => row.kind === "category" && row.name === "ultrabrain"),
  ).toMatchObject({ effective: "cox/u", source: "override" });
});

describe("OMO status probe failures", () => {
  it("keeps the startup detail reported by OMO Native", () => {
    expect(
      omoProbeFailureMessage(
        new PiRpcError({
          operation: "startup",
          detail: "The Cox OMO Native extension did not initialize. Native task: unregistered.",
        }),
      ),
    ).toBe(
      "Cox could not start OMO Native: The Cox OMO Native extension did not initialize. Native task: unregistered.",
    );
  });

  it("names the request that timed out", () => {
    const timeout = new PiRpcTimeoutError({ operation: "get_protocol_info", timeoutMs: 30_000 });
    const expected = "Cox could not start OMO Native: get_protocol_info timed out after 30000ms.";
    expect(omoProbeFailureMessage(timeout)).toBe(expected);
    expect(omoProbeFailureMessage(new PiRpcError({ operation: "startup", cause: timeout }))).toBe(
      expected,
    );
  });

  it("bounds long details and falls back when there is none", () => {
    expect(
      omoProbeFailureMessage(new PiRpcError({ operation: "startup", detail: "x".repeat(900) })),
    ).toHaveLength("Cox could not start OMO Native: .".length + 500);
    for (const error of [new PiRpcError({ operation: "startup" }), new Error("spawn ENOENT")])
      expect(omoProbeFailureMessage(error)).toBe(
        "Cox could not start OMO Native. Check the installation and model configuration.",
      );
  });
});
