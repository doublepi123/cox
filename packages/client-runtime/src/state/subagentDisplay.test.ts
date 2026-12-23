import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
  subagentCardPreview,
  subagentDetailPreview,
  resolveSubagentMetadata,
} from "./subagentDisplay.ts";
import { formatSubagentEffort } from "./threadExecution.ts";

it("never falls back to a raw template heading when the task record is unavailable", () => {
  expect(formatSubagentDisplayTitle("# Target", "# Change\n1. Fix validation")).toBe(
    "Fix validation",
  );
  expect(formatSubagentDisplayTitle("# Target", "")).toBe("Subagent");
  expect(formatSubagentDisplayTitle("# Context")).toBe("Subagent");
  expect(formatSubagentDisplayTitle("Subagent: Audit cache")).toBe("Audit cache");
});

describe("subagentDetailPreview", () => {
  it("prefers progress for live work and results for settled work", () => {
    const prefix = "x".repeat(278);
    const details = { progress: "Reading files", result: "Found two\n  problems" };
    expect(subagentDetailPreview({ ...details, status: "running" })).toBe("Reading files");
    expect(subagentDetailPreview({ ...details, status: "completed" })).toBe("Found two problems");
    expect(
      subagentDetailPreview({
        status: "completed",
        result: " \n\t ",
        progress: prefix + "\n".repeat(500) + "a" + "b".repeat(10_000),
      }),
    ).toBe(prefix + " a…");
    expect(subagentDetailPreview({ status: "running", progress: prefix + "xx\n\t " })).toBe(
      prefix + "xx",
    );
  });

  it("preserves surrogate pairs at the preview boundary", () => {
    const prefix = "x".repeat(279);
    expect(subagentDetailPreview({ status: "running", progress: `${prefix}🙂 tail` })).toBe(
      `${prefix}…`,
    );
    expect(subagentDetailPreview({ status: "completed", result: "  hello\nworld  " })).toBe(
      "hello world",
    );
    expect(subagentDetailPreview({ status: "pending" })).toBeNull();
  });

  it("cuts long previews without splitting a grapheme", () => {
    const preview = (prefix: string, grapheme: string) =>
      subagentDetailPreview({
        status: "running",
        progress: `${prefix}${grapheme}${"x".repeat(9)}`,
      });
    expect(preview("a".repeat(278), "🇺🇸")).toBe(`${"a".repeat(278)}…`);
    expect(preview("a".repeat(276), "👩‍💻")).toBe(`${"a".repeat(276)}…`);
    expect(preview("a".repeat(279), "e\u0301")).toBe(`${"a".repeat(279)}…`);
  });
});

describe("subagent card text", () => {
  it("drops Markdown syntax and keeps the words", () => {
    const result =
      "Summary.\n\n## Follow-up\n**Result:** fixed *all* of `snake_case`\n- see [docs](https://a.dev)";
    const text = "Summary. Follow-up Result: fixed all of snake_case see docs";
    expect(subagentCardDetail(result)).toBe(text);
    expect(subagentCardPreview({ status: "completed", result })).toBe(text);
    expect(subagentCardPreview({ status: "running", progress: "_Reading_ files" })).toBe(
      "Reading files",
    );
  });

  it("keeps characters that are not Markdown syntax", () => {
    for (const literal of [
      "The parser treats # as a comment marker.",
      "Issue #12: 2 * 3 * 4 = 24 and a*b*c",
      "Matched src/**/*.ts and test/**/*.ts, then *.ts,*.js",
      "Renamed my_var_name in __init__.py and _private_ones",
    ]) {
      expect(subagentCardDetail(literal)).toBe(literal);
      expect(subagentCardPreview({ status: "completed", result: literal })).toBe(literal);
    }
    expect(subagentCardDetail("**Added** `__init__.py` under `src/**/*.ts`")).toBe(
      "Added __init__.py under src/**/*.ts",
    );
  });

  it("hides the placeholder a child task ends with", () => {
    const result = "Child task ended with status completed";
    expect(subagentCardDetail(result)).toBeNull();
    expect(subagentCardPreview({ status: "completed", result })).toBeNull();
  });

  it("uses the real Workpool task instead of format instructions in previews", () => {
    const prompt = `Complete assignment thoroughly:\n\n<workpool pool="audit" batch="audit-1-b1">\nYou are a worker in pool \`audit\`. Complete every item below in order.\n${"Follow the pool instructions. ".repeat(20)}\n## Item 1\n\nCheck the event delivery contract\nKeep all producer checks.\n</workpool>`;
    const preview = subagentDetailPreview({ status: "running", progress: prompt });
    expect(preview).toContain("Check the event delivery contract");
    expect(preview).not.toContain("Complete assignment");
    expect(preview).not.toContain("workpool");
    expect(preview).not.toContain("yield");
    expect(subagentDetailPreview({ status: "running", progress: "<workpool>\n" })).toBeNull();
    expect(subagentDetailPreview({ status: "completed", result: prompt })).toContain(
      "Check the event delivery contract",
    );
  });
});

describe("resolveSubagentMetadata", () => {
  it("keeps the routing slug but displays a readable Cox model without a catalog", () => {
    const model = "cox/deepseek-v4.1-flash~82538bff7a";
    expect(resolveSubagentMetadata({ model })).toMatchObject({
      modelSlug: model,
      modelLabel: "DeepSeek V4.1 Flash",
    });
    expect(resolveSubagentMetadata({ model: `cox/custom~${"a".repeat(64)}` }).modelLabel).toBe(
      "custom",
    );
    for (const slug of ["cox/custom~preview", "vendor/custom~82538bff7a"]) {
      expect(resolveSubagentMetadata({ model: slug }).modelLabel).toBe(slug);
    }
  });

  it("labels a reported ID outside the catalog by its catalog selection", () => {
    const provider = {
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini Neon",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "thought_level",
                label: "Thinking",
                type: "select" as const,
                role: "reasoning" as const,
                options: [{ id: "high", label: "High" }],
              },
            ],
          },
        },
      ],
    };
    const modelSelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    };
    const { modelLabel, modelSlug } = resolveSubagentMetadata({
      model: "gemini-4-neon-high",
      modelSelection,
      provider,
    });
    expect([modelLabel, modelSlug]).toEqual(["Neon", "gemini-4-neon"]);
    expect(formatSubagentEffort({ modelSlug, modelSelection, provider })).toBe("High");
    expect(resolveSubagentMetadata({ model: "gemini-4-neon-high", provider }).modelSlug).toBe(
      "gemini-4-neon-high",
    );
  });
});
