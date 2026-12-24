import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  createWorkflowDraft,
  formatWorkflowJson,
  parseWorkflowJson,
  prefillWorkflowInput,
  workflowDraftPayload,
  workflowDraftToFields,
  workflowDraftToJson,
  workflowFieldsOf,
  workflowFormFromInput,
  workflowFormFromJson,
  workflowFormPayload,
  type WorkflowFieldProblem,
} from "./WorkflowFields";

const schema = (): Schema.Json => ({
  type: "object",
  properties: {
    name: { type: "string", title: "Release name" },
    dryRun: { type: "boolean", default: true },
    mode: { type: "string", enum: ["fast", "safe"] },
    count: { type: "integer", minimum: 1 },
    tags: { type: "array", items: { type: "string" } },
    note: { type: "string" },
    config: {
      type: "object",
      properties: { label: { type: "string" } },
      required: ["label"],
    },
  },
  required: ["name", "mode"],
});

const problem = (problems: readonly WorkflowFieldProblem[], path: readonly (string | number)[]) =>
  problems.find((entry) => JSON.stringify(entry.path) === JSON.stringify(path));

describe("workflowFieldsOf", () => {
  it("reads simple, enum, number, array, object and default fields", () => {
    const model = workflowFieldsOf(schema());
    expect(model).not.toBeNull();
    const fields = model!.fields;
    expect(fields.map((field) => [field.key, field.kind, field.required])).toEqual([
      ["name", "text", true],
      ["dryRun", "boolean", false],
      ["mode", "enum", true],
      ["count", "number", false],
      ["tags", "array", false],
      ["note", "text", false],
      ["config", "object", false],
    ]);
    const dryRun = fields.find((field) => field.key === "dryRun");
    expect(dryRun?.defaultValue).toBe(true);
    const mode = fields.find((field) => field.key === "mode");
    expect(mode?.kind === "enum" ? mode.values : null).toEqual(["fast", "safe"]);
    const count = fields.find((field) => field.key === "count");
    expect(count?.kind === "number" ? [count.integer, count.minimum] : null).toEqual([true, 1]);
    const tags = fields.find((field) => field.key === "tags");
    expect(tags?.kind === "array" ? tags.item.kind : null).toBe("text");
    const config = fields.find((field) => field.key === "config");
    expect(
      config?.kind === "object" ? config.fields.map((field) => [field.key, field.required]) : null,
    ).toEqual([["label", true]]);
  });

  it("resolves local definitions and the Effect number union", () => {
    const withRefs: Schema.Json = {
      type: "object",
      $defs: { Choice: { type: "string", enum: ["a", "b"] } },
      properties: {
        choice: { $ref: "#/$defs/Choice" },
        amount: {
          anyOf: [{ type: "number" }, { type: "string", enum: ["Infinity", "-Infinity", "NaN"] }],
        },
      },
      required: ["choice"],
    };
    const model = workflowFieldsOf(withRefs);
    expect(model?.fields.map((field) => field.kind)).toEqual(["enum", "number"]);
    const first = model?.fields[0];
    expect(first?.kind === "enum" ? first.values : null).toEqual(["a", "b"]);
  });

  it("falls back to JSON for complex or non-object schemas", () => {
    expect(workflowFieldsOf({ type: "string" })).toBeNull();
    expect(
      workflowFieldsOf({
        type: "object",
        properties: { value: { anyOf: [{ type: "object" }, { type: "string" }] } },
      }),
    ).toBeNull();
    expect(
      workflowFieldsOf({
        type: "object",
        properties: { value: { type: ["string", "null"] } },
      }),
    ).toBeNull();
  });
});

describe("workflow forms", () => {
  it("prefills allowed inputs, filters removed fields and applies defaults", () => {
    const model = workflowFieldsOf(schema())!;
    const form = workflowFormFromInput(model, {
      name: "v1.4",
      mode: "fast",
      dryRun: false,
      count: "two",
      tags: ["a", 2, "b"],
      note: 4,
      removed: "old",
      config: { label: "L", extra: true },
    });
    expect(form).toEqual({
      name: "v1.4",
      mode: "fast",
      dryRun: false,
      tags: ["a", "b"],
      config: { label: "L" },
    });
  });

  it("applies schema defaults and required empty values when nothing was given", () => {
    const model = workflowFieldsOf(schema())!;
    expect(workflowFormFromInput(model, undefined)).toEqual({ name: "", dryRun: true });
  });

  it("builds typed payload values and reports local and schema problems", () => {
    const model = workflowFieldsOf(schema())!;
    const valid = workflowFormPayload(model, {
      name: "v1",
      dryRun: false,
      mode: "fast",
      count: "3",
      tags: ["a", "b"],
      config: { label: "L" },
    });
    expect(valid.problems).toEqual([]);
    expect(valid.value).toEqual({
      name: "v1",
      dryRun: false,
      mode: "fast",
      count: 3,
      tags: ["a", "b"],
      config: { label: "L" },
    });

    const invalid = workflowFormPayload(model, {
      name: "v1",
      mode: "slow",
      count: "1.5",
      tags: ["ok", 3],
    });
    expect(problem(invalid.problems, ["mode"])?.message).toBe("Choose one of the allowed values.");
    expect(problem(invalid.problems, ["count"])?.message).toBe("Enter a whole number.");
    expect(problem(invalid.problems, ["tags", 1])?.message).toBe("Enter text.");

    const checked = workflowDraftPayload(schema(), {
      mode: "fields",
      form: { name: "v1", mode: "fast", count: "0" },
      json: "{}",
    });
    expect(problem(checked.problems, ["count"])).toBeDefined();
    expect(checked.value).toEqual({ name: "v1", mode: "fast", count: 0 });

    const missing = workflowDraftPayload(schema(), {
      mode: "fields",
      form: { dryRun: true },
      json: "{}",
    });
    expect(problem(missing.problems, ["name"])?.message).toBe("This field is required.");
    expect(problem(missing.problems, ["mode"])?.message).toBe("This field is required.");
  });

  it("accepts typed numbers and omits cleared optional fields", () => {
    const model = workflowFieldsOf(schema())!;
    const typed = workflowFormPayload(model, { name: "v1", mode: "fast", count: 2 });
    expect(typed.problems).toEqual([]);
    expect(typed.value).toEqual({ name: "v1", mode: "fast", count: 2 });
    const cleared = workflowFormPayload(model, { name: "v1", mode: "fast", count: "" });
    expect(cleared.problems).toEqual([]);
    expect(cleared.value).toEqual({ name: "v1", mode: "fast" });
  });

  it("round-trips valid JSON and JSON that matches the fields", () => {
    const value = { name: "v1", mode: "fast", dryRun: true, count: 2, tags: ["a"] };
    const draft = createWorkflowDraft(schema(), value);
    expect(draft.mode).toBe("fields");
    const toJson = workflowDraftToJson(schema(), draft);
    expect("draft" in toJson).toBe(true);
    if (!("draft" in toJson)) return;
    expect(JSON.parse(toJson.draft.json)).toEqual(value);
    const parsed = parseWorkflowJson(toJson.draft.json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const model = workflowFieldsOf(schema())!;
    expect(workflowFormFromJson(model, parsed.value)).toEqual({
      name: "v1",
      mode: "fast",
      dryRun: true,
      count: "2",
      tags: ["a"],
    });
    expect(workflowDraftToFields(schema(), toJson.draft)).toMatchObject({
      draft: { mode: "fields" },
    });
  });

  it("uses JSON fallback for complex schemas and reports parse and validation errors", () => {
    const complex: Schema.Json = {
      type: "object",
      properties: { value: { anyOf: [{ type: "object" }, { type: "string" }] } },
      required: ["value"],
    };
    expect(workflowFieldsOf(complex)).toBeNull();
    const draft = createWorkflowDraft(complex, { value: "kept", removed: true });
    expect(draft.mode).toBe("json");
    expect(JSON.parse(draft.json)).toEqual({ value: "kept" });

    const badJson = workflowDraftPayload(complex, {
      mode: "json",
      form: {},
      json: "{",
    });
    expect(badJson.problems[0]?.message.startsWith("Enter valid JSON.")).toBe(true);

    const badSchema = workflowDraftPayload(schema(), {
      mode: "json",
      form: {},
      json: JSON.stringify({ name: "v1", mode: "fast", count: "three" }),
    });
    expect(problem(badSchema.problems, ["count"])?.message).toBe("Enter a number.");
  });

  it("refuses to switch to fields when JSON has values fields cannot show", () => {
    const withExtra = workflowDraftToFields(schema(), {
      mode: "json",
      form: {},
      json: JSON.stringify({ name: "v1", mode: "fast", extra: true }),
    });
    expect("error" in withExtra ? withExtra.error : null).toBe(
      "This JSON cannot be shown as fields. Keep editing it as JSON.",
    );
    const wrongType = workflowDraftToFields(schema(), {
      mode: "json",
      form: {},
      json: JSON.stringify({ name: "v1", mode: "fast", count: "2" }),
    });
    expect("error" in wrongType).toBe(true);
    const badJson = workflowDraftToFields(schema(), {
      mode: "json",
      form: {},
      json: "{",
    });
    expect("error" in badJson && badJson.error.startsWith("Enter valid JSON.")).toBe(true);
  });

  it("keeps prefill values allowed by the schema and formats JSON", () => {
    expect(prefillWorkflowInput(schema(), { name: "v1", removed: true })).toEqual({
      name: "v1",
      dryRun: true,
    });
    expect(prefillWorkflowInput(schema(), undefined)).toEqual({ dryRun: true });
    expect(parseWorkflowJson(formatWorkflowJson({ a: [1, true, null] }))).toEqual({
      ok: true,
      value: { a: [1, true, null] },
    });
  });
});

describe("Effect-emitted workflow schemas", () => {
  const emptySchema = (): Schema.Json => ({ not: { type: "null" }, $defs: {} });

  const optionalSchema = (): Schema.Json => ({
    type: "object",
    properties: {
      n: { anyOf: [{ type: "number" }, { type: "null" }] },
      flag: { anyOf: [{ type: "boolean" }, { type: "null" }] },
      text: { anyOf: [{ type: "string" }, { type: "null" }] },
      mode: {
        anyOf: [{ type: "string", enum: ["fast", "safe"] }, { type: "null" }],
        default: "safe",
      },
    },
    additionalProperties: true,
    $defs: {},
  });

  it("shows the emitted empty object as zero fields with a {} default and keeps JSON for primitive data", () => {
    expect(workflowFieldsOf(emptySchema())?.fields).toEqual([]);
    const draft = createWorkflowDraft(emptySchema());
    expect(draft).toEqual({ mode: "fields", form: {}, json: "{}" });
    expect(workflowDraftPayload(emptySchema(), draft)).toEqual({ value: {}, problems: [] });

    const primitive = createWorkflowDraft(emptySchema(), 42);
    expect(primitive.mode).toBe("json");
    expect(JSON.parse(primitive.json)).toBe(42);
    expect(workflowDraftPayload(emptySchema(), primitive)).toEqual({ value: 42, problems: [] });

    const unexpected = createWorkflowDraft(emptySchema(), { unexpected: true });
    expect(unexpected.mode).toBe("json");
    expect(JSON.parse(unexpected.json)).toEqual({ unexpected: true });
    expect(workflowDraftToFields(emptySchema(), { mode: "json", form: {}, json: "42" })).toEqual({
      error: "This JSON cannot be shown as fields. Keep editing it as JSON.",
    });
  });

  it("allows emitted optional fields in the form and keeps explicit null and complex unions lossless", () => {
    const model = workflowFieldsOf(optionalSchema());
    expect(model?.fields.map((field) => [field.key, field.kind, field.required])).toEqual([
      ["n", "number", false],
      ["flag", "boolean", false],
      ["text", "text", false],
      ["mode", "enum", false],
    ]);
    const mode = model?.fields.find((field) => field.key === "mode");
    expect(mode?.defaultValue).toBe("safe");
    expect(mode?.kind === "enum" ? mode.values : null).toEqual(["fast", "safe"]);

    const filled = createWorkflowDraft(optionalSchema(), {
      n: 2,
      flag: true,
      text: "hi",
      mode: "fast",
    });
    expect(filled.mode).toBe("fields");
    expect(JSON.parse(filled.json)).toEqual({ n: 2, flag: true, text: "hi", mode: "fast" });
    const filledPayload = workflowDraftPayload(optionalSchema(), filled);
    expect(filledPayload).toEqual({
      value: { n: 2, flag: true, text: "hi", mode: "fast" },
      problems: [],
    });

    const defaults = createWorkflowDraft(optionalSchema());
    expect(defaults.mode).toBe("fields");
    expect(JSON.parse(defaults.json)).toEqual({ mode: "safe" });

    const explicitNull = createWorkflowDraft(optionalSchema(), { n: null, text: "hi" });
    expect(explicitNull.mode).toBe("json");
    expect(JSON.parse(explicitNull.json)).toEqual({ n: null, text: "hi", mode: "safe" });
    expect(workflowDraftToFields(optionalSchema(), explicitNull)).toEqual({
      error: "This JSON cannot be shown as fields. Keep editing it as JSON.",
    });
    expect(workflowDraftPayload(optionalSchema(), explicitNull)).toEqual({
      value: { n: null, text: "hi", mode: "safe" },
      problems: [],
    });

    const withUnexpected = createWorkflowDraft(optionalSchema(), {
      n: 2,
      mode: "fast",
      unexpected: "kept",
    });
    expect(withUnexpected.mode).toBe("json");
    expect(JSON.parse(withUnexpected.json)).toEqual({ n: 2, mode: "fast", unexpected: "kept" });
    expect(workflowDraftPayload(optionalSchema(), withUnexpected)).toEqual({
      value: { n: 2, mode: "fast", unexpected: "kept" },
      problems: [],
    });

    expect(
      workflowFieldsOf({
        type: "object",
        properties: {
          value: { anyOf: [{ type: "number" }, { type: "string" }, { type: "null" }] },
        },
        $defs: {},
      }),
    ).toBeNull();
  });

  it("drops removed properties before deciding to keep the simple form", () => {
    const declared: Schema.Json = {
      type: "object",
      properties: {
        name: { type: "string" },
        mode: { type: "string", enum: ["fast", "safe"] },
      },
      required: ["name", "mode"],
    };
    const draft = createWorkflowDraft(declared, {
      name: "v1",
      mode: "fast",
      removed: "drop",
    });
    expect(draft.mode).toBe("fields");
    expect(draft.form).toEqual({ name: "v1", mode: "fast" });
    expect(JSON.parse(draft.json)).toEqual({ name: "v1", mode: "fast" });
  });
});
