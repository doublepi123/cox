import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useTranslation } from "../../i18n";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

type Translate = (message: string, values?: Readonly<Record<string, string | number>>) => string;

type JsonRecord = Readonly<Record<string, unknown>>;

export type WorkflowFieldPath = readonly (string | number)[];

export interface WorkflowFieldProblem {
  readonly path: WorkflowFieldPath;
  readonly message: string;
}

interface WorkflowFieldBase {
  readonly key: string;
  readonly title: string;
  readonly description: string | null;
  readonly required: boolean;
  readonly defaultValue: unknown;
  readonly schema: JsonRecord;
}

export interface WorkflowTextField extends WorkflowFieldBase {
  readonly kind: "text";
}

export interface WorkflowNumberField extends WorkflowFieldBase {
  readonly kind: "number";
  readonly integer: boolean;
  readonly minimum: number | undefined;
  readonly maximum: number | undefined;
}

export interface WorkflowBooleanField extends WorkflowFieldBase {
  readonly kind: "boolean";
}

export interface WorkflowEnumField extends WorkflowFieldBase {
  readonly kind: "enum";
  readonly values: readonly unknown[];
}

export type WorkflowScalarFieldDescriptor =
  | WorkflowTextField
  | WorkflowNumberField
  | WorkflowBooleanField
  | WorkflowEnumField;

export interface WorkflowArrayField extends WorkflowFieldBase {
  readonly kind: "array";
  readonly item: WorkflowScalarFieldDescriptor;
}

export interface WorkflowObjectField extends WorkflowFieldBase {
  readonly kind: "object";
  readonly fields: readonly WorkflowFieldDescriptor[];
}

export type WorkflowFieldDescriptor =
  | WorkflowScalarFieldDescriptor
  | WorkflowArrayField
  | WorkflowObjectField;

export interface WorkflowFieldsModel {
  readonly fields: readonly WorkflowFieldDescriptor[];
}

export interface WorkflowInputDraft {
  readonly mode: "fields" | "json";
  readonly form: Record<string, unknown>;
  readonly json: string;
}

const defaultTranslate: Translate = (message, values) =>
  values === undefined
    ? message
    : message.replace(/\{(\w+)\}/g, (token, name: string) =>
        Object.hasOwn(values, name) ? String(values[name]) : token,
      );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isJsonPrimitive = (value: unknown): value is string | number | boolean | null =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  isFiniteNumber(value);

const own = (value: JsonRecord, key: string): boolean => Object.hasOwn(value, key);

const pathKey = (path: WorkflowFieldPath): string => JSON.stringify(path);

const decodePointerSegment = (segment: string): string =>
  segment.replaceAll("~1", "/").replaceAll("~0", "~");

function lookupPointer(root: JsonRecord, pointer: string): unknown {
  if (!pointer.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const raw of pointer.slice(2).split("/")) {
    const segment = decodePointerSegment(raw);
    if (!isRecord(current) || !own(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

function resolveNode(node: unknown, root: JsonRecord): JsonRecord | null {
  if (!isRecord(node)) return null;
  let current: JsonRecord = node;
  const seen = new Set<string>();
  for (let depth = 0; depth < 32; depth += 1) {
    const ref = current.$ref;
    if (typeof ref !== "string") return current;
    if (!ref.startsWith("#/") || seen.has(ref)) return null;
    seen.add(ref);
    const target = lookupPointer(root, ref);
    if (!isRecord(target)) return null;
    const { $ref: _ref, ...siblings } = current;
    current = { ...target, ...siblings };
  }
  return null;
}

function schemaTypes(node: JsonRecord): readonly string[] {
  const type = node.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type))
    return type.filter((entry): entry is string => typeof entry === "string");
  return [];
}

function literalValues(node: JsonRecord): readonly unknown[] | null {
  if (
    Array.isArray(node.enum) &&
    node.enum.length > 0 &&
    node.enum.every((value) => isJsonPrimitive(value))
  ) {
    return node.enum;
  }
  if (own(node, "const") && isJsonPrimitive(node.const)) return [node.const];
  return null;
}

function isEmptyObjectNode(node: JsonRecord): boolean {
  if (
    node.properties !== undefined ||
    schemaTypes(node).length > 0 ||
    node.anyOf !== undefined ||
    node.oneOf !== undefined ||
    node.allOf !== undefined ||
    node.if !== undefined
  ) {
    return false;
  }
  const negated = node.not;
  return isRecord(negated) && Object.keys(negated).length === 1 && negated.type === "null";
}

function isNullSchemaNode(node: JsonRecord): boolean {
  const types = schemaTypes(node);
  return types.length === 1 && types[0] === "null" && literalValues(node) === null;
}

function isObjectNode(node: JsonRecord): boolean {
  if (node.anyOf !== undefined || node.oneOf !== undefined || node.allOf !== undefined)
    return false;
  const types = schemaTypes(node);
  if (types.length > 0) return types.length === 1 && types[0] === "object";
  return isRecord(node.properties) || isEmptyObjectNode(node);
}

function isSpecialNumberUnion(node: JsonRecord, root: JsonRecord): boolean {
  const raw = node.anyOf ?? node.oneOf;
  if (!Array.isArray(raw) || raw.length !== 2) return false;
  const branches = raw.map((branch) => resolveNode(branch, root));
  if (branches.some((branch) => branch === null)) return false;
  let numbers = 0;
  let special = 0;
  for (const branch of branches) {
    if (branch === null) continue;
    const types = schemaTypes(branch);
    if (types.length === 1 && types[0] === "number") numbers += 1;
    const literals = literalValues(branch);
    if (
      literals !== null &&
      literals.length > 0 &&
      literals.every(
        (value) => typeof value === "string" && ["Infinity", "-Infinity", "NaN"].includes(value),
      )
    ) {
      special += 1;
    }
  }
  return numbers === 1 && special === 1;
}

function optionalValueNode(node: JsonRecord, root: JsonRecord): JsonRecord | null {
  const raw = node.anyOf ?? node.oneOf;
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const branches: JsonRecord[] = [];
  for (const branch of raw) {
    const resolved = resolveNode(branch, root);
    if (resolved === null) return null;
    branches.push(resolved);
  }
  const [first, second] = branches;
  if (first === undefined || second === undefined) return null;
  if (!isNullSchemaNode(first) && !isNullSchemaNode(second)) return null;
  const value = isNullSchemaNode(first) ? second : first;
  return isNullSchemaNode(value) ? null : value;
}

function nodeDefault(
  node: JsonRecord,
  root: JsonRecord,
): { readonly found: boolean; readonly value: unknown } {
  if (own(node, "default")) return { found: true, value: node.default };
  const optional = optionalValueNode(node, root);
  if (optional !== null && own(optional, "default")) {
    return { found: true, value: optional.default };
  }
  return { found: false, value: undefined };
}

function fieldBase(
  node: JsonRecord,
  key: string,
  required: boolean,
): Omit<WorkflowFieldBase, "schema"> {
  const title =
    typeof node.title === "string" && node.title.trim() !== "" ? node.title : key === "" ? "" : key;
  const description =
    typeof node.description === "string" && node.description.trim() !== ""
      ? node.description
      : null;
  return {
    key,
    title,
    description,
    required,
    defaultValue: own(node, "default") ? node.default : undefined,
  };
}

function literalEnumField(
  node: JsonRecord,
  key: string,
  required: boolean,
  values: readonly unknown[],
): WorkflowEnumField {
  return {
    ...fieldBase(node, key, required),
    schema: node,
    kind: "enum",
    values: [...new Set(values)],
  };
}

function optionalField(
  inner: WorkflowFieldDescriptor,
  node: JsonRecord,
  key: string,
): WorkflowFieldDescriptor {
  const outer = fieldBase(node, key, false);
  const shared = {
    ...outer,
    schema: node,
    title: typeof node.title === "string" && node.title.trim() !== "" ? outer.title : inner.title,
    description:
      typeof node.description === "string" && node.description.trim() !== ""
        ? outer.description
        : inner.description,
    defaultValue: own(node, "default") ? outer.defaultValue : inner.defaultValue,
    required: false,
  };
  switch (inner.kind) {
    case "text":
      return { ...inner, ...shared };
    case "number":
      return { ...inner, ...shared };
    case "boolean":
      return { ...inner, ...shared };
    case "enum":
      return { ...inner, ...shared };
    case "array":
      return { ...inner, ...shared };
    case "object":
      return { ...inner, ...shared };
  }
}

function fieldOf(
  input: unknown,
  key: string,
  required: boolean,
  root: JsonRecord,
  depth: number,
): WorkflowFieldDescriptor | null {
  if (depth > 8) return null;
  const node = resolveNode(input, root);
  if (!node) return null;
  if (node.allOf !== undefined || node.not !== undefined || node.if !== undefined) return null;
  if (isSpecialNumberUnion(node, root)) {
    return {
      ...fieldBase(node, key, required),
      schema: node,
      kind: "number",
      integer: false,
      minimum: undefined,
      maximum: undefined,
    };
  }
  const optional = optionalValueNode(node, root);
  if (optional !== null) {
    const inner = fieldOf(optional, key, false, root, depth + 1);
    return inner === null ? null : optionalField(inner, node, key);
  }
  const literals = literalValues(node);
  if (literals !== null) return literalEnumField(node, key, required, literals);
  const types = schemaTypes(node);
  if (types.length > 1) return null;
  const type = types[0];
  if (type === "string") return { ...fieldBase(node, key, required), schema: node, kind: "text" };
  if (type === "number" || type === "integer") {
    return {
      ...fieldBase(node, key, required),
      schema: node,
      kind: "number",
      integer: type === "integer",
      minimum: isFiniteNumber(node.minimum) ? node.minimum : undefined,
      maximum: isFiniteNumber(node.maximum) ? node.maximum : undefined,
    };
  }
  if (type === "boolean") {
    return { ...fieldBase(node, key, required), schema: node, kind: "boolean" };
  }
  if (type === "array") {
    if (!isRecord(node.items) || Array.isArray(node.items)) return null;
    const item = fieldOf(node.items, "", false, root, depth + 1);
    if (item === null || item.kind === "object" || item.kind === "array") {
      return null;
    }
    return { ...fieldBase(node, key, required), schema: node, kind: "array", item };
  }
  if (type === "object" || (type === undefined && isRecord(node.properties))) {
    const fields = fieldsOfObject(node, root, depth + 1);
    if (fields === null) return null;
    return { ...fieldBase(node, key, required), schema: node, kind: "object", fields };
  }
  if (type === undefined && isRecord(node.items) && !Array.isArray(node.items)) {
    const item = fieldOf(node.items, "", false, root, depth + 1);
    if (item === null || item.kind === "object" || item.kind === "array") return null;
    return { ...fieldBase(node, key, required), schema: node, kind: "array", item };
  }
  const rawBranches = node.anyOf ?? node.oneOf;
  if (Array.isArray(rawBranches)) {
    const branches = rawBranches.map((branch) => resolveNode(branch, root));
    if (branches.some((branch) => branch === null)) return null;
    const values = branches.flatMap((branch) => {
      if (branch === null) return [];
      return literalValues(branch) ?? [];
    });
    if (
      values.length > 0 &&
      branches.every((branch) => branch !== null && literalValues(branch) !== null)
    ) {
      return literalEnumField(node, key, required, values);
    }
  }
  return null;
}

function fieldsOfObject(
  node: JsonRecord,
  root: JsonRecord,
  depth: number,
): readonly WorkflowFieldDescriptor[] | null {
  if (depth > 8) return null;
  if (node.properties !== undefined && !isRecord(node.properties)) return null;
  const properties = isRecord(node.properties) ? node.properties : {};
  const required = new Set(
    Array.isArray(node.required)
      ? node.required.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const fields: WorkflowFieldDescriptor[] = [];
  for (const [key, property] of Object.entries(properties)) {
    const field = fieldOf(property, key, required.has(key), root, depth + 1);
    if (field === null) return null;
    fields.push(field);
  }
  return fields;
}

const fieldsCache = new WeakMap<object, WorkflowFieldsModel | null>();

export function workflowFieldsOf(schema: Schema.Json): WorkflowFieldsModel | null {
  if (typeof schema !== "object" || schema === null) return null;
  const cached = fieldsCache.get(schema);
  if (cached !== undefined) return cached;
  const root = schema as JsonRecord;
  const node = resolveNode(root, root);
  let model: WorkflowFieldsModel | null = null;
  if (node !== null && isObjectNode(node)) {
    const fields = fieldsOfObject(node, root, 0);
    if (fields !== null) model = { fields };
  }
  fieldsCache.set(schema, model);
  return model;
}

type CollectedIssue = {
  readonly path: WorkflowFieldPath;
  readonly issue: SchemaIssue.Issue;
};

function collectIssues(
  issue: SchemaIssue.Issue,
  base: WorkflowFieldPath,
  out: CollectedIssue[],
): void {
  if (issue._tag === "Pointer") {
    const path = [...base];
    for (const key of issue.path) {
      if (typeof key === "number") path.push(key);
      else if (typeof key === "string") path.push(key);
    }
    collectIssues(issue.issue, path, out);
    return;
  }
  if (issue._tag === "Composite") {
    for (const child of issue.issues) collectIssues(child, base, out);
    return;
  }
  out.push({ path: base, issue });
}

function translateIssue(
  issue: SchemaIssue.Issue,
  format: (issue: SchemaIssue.Issue) => string,
  t: Translate,
): string {
  if (issue._tag === "MissingKey") return t("This field is required.");
  if (issue._tag === "UnexpectedKey") return t("This field is not allowed.");
  if (issue._tag === "InvalidType" || issue._tag === "AnyOf" || issue._tag === "OneOf") {
    const text = format(issue);
    if (text.startsWith("Expected string")) return t("Enter text.");
    if (text.startsWith("Expected integer")) return t("Enter a whole number.");
    if (text.startsWith("Expected number")) return t("Enter a number.");
    if (text.startsWith("Expected boolean")) return t("Choose true or false.");
    if (text.startsWith("Expected array")) return t("Enter a list.");
    if (text.startsWith("Expected object")) return t("Enter an object.");
    return text;
  }
  const text = format(issue).trim();
  return text === "" ? t("Enter a valid value.") : text;
}

export type WorkflowInputValidator = (
  value: Schema.Json,
  t?: Translate,
) => readonly WorkflowFieldProblem[];

const validatorCache = new WeakMap<object, WorkflowInputValidator>();

export function createWorkflowInputValidator(schema: Schema.Json): WorkflowInputValidator {
  if (typeof schema === "object" && schema !== null) {
    const cached = validatorCache.get(schema);
    if (cached !== undefined) return cached;
  }
  let validator: WorkflowInputValidator;
  try {
    const compiled = SchemaRepresentation.fromJsonSchemaDocument(
      JsonSchema.fromSchemaDraft2020_12(schema as unknown as JsonSchema.JsonSchema),
    ) as Schema.Codec<unknown>;
    const decode = Schema.decodeUnknownResult(compiled);
    const format = SchemaIssue.makeFormatterDefault();
    validator = (value, t = defaultTranslate) => {
      const decoded = decode(value, { errors: "all", onExcessProperty: "error" });
      if (decoded._tag === "Success") return [];
      const collected: CollectedIssue[] = [];
      collectIssues(decoded.failure.issue, [], collected);
      const seen = new Set<string>();
      return collected.flatMap(({ path, issue }) => {
        const key = pathKey(path);
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ path, message: translateIssue(issue, format, t) }];
      });
    };
  } catch {
    validator = () => [];
  }
  if (typeof schema === "object" && schema !== null) {
    validatorCache.set(schema, validator);
  }
  return validator;
}

export function validateWorkflowInput(
  schema: Schema.Json,
  value: Schema.Json,
  t: Translate = defaultTranslate,
): readonly WorkflowFieldProblem[] {
  return createWorkflowInputValidator(schema)(value, t);
}

type Conversion<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

const ok = <T,>(value: T): Conversion<T> => ({ ok: true, value });
const notOk = { ok: false } as const;

function scalarFormExact(
  field: WorkflowScalarFieldDescriptor,
  value: unknown,
): Conversion<unknown> {
  switch (field.kind) {
    case "text":
      return typeof value === "string" ? ok(value) : notOk;
    case "number":
      return isFiniteNumber(value) && (!field.integer || Number.isInteger(value))
        ? ok(String(value))
        : notOk;
    case "boolean":
      return typeof value === "boolean" ? ok(value) : notOk;
    case "enum":
      return field.values.some((option) => option === value) ? ok(value) : notOk;
  }
}

function fieldFormExact(field: WorkflowFieldDescriptor, value: unknown): Conversion<unknown> {
  switch (field.kind) {
    case "text":
    case "number":
    case "boolean":
    case "enum":
      return scalarFormExact(field, value);
    case "array": {
      if (!Array.isArray(value)) return notOk;
      const items: unknown[] = [];
      for (const item of value) {
        const converted = scalarFormExact(field.item, item);
        if (!converted.ok) return notOk;
        items.push(converted.value);
      }
      return ok(items);
    }
    case "object": {
      if (!isRecord(value)) return notOk;
      const allowed = new Set(field.fields.map((child) => child.key));
      if (Object.keys(value).some((key) => !allowed.has(key))) return notOk;
      const form: Record<string, unknown> = {};
      for (const child of field.fields) {
        if (!own(value, child.key)) continue;
        const converted = fieldFormExact(child, value[child.key]);
        if (!converted.ok) return notOk;
        form[child.key] = converted.value;
      }
      return ok(form);
    }
  }
}

function fieldFormValue(
  field: WorkflowFieldDescriptor,
  source: unknown,
): { readonly present: boolean; readonly value: unknown } {
  switch (field.kind) {
    case "text":
      if (typeof source === "string") return { present: true, value: source };
      if (field.defaultValue !== undefined && typeof field.defaultValue === "string") {
        return { present: true, value: field.defaultValue };
      }
      return field.required ? { present: true, value: "" } : { present: false, value: undefined };
    case "number":
      if (isFiniteNumber(source) && (!field.integer || Number.isInteger(source))) {
        return { present: true, value: String(source) };
      }
      if (
        field.defaultValue !== undefined &&
        isFiniteNumber(field.defaultValue) &&
        (!field.integer || Number.isInteger(field.defaultValue))
      ) {
        return { present: true, value: String(field.defaultValue) };
      }
      return { present: false, value: undefined };
    case "boolean":
      if (typeof source === "boolean") return { present: true, value: source };
      if (typeof field.defaultValue === "boolean") {
        return { present: true, value: field.defaultValue };
      }
      return field.required
        ? { present: true, value: false }
        : { present: false, value: undefined };
    case "enum": {
      if (field.values.some((option) => option === source)) return { present: true, value: source };
      if (field.values.some((option) => option === field.defaultValue)) {
        return { present: true, value: field.defaultValue };
      }
      return { present: false, value: undefined };
    }
    case "array": {
      if (Array.isArray(source)) {
        const items: unknown[] = [];
        for (const item of source) {
          const converted = scalarFormExact(field.item, item);
          if (converted.ok) items.push(converted.value);
        }
        return { present: true, value: items };
      }
      if (Array.isArray(field.defaultValue)) {
        const items: unknown[] = [];
        for (const item of field.defaultValue) {
          const converted = scalarFormExact(field.item, item);
          if (converted.ok) items.push(converted.value);
        }
        return { present: true, value: items };
      }
      return field.required ? { present: true, value: [] } : { present: false, value: undefined };
    }
    case "object": {
      const sourceRecord = isRecord(source) ? source : undefined;
      const defaultRecord = isRecord(field.defaultValue) ? field.defaultValue : undefined;
      const base = sourceRecord ?? defaultRecord;
      const form: Record<string, unknown> = {};
      for (const child of field.fields) {
        const present = base !== undefined && own(base, child.key);
        const converted = fieldFormValue(child, present ? base[child.key] : undefined);
        if (converted.present) form[child.key] = converted.value;
      }
      if (base !== undefined || field.required) return { present: true, value: form };
      return { present: false, value: undefined };
    }
  }
  return { present: false, value: undefined };
}

export function workflowFormFromInput(
  model: WorkflowFieldsModel,
  input: unknown,
): Record<string, unknown> {
  const source = isRecord(input) ? input : undefined;
  const form: Record<string, unknown> = {};
  for (const field of model.fields) {
    const present = source !== undefined && own(source, field.key);
    const converted = fieldFormValue(field, present ? source[field.key] : undefined);
    if (converted.present) form[field.key] = converted.value;
  }
  return form;
}

export function workflowFormFromJson(
  model: WorkflowFieldsModel,
  value: unknown,
): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const allowed = new Set(model.fields.map((field) => field.key));
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  const form: Record<string, unknown> = {};
  for (const field of model.fields) {
    if (!own(value, field.key)) continue;
    const converted = fieldFormExact(field, value[field.key]);
    if (!converted.ok) return null;
    form[field.key] = converted.value;
  }
  return form;
}

function buildScalarPayload(
  field: WorkflowScalarFieldDescriptor,
  raw: unknown,
  path: WorkflowFieldPath,
  problems: WorkflowFieldProblem[],
  t: Translate,
): { readonly present: boolean; readonly value: Schema.Json } {
  if (raw === undefined) return { present: false, value: null };
  switch (field.kind) {
    case "text":
      if (typeof raw === "string") return { present: true, value: raw };
      problems.push({ path, message: t("Enter text.") });
      return { present: false, value: null };
    case "number":
      if (isFiniteNumber(raw) && (!field.integer || Number.isInteger(raw))) {
        return { present: true, value: raw };
      }
      if (typeof raw === "string") {
        const text = raw.trim();
        if (text === "") return { present: false, value: null };
        const number = Number(text);
        if (Number.isFinite(number) && (!field.integer || Number.isInteger(number))) {
          return { present: true, value: number };
        }
      }
      problems.push({
        path,
        message: field.integer ? t("Enter a whole number.") : t("Enter a number."),
      });
      return { present: false, value: null };
    case "boolean":
      if (typeof raw === "boolean") return { present: true, value: raw };
      problems.push({ path, message: t("Choose true or false.") });
      return { present: false, value: null };
    case "enum":
      if (field.values.some((option) => option === raw)) {
        return { present: true, value: raw as Schema.Json };
      }
      problems.push({ path, message: t("Choose one of the allowed values.") });
      return { present: false, value: null };
  }
}

function buildFieldPayload(
  field: WorkflowFieldDescriptor,
  raw: unknown,
  path: WorkflowFieldPath,
  problems: WorkflowFieldProblem[],
  t: Translate,
): { readonly present: boolean; readonly value: Schema.Json } {
  if (field.kind !== "object" && field.kind !== "array") {
    return buildScalarPayload(field, raw, path, problems, t);
  }
  if (raw === undefined) return { present: false, value: null };
  if (field.kind === "array") {
    if (!Array.isArray(raw)) {
      problems.push({ path, message: t("Enter a list.") });
      return { present: false, value: null };
    }
    const items: Schema.Json[] = [];
    raw.forEach((entry, index) => {
      const converted = buildScalarPayload(field.item, entry, [...path, index], problems, t);
      if (converted.present) items.push(converted.value);
    });
    return { present: true, value: items };
  }
  if (!isRecord(raw)) {
    problems.push({ path, message: t("Enter an object.") });
    return { present: false, value: null };
  }
  const output: Record<string, Schema.Json> = {};
  for (const child of field.fields) {
    if (!own(raw, child.key)) continue;
    const converted = buildFieldPayload(child, raw[child.key], [...path, child.key], problems, t);
    if (converted.present) output[child.key] = converted.value;
  }
  return { present: true, value: output };
}

export function workflowFormPayload(
  model: WorkflowFieldsModel,
  form: Record<string, unknown>,
  t: Translate = defaultTranslate,
): { readonly value: Schema.Json; readonly problems: readonly WorkflowFieldProblem[] } {
  const problems: WorkflowFieldProblem[] = [];
  const output: Record<string, Schema.Json> = {};
  for (const field of model.fields) {
    if (!own(form, field.key)) continue;
    const converted = buildFieldPayload(field, form[field.key], [field.key], problems, t);
    if (converted.present) output[field.key] = converted.value;
  }
  return { value: output, problems };
}

function filterValueToSchema(value: unknown, schema: unknown, root: JsonRecord): Schema.Json {
  const node = resolveNode(schema, root);
  if (node === null) return value as Schema.Json;
  if (isObjectNode(node) && isRecord(value)) {
    const properties = isRecord(node.properties) ? node.properties : {};
    const output: Record<string, Schema.Json> = {};
    for (const [key, property] of Object.entries(properties)) {
      if (own(value, key)) {
        output[key] = filterValueToSchema(value[key], property, root);
      } else {
        const resolved = resolveNode(property, root);
        const fallback =
          resolved === null ? { found: false, value: undefined } : nodeDefault(resolved, root);
        if (fallback.found) {
          output[key] = fallback.value as Schema.Json;
        }
      }
    }
    const additional = node.additionalProperties;
    if (additional === true || isRecord(additional) || isEmptyObjectNode(node)) {
      for (const [key, entry] of Object.entries(value)) {
        if (own(properties, key)) continue;
        output[key] =
          additional === true || isEmptyObjectNode(node)
            ? (entry as Schema.Json)
            : filterValueToSchema(entry, additional, root);
      }
    }
    return output;
  }
  if (Array.isArray(value) && isRecord(node.items) && !Array.isArray(node.items)) {
    return value.map((entry) => filterValueToSchema(entry, node.items, root));
  }
  return value as Schema.Json;
}

export function prefillWorkflowInput(schema: Schema.Json, input: unknown): Schema.Json {
  if (typeof schema !== "object" || schema === null) return (input ?? null) as Schema.Json;
  const root = schema as JsonRecord;
  const node = resolveNode(root, root);
  if (node === null) return (input ?? null) as Schema.Json;
  if (isObjectNode(node)) {
    return filterValueToSchema(input === undefined ? {} : input, node, root);
  }
  if (input !== undefined) return input as Schema.Json;
  if (own(node, "default")) return node.default as Schema.Json;
  return null;
}

export function formatWorkflowJson(value: Schema.Json): string {
  return JSON.stringify(value, null, 2) ?? "null";
}

export function parseWorkflowJson(
  text: string,
  t: Translate = defaultTranslate,
):
  | { readonly ok: true; readonly value: Schema.Json }
  | { readonly ok: false; readonly message: string } {
  try {
    const parsed: unknown = JSON.parse(text);
    return { ok: true, value: parsed as Schema.Json };
  } catch (error) {
    const detail = error instanceof Error && error.message.trim() !== "" ? ` ${error.message}` : "";
    return { ok: false, message: `${t("Enter valid JSON.")}${detail}` };
  }
}

export function createWorkflowDraft(
  schema: Schema.Json,
  input: unknown = undefined,
): WorkflowInputDraft {
  const model = workflowFieldsOf(schema);
  if (model !== null) {
    const normalized = input === undefined ? undefined : prefillWorkflowInput(schema, input);
    const preserveAsJson =
      input !== undefined &&
      (model.fields.length === 0
        ? !(isRecord(input) && Object.keys(input).length === 0)
        : workflowFormFromJson(model, normalized) === null &&
          validateWorkflowInput(schema, normalized as Schema.Json).length === 0);
    if (preserveAsJson) {
      return {
        mode: "json",
        form: {},
        json: formatWorkflowJson(normalized as Schema.Json),
      };
    }
    const form = workflowFormFromInput(model, input);
    const { value } = workflowFormPayload(model, form);
    return { mode: "fields", form, json: formatWorkflowJson(value) };
  }
  return {
    mode: "json",
    form: {},
    json: formatWorkflowJson(prefillWorkflowInput(schema, input)),
  };
}

function mergeProblems(
  local: readonly WorkflowFieldProblem[],
  schemaProblems: readonly WorkflowFieldProblem[],
): readonly WorkflowFieldProblem[] {
  const localPaths = new Set(local.map((problem) => pathKey(problem.path)));
  return [...local, ...schemaProblems.filter((problem) => !localPaths.has(pathKey(problem.path)))];
}

export function workflowDraftPayload(
  schema: Schema.Json,
  draft: WorkflowInputDraft,
  t: Translate = defaultTranslate,
): { readonly value: Schema.Json; readonly problems: readonly WorkflowFieldProblem[] } {
  if (draft.mode === "json") {
    const parsed = parseWorkflowJson(draft.json, t);
    if (!parsed.ok) return { value: null, problems: [{ path: [], message: parsed.message }] };
    return {
      value: parsed.value,
      problems: validateWorkflowInput(schema, parsed.value, t),
    };
  }
  const model = workflowFieldsOf(schema);
  if (model === null) {
    return {
      value: null,
      problems: [{ path: [], message: t("Fields are not available for this workflow input.") }],
    };
  }
  const built = workflowFormPayload(model, draft.form, t);
  return {
    value: built.value,
    problems: mergeProblems(built.problems, validateWorkflowInput(schema, built.value, t)),
  };
}

export function workflowDraftToJson(
  schema: Schema.Json,
  draft: WorkflowInputDraft,
  t: Translate = defaultTranslate,
): { readonly draft: WorkflowInputDraft } | { readonly problems: readonly WorkflowFieldProblem[] } {
  if (draft.mode === "json") return { draft };
  const model = workflowFieldsOf(schema);
  if (model === null) {
    return {
      problems: [{ path: [], message: t("Fields are not available for this workflow input.") }],
    };
  }
  const built = workflowFormPayload(model, draft.form, t);
  if (built.problems.length > 0) return { problems: built.problems };
  return {
    draft: {
      mode: "json",
      form: draft.form,
      json: formatWorkflowJson(built.value),
    },
  };
}

export function workflowDraftToFields(
  schema: Schema.Json,
  draft: WorkflowInputDraft,
  t: Translate = defaultTranslate,
): { readonly draft: WorkflowInputDraft } | { readonly error: string } {
  if (draft.mode === "fields") return { draft };
  const model = workflowFieldsOf(schema);
  if (model === null) return { error: t("Fields are not available for this workflow input.") };
  const parsed = parseWorkflowJson(draft.json, t);
  if (!parsed.ok) return { error: parsed.message };
  const form = workflowFormFromJson(model, parsed.value);
  if (form === null) {
    return { error: t("This JSON cannot be shown as fields. Keep editing it as JSON.") };
  }
  return { draft: { mode: "fields", form, json: draft.json } };
}

function readAtPath(root: unknown, path: WorkflowFieldPath): unknown {
  let current = root;
  for (const key of path) {
    if (typeof key === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[key];
    } else {
      if (!isRecord(current) || !own(current, key)) return undefined;
      current = current[key];
    }
  }
  return current;
}

function setAtPath(root: unknown, path: WorkflowFieldPath, value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  if (typeof head === "number") {
    const current = Array.isArray(root) ? [...root] : [];
    current[head] = setAtPath(current[head], rest, value);
    return current;
  }
  const current = isRecord(root) ? { ...root } : {};
  current[head] = setAtPath(current[head], rest, value);
  return current;
}

function removeAtPath(root: unknown, path: WorkflowFieldPath): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return undefined;
  if (typeof head === "number") {
    if (!Array.isArray(root)) return root;
    const current = [...root];
    if (rest.length === 0) {
      current.splice(head, 1);
    } else {
      current[head] = removeAtPath(current[head], rest);
    }
    return current;
  }
  if (!isRecord(root)) return root;
  const current = { ...root };
  if (rest.length === 0) {
    delete current[head];
  } else {
    const next = removeAtPath(current[head], rest);
    if (next === undefined) delete current[head];
    else current[head] = next;
  }
  return current;
}

function initialFieldForm(field: WorkflowFieldDescriptor): unknown {
  switch (field.kind) {
    case "text":
      return typeof field.defaultValue === "string" ? field.defaultValue : "";
    case "number":
      return isFiniteNumber(field.defaultValue) ? String(field.defaultValue) : "0";
    case "boolean":
      return typeof field.defaultValue === "boolean" ? field.defaultValue : false;
    case "enum":
      return field.values.find((option) => option === field.defaultValue) ?? field.values[0];
    case "array":
      return [];
    case "object": {
      const form: Record<string, unknown> = {};
      for (const child of field.fields) {
        const converted = fieldFormValue(child, undefined);
        if (converted.present) form[child.key] = converted.value;
      }
      return form;
    }
  }
}

function textValue(raw: unknown): string {
  return typeof raw === "string" ? raw : raw === undefined || raw === null ? "" : String(raw);
}

function formatEnumValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? String(value);
}

function fieldId(base: string, path: WorkflowFieldPath): string {
  const suffix = path.map((part) => String(part).replaceAll(/[^A-Za-z0-9_-]/g, "_")).join("-");
  return `${base}-${suffix === "" ? "input" : suffix}`;
}

function errorsFor(
  problems: readonly WorkflowFieldProblem[],
  path: WorkflowFieldPath,
): readonly string[] {
  const key = pathKey(path);
  return problems
    .filter((problem) => pathKey(problem.path) === key)
    .map((problem) => problem.message);
}

function ProblemText({
  messages,
  id,
}: {
  readonly messages: readonly string[];
  readonly id?: string;
}) {
  if (messages.length === 0) return null;
  return (
    <div id={id} role="alert" className="space-y-0.5 text-xs text-destructive-foreground">
      {messages.map((message) => (
        <p key={message} className="wrap-anywhere">
          {message}
        </p>
      ))}
    </div>
  );
}

function FieldDescription({
  id,
  description,
}: {
  readonly id: string;
  readonly description: string | null;
}) {
  if (description === null) return null;
  return (
    <p id={id} className="text-xs text-muted-foreground wrap-anywhere">
      {description}
    </p>
  );
}

function ArrayItemRows({
  count,
  children,
}: {
  readonly count: number;
  readonly children: (index: number) => ReactNode;
}) {
  const [keys, setKeys] = useState(() => Array.from({ length: count }, () => randomUUID()));
  let rowKeys = keys;
  if (keys.length !== count) {
    rowKeys = Array.from({ length: count }, () => randomUUID());
    setKeys(rowKeys);
  }
  return (
    <ul className="min-w-0 space-y-2">
      {rowKeys.map((key, index) => (
        <li key={key} className="flex min-w-0 items-start gap-2">
          {children(index)}
        </li>
      ))}
    </ul>
  );
}

function RequiredMark() {
  return (
    <span aria-hidden className="ms-0.5 text-destructive-foreground">
      *
    </span>
  );
}

export interface WorkflowFieldsProps {
  readonly schema: Schema.Json;
  readonly teamLabels?: ReadonlyMap<string, string> | undefined;
  readonly draft: WorkflowInputDraft;
  readonly onChange: (draft: WorkflowInputDraft) => void;
  readonly problems?: readonly WorkflowFieldProblem[];
  readonly disabled?: boolean;
  readonly idPrefix?: string;
}

export function WorkflowFields({
  schema,
  teamLabels,
  draft,
  onChange,
  problems = [],
  disabled = false,
  idPrefix,
}: WorkflowFieldsProps) {
  const { t: gt } = useTranslation();
  const generatedId = useId();
  const baseId = idPrefix ?? generatedId;
  const model = workflowFieldsOf(schema);
  const [modeError, setModeError] = useState<string | null>(null);

  const updateForm = (next: unknown) => {
    setModeError(null);
    onChange({
      ...draft,
      mode: "fields",
      form: isRecord(next) ? next : {},
    });
  };

  const setValue = (path: WorkflowFieldPath, value: unknown) => {
    updateForm(setAtPath(draft.form, path, value));
  };

  const removeValue = (path: WorkflowFieldPath) => {
    updateForm(removeAtPath(draft.form, path));
  };

  const switchMode = (mode: "fields" | "json") => {
    if (disabled || mode === draft.mode) return;
    setModeError(null);
    if (mode === "json") {
      const converted = workflowDraftToJson(schema, draft, gt);
      if ("problems" in converted) {
        setModeError(
          converted.problems[0]?.message ??
            gt("Fix the highlighted fields before editing as JSON."),
        );
        return;
      }
      onChange(converted.draft);
      return;
    }
    const converted = workflowDraftToFields(schema, draft, gt);
    if ("error" in converted) {
      setModeError(converted.error);
      return;
    }
    onChange(converted.draft);
  };

  const renderField = (
    descriptor: WorkflowFieldDescriptor,
    path: WorkflowFieldPath,
    options?: { readonly hideLabel?: boolean; readonly label?: string },
  ): ReactNode => {
    const teams = path.length === 1 && path[0] === "teamId" ? teamLabels : undefined;
    const field: WorkflowFieldDescriptor = teams
      ? { ...descriptor, kind: "enum", values: [...teams.keys()] }
      : descriptor;
    const hideLabel = options?.hideLabel === true;
    const label = options?.label ?? (field.title === "" ? gt("Value") : field.title);
    const id = fieldId(baseId, path);
    const descriptionId = `${id}-description`;
    const errorId = `${id}-error`;
    const messages = errorsFor(problems, path);
    const describedBy =
      [
        !hideLabel && field.description !== null ? descriptionId : null,
        messages.length > 0 ? errorId : null,
      ]
        .filter((value): value is string => value !== null)
        .join(" ") || undefined;
    const value = readAtPath(draft.form, path);
    const invalid = messages.length > 0 || undefined;
    const commonLabel = hideLabel ? null : (
      <Label htmlFor={field.kind === "object" || field.kind === "array" ? undefined : id}>
        {label}
        {field.required ? <RequiredMark /> : null}
      </Label>
    );
    const labelBlock = hideLabel ? null : (
      <div className="min-w-0 space-y-1">
        {commonLabel}
        <FieldDescription id={descriptionId} description={field.description} />
      </div>
    );

    switch (field.kind) {
      case "text":
        return (
          <div className="min-w-0 space-y-1.5">
            {labelBlock}
            <Input
              id={id}
              aria-label={hideLabel ? label : undefined}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              value={textValue(value)}
              disabled={disabled}
              onChange={(event) => {
                const next = event.target.value;
                if (next === "" && !field.required && !hideLabel) removeValue(path);
                else setValue(path, next);
              }}
            />
            <ProblemText id={errorId} messages={messages} />
          </div>
        );
      case "number":
        return (
          <div className="min-w-0 space-y-1.5">
            {labelBlock}
            <Input
              id={id}
              nativeInput
              type="number"
              inputMode={field.integer ? "numeric" : "decimal"}
              step={field.integer ? 1 : "any"}
              min={field.minimum}
              max={field.maximum}
              aria-label={hideLabel ? label : undefined}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              value={textValue(value)}
              disabled={disabled}
              onChange={(event) => {
                const next = event.target.value;
                if (next === "" && !hideLabel) removeValue(path);
                else setValue(path, next);
              }}
            />
            <ProblemText id={errorId} messages={messages} />
          </div>
        );
      case "boolean":
        return (
          <div className="min-w-0 space-y-1.5">
            <div className="flex min-w-0 items-start justify-between gap-4">
              {hideLabel ? (
                <span className="sr-only">{label}</span>
              ) : (
                <div className="min-w-0 space-y-1">
                  <Label htmlFor={id}>
                    {label}
                    {field.required ? <RequiredMark /> : null}
                  </Label>
                  <FieldDescription id={descriptionId} description={field.description} />
                </div>
              )}
              <Switch
                id={id}
                aria-label={hideLabel ? label : undefined}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                checked={value === true}
                disabled={disabled}
                onCheckedChange={(checked) => setValue(path, checked)}
              />
            </div>
            <ProblemText id={errorId} messages={messages} />
          </div>
        );
      case "enum": {
        const selected = field.values.findIndex((option) => option === value);
        const items = Object.fromEntries(
          field.values.map((option, index) => [
            String(index),
            teams?.get(String(option)) ?? formatEnumValue(option),
          ]),
        );
        return (
          <div className="min-w-0 space-y-1.5">
            {labelBlock}
            <Select
              value={selected >= 0 ? String(selected) : null}
              items={items}
              onValueChange={(next) => {
                if (next === null) {
                  removeValue(path);
                  return;
                }
                const index = Number(next);
                if (Number.isInteger(index) && index >= 0 && index < field.values.length) {
                  setValue(path, field.values[index]);
                }
              }}
            >
              <SelectTrigger
                id={id}
                fill
                aria-label={hideLabel ? label : undefined}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                disabled={disabled}
              >
                <SelectValue placeholder={gt("Choose…")} />
              </SelectTrigger>
              <SelectPopup>
                {field.values.map((option, index) => (
                  <SelectItem
                    key={`${typeof option}:${formatEnumValue(option)}`}
                    value={String(index)}
                  >
                    {items[String(index)]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <ProblemText id={errorId} messages={messages} />
          </div>
        );
      }
      case "array": {
        const items = Array.isArray(value) ? value : [];
        const addItem = () => {
          const next = [...items, initialFieldForm(field.item)];
          setValue(path, next);
        };
        return (
          <div className="min-w-0 space-y-2">
            <div className="flex min-w-0 items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <Label id={`${id}-label`}>
                  {label}
                  {field.required ? <RequiredMark /> : null}
                </Label>
                <FieldDescription id={descriptionId} description={field.description} />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={gt("Add {label}", { label })}
                disabled={disabled}
                onClick={addItem}
              >
                <PlusIcon />
                {gt("Add")}
              </Button>
            </div>
            <div role="group" aria-labelledby={`${id}-label`} className="space-y-2">
              {items.length === 0 ? (
                <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
                  {field.required ? gt("No items yet.") : gt("None set.")}
                </p>
              ) : (
                <ArrayItemRows count={items.length}>
                  {(index) => (
                    <>
                      <div className="min-w-0 flex-1">
                        {renderField(field.item, [...path, index], {
                          hideLabel: true,
                          label: `${label} ${index + 1}`,
                        })}
                      </div>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt("Remove {label} {index}", { label, index: index + 1 })}
                        disabled={disabled}
                        onClick={() => {
                          if (items.length === 1 && !field.required) removeValue(path);
                          else removeValue([...path, index]);
                        }}
                      >
                        <XIcon />
                      </Button>
                    </>
                  )}
                </ArrayItemRows>
              )}
            </div>
            <ProblemText id={errorId} messages={messages} />
          </div>
        );
      }
      case "object": {
        return (
          <section className="min-w-0 space-y-3 rounded-lg border p-3">
            <div className="space-y-1">
              <Label>
                {label}
                {field.required ? <RequiredMark /> : null}
              </Label>
              <FieldDescription id={descriptionId} description={field.description} />
            </div>
            {field.fields.length === 0 ? (
              <p className="text-xs text-muted-foreground">{gt("This object takes no fields.")}</p>
            ) : (
              <div className="min-w-0 space-y-3">
                {field.fields.map((child) => (
                  <div key={child.key} className="min-w-0">
                    {renderField(child, [...path, child.key])}
                  </div>
                ))}
              </div>
            )}
            <ProblemText id={errorId} messages={messages} />
          </section>
        );
      }
    }
  };

  const rootMessages = errorsFor(problems, []);

  return (
    <div className="min-w-0 space-y-3">
      {model !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            aria-label={gt("Input format")}
            size="sm"
            value={[draft.mode]}
            onValueChange={(next) => {
              const mode = next[0];
              if (mode === "fields" || mode === "json") switchMode(mode);
            }}
          >
            <Toggle type="button" value="fields" disabled={disabled}>
              {gt("Fields")}
            </Toggle>
            <Toggle type="button" value="json" disabled={disabled}>
              {gt("JSON")}
            </Toggle>
          </ToggleGroup>
          <p className="text-xs text-muted-foreground">
            {draft.mode === "fields"
              ? gt("Edit values as a form.")
              : gt("Edit the input as raw JSON.")}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {gt("This workflow takes a complex input, so it is edited as JSON.")}
        </p>
      )}
      {modeError === null ? null : (
        <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
          {modeError}
        </p>
      )}
      {draft.mode === "fields" && model !== null ? (
        <div className="min-w-0 space-y-4">
          {model.fields.length === 0 ? (
            <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
              {gt("This workflow takes no inputs.")}
            </p>
          ) : (
            model.fields.map((field) => (
              <div key={field.key} className="min-w-0">
                {renderField(field, [field.key])}
              </div>
            ))
          )}
          <ProblemText messages={rootMessages} />
        </div>
      ) : (
        <div className="min-w-0 space-y-2">
          <label htmlFor={`${baseId}-json`} className="text-xs font-medium text-muted-foreground">
            {gt("Workflow input (JSON)")}
          </label>
          <textarea
            id={`${baseId}-json`}
            className="field-sizing-content max-h-[60vh] min-h-52 w-full min-w-0 resize-y rounded-lg border border-input bg-background p-3 font-mono text-xs leading-relaxed text-foreground shadow-xs/5 outline-none ring-ring/24 placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-inset disabled:opacity-64"
            spellCheck={false}
            dir="ltr"
            placeholder="{}"
            aria-invalid={problems.length > 0 || undefined}
            aria-describedby={problems.length > 0 ? `${baseId}-json-error` : undefined}
            value={draft.json}
            disabled={disabled}
            onChange={(event) => {
              setModeError(null);
              onChange({ ...draft, mode: "json", json: event.target.value });
            }}
          />
          {problems.length === 0 ? null : (
            <ul
              id={`${baseId}-json-error`}
              role="alert"
              className="min-w-0 space-y-1 rounded-lg border border-destructive/30 bg-destructive/4 p-2 text-xs text-destructive-foreground"
            >
              {problems.map((problem) => (
                <li key={`${pathKey(problem.path)}:${problem.message}`} className="wrap-anywhere">
                  {problem.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
