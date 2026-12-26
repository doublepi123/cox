import { useTranslation } from "../../i18n";
import { useState, type ReactNode } from "react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  acceptsSecretReference,
  isSecretReference,
  isSecretSetting,
  type EnvironmentId,
  type ProviderSettingsFormAnnotation,
  type ProviderSettingsFormControl,
  type ProviderSettingsFormOption,
  type ProviderSettingsFormSchemaAnnotation,
  type SecretReference,
} from "@t3tools/contracts";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import { ArgumentRows } from "./ArgumentRows";

import { cn } from "../../lib/utils";
import { Button, InlineButton } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SaveMark, type SaveResult, useSaveFeedback } from "./SaveFeedback";
import { SecretInput } from "./SecretInput";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";

export type SettingsFormDefinition = Pick<ProviderClientDefinition, "settingsSchema"> & {
  readonly driverKind?: ProviderClientDefinition["driverKind"];
};
import { SettingsRow } from "./settingsLayout";

export interface ProviderSettingsFieldModel {
  readonly key: string;
  readonly control: ProviderSettingsFormControl;
  readonly label: string;
  readonly description?: string | undefined;
  readonly descriptionLink?: ProviderSettingsFormAnnotation["descriptionLink"];
  readonly placeholder?: string | undefined;
  readonly clearWhenEmpty: "omit" | "persist";
  /** Holds a short value such as a number, not a path or an address. */
  readonly short?: boolean | undefined;
  /** Decides how the provider signs in. */
  readonly signIn?: boolean | undefined;
  /** Kept in the server's secret store: a saved value arrives as `SECRET_REDACTED` and never shows. */
  readonly secret?: boolean | undefined;
  /** Typed `SettingsSecretValue`: may name a secret provider reference instead of a value. */
  readonly acceptsSecretReference?: boolean | undefined;
  readonly defaultBooleanValue?: boolean | undefined;
  /** Whether the field's schema decodes a typed string; one it rejects is never stored. */
  readonly accepts?: ((value: string) => boolean) | undefined;

  readonly options?: ReadonlyArray<ProviderSettingsFormOption> | undefined;
}

function titleizeFieldKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/^./, (char) => char.toUpperCase());
}

function readFieldAnnotations(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
) {
  return Schema.resolveAnnotationsKey(fieldSchema) ?? Schema.resolveAnnotations(fieldSchema);
}

function readFieldAnnotationString(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
  key: "title" | "description",
): string | undefined {
  const annotations = readFieldAnnotations(fieldSchema);
  const value = annotations?.[key];
  return typeof value === "string" ? value : undefined;
}

function readProviderSettingsFormAnnotation(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): ProviderSettingsFormAnnotation {
  const annotation = readFieldAnnotations(fieldSchema)?.providerSettingsForm;
  return annotation ?? {};
}

function readProviderSettingsFormSchemaAnnotation(
  definition: SettingsFormDefinition,
): ProviderSettingsFormSchemaAnnotation {
  return Schema.resolveAnnotations(definition.settingsSchema)?.providerSettingsFormSchema ?? {};
}

function readFieldBooleanDefault(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): boolean | undefined {
  const decodeDefault = Schema.decodeUnknownOption(fieldSchema as Schema.Decoder<unknown>);
  const decoded = decodeDefault(undefined);
  return Option.isSome(decoded) && typeof decoded.value === "boolean" ? decoded.value : undefined;
}

function fieldAcceptsString(
  fieldSchema: ProviderClientDefinition["settingsSchema"]["fields"][string],
): (value: string) => boolean {
  const decode = Schema.decodeUnknownOption(fieldSchema as Schema.Decoder<unknown>);
  return (value) => Option.isSome(decode(value));
}

// Field text authored in contracts and the provider and source-control packages, which the server
// also imports. Keyed by that English; text not listed here shows as authored.
const PACKAGE_FIELD_TEXT: ReadonlyMap<string, string> = new Map([
  ["Binary path", "Binary path"],
  ["CODEX_HOME path", "CODEX_HOME path"],
  ["Shadow home path", "Shadow home path"],
  ["Launch arguments", "Launch arguments"],
  ["CLAUDE_CONFIG_DIR path", "CLAUDE_CONFIG_DIR path"],
  ["Auto-compact after", "Auto-compact after"],
  ["Compact idle threads", "Compact idle threads"],
  ["Sign-in method", "Sign-in method"],
  ["API key", "API key"],
  ["GCP project", "GCP project"],
  ["GCP location", "GCP location"],
  ["ACP source", "ACP source"],
  ["Registry agent ID", "Registry agent ID"],
  ["Executable override", "Executable override"],
  ["Authentication method", "Authentication method"],
  ["Server URL", "Server URL"],
  ["Server password", "Server password"],
  ["Access token", "Access token"],
  ["Atlassian account email", "Atlassian account email"],
  ["API token", "API token"],
  ["Token", "Token"],
  [
    "Path to the Codex binary used by this instance.",
    "Path to the Codex binary used by this instance.",
  ],
  ["Custom Codex home and config directory.", "Custom Codex home and config directory."],
  [
    "Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.",
    "Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.",
  ],
  [
    "Additional CLI arguments passed to codex app-server on session start.",
    "Additional CLI arguments passed to codex app-server on session start.",
  ],
  [
    "Path to the Claude binary used by this instance.",
    "Path to the Claude binary used by this instance.",
  ],
  [
    "Custom Claude home and config directory. Keeps .claude.json and .claude separate.",
    "Custom Claude home and config directory. Keeps .claude.json and .claude separate.",
  ],
  [
    "Additional CLI arguments passed on session start.",
    "Additional CLI arguments passed on session start.",
  ],
  [
    "Compact after 100,000 to 1,000,000 tokens. Leave empty to use Claude's default.",
    "Compact after 100,000 to 1,000,000 tokens. Leave empty to use Claude's default.",
  ],
  [
    "When to compact an idle thread over 200,000 tokens: after you return, just before its prompt cache expires, or never. Overrides the default in Providers > Advanced.",
    "When to compact an idle thread over 200,000 tokens: after you return, just before its prompt cache expires, or never. Overrides the default in Providers > Advanced.",
  ],
  [
    "Google account and Gemini Enterprise use your existing plan. Gemini API key and Agent Platform charge per use to your key or Google Cloud project.",
    "Google account and Gemini Enterprise use your existing plan. Gemini API key and Agent Platform charge per use to your key or Google Cloud project.",
  ],
  [
    "Gemini or Vertex AI express key. Stored separately on the host.",
    "Gemini or Vertex AI express key. Stored separately on the host.",
  ],
  [
    "Required for Gemini Enterprise. Agent Platform uses it when no API key is set.",
    "Required for Gemini Enterprise. Agent Platform uses it when no API key is set.",
  ],
  [
    "Region for Gemini Enterprise or Agent Platform.",
    "Region for Gemini Enterprise or Agent Platform.",
  ],
  [
    "Custom ACP executable. Leave empty to select automatically.",
    "Custom ACP executable. Leave empty to select automatically.",
  ],
  [
    "Agent identifier from the official ACP Registry, for example 'devin'.",
    "Agent identifier from the official ACP Registry, for example 'devin'.",
  ],
  [
    "Executable on this environment. For registry agents, this overrides the distribution executable while keeping its arguments and environment.",
    "Executable on this environment. For registry agents, this overrides the distribution executable while keeping its arguments and environment.",
  ],
  [
    "Optional ACP authentication method ID. By default, the first agent-managed method is selected.",
    "Optional ACP authentication method ID. By default, the first agent-managed method is selected.",
  ],
  [
    "Path to the fx binary. All fx instances on this machine share its fx login.",
    "Path to the fx binary. All fx instances on this machine share its fx login.",
  ],
  ["Path to the Kiro CLI binary.", "Path to the Kiro CLI binary."],
  [
    "Path to the Muse Code binary on this environment. Sign in with muse login on that host.",
    "Path to the Muse Code binary on this environment. Sign in with muse login on that host.",
  ],
  ["Path to the OpenCode binary.", "Path to the OpenCode binary."],
  [
    "Leave blank to let Cox spawn the server when needed.",
    "Leave blank to let Cox spawn the server when needed.",
  ],
  ["Stored separately on the host.", "Stored separately on the host."],
  ["Path to the Pi coding agent binary.", "Path to the Pi coding agent binary."],
  [
    "Additional CLI arguments passed to pi --mode rpc on session start.",
    "Additional CLI arguments passed to pi --mode rpc on session start.",
  ],
  [
    "Scoped to one repository, project, or workspace. Create it in that item's Bitbucket settings.",
    "Scoped to one repository, project, or workspace. Create it in that item's Bitbucket settings.",
  ],
  [
    "With an API token instead of an access token.",
    "With an API token instead of an access token.",
  ],
  [
    "Reaches every repository your Atlassian account can.",
    "Reaches every repository your Atlassian account can.",
  ],
  ["Create an API token", "Create an API token"],
  [
    "A git.cafe token, used before CAFE_TOKEN and the cafe login, so GitCafe works without the CLI signed in.",
    "A git.cafe token, used before CAFE_TOKEN and the cafe login, so GitCafe works without the CLI signed in.",
  ],
  ["e.g. --chrome", "e.g. --chrome"],
  ["e.g. 300000", "e.g. 300000"],
  ["Optional", "Optional"],
  ["Automatic", "Automatic"],
  ["Registry default", "Registry default"],
  ["When you return", "When you return"],
  ["Before the cache expires (beta)", "Before the cache expires (beta)"],
  ["Never", "Never"],
  ["Use default", "Use default"],
  ["Google account", "Google account"],
  ["Gemini API key", "Gemini API key"],
  ["Local command", "Local command"],
]);

function packageFieldText(text: string): string {
  return PACKAGE_FIELD_TEXT.get(text) ?? text;
}

/** An unset select shows, and acts as, its first option. */
function readSelectValue(
  config: unknown,
  key: string,
  options: ReadonlyArray<ProviderSettingsFormOption> | undefined,
): string {
  return readProviderConfigString(config, key) || (options?.[0]?.value ?? "");
}

function hasConfiguredValue(config: unknown, key: string): boolean {
  if (config === null || typeof config !== "object") return false;
  const value = (config as Record<string, unknown>)[key];
  return value !== undefined && value !== "";
}

/**
 * Without a `value`, lists every field. With one, a `visibleWhen` field is hidden only while empty:
 * a leftover value still reaches the server, so it stays visible and clearable.
 */
export function deriveProviderSettingsFields(
  definition: SettingsFormDefinition,
  value?: unknown,
): ReadonlyArray<ProviderSettingsFieldModel> {
  const isLocalAcp =
    definition.driverKind === "acpRegistry" &&
    readProviderConfigString(value, "source") === "local";
  const schemaAnnotation = readProviderSettingsFormSchemaAnnotation(definition);
  const orderedKeys = new Map(
    (schemaAnnotation.order ?? []).map((key, index) => [key, index] as const),
  );
  const orderFallbackOffset = orderedKeys.size;

  return Object.keys(definition.settingsSchema.fields)
    .map((key, index) => ({ key, index }))
    .toSorted((left, right) => {
      return (
        (orderedKeys.get(left.key) ?? orderFallbackOffset + left.index) -
        (orderedKeys.get(right.key) ?? orderFallbackOffset + right.index)
      );
    })
    .flatMap(({ key }) => {
      const fieldSchema = definition.settingsSchema.fields[key]!;
      const formAnnotation = readProviderSettingsFormAnnotation(fieldSchema);
      if (formAnnotation.hidden) return [];
      const visibleWhen = formAnnotation.visibleWhen;
      const controller =
        visibleWhen === undefined ? undefined : definition.settingsSchema.fields[visibleWhen.field];
      if (
        visibleWhen !== undefined &&
        value !== undefined &&
        !hasConfiguredValue(value, key) &&
        !visibleWhen.values.includes(
          readSelectValue(
            value,
            visibleWhen.field,
            controller && readProviderSettingsFormAnnotation(controller).options,
          ),
        )
      ) {
        return [];
      }
      if (isLocalAcp && key !== "source" && key !== "commandPath") return [];

      const annotatedTitle = readFieldAnnotationString(fieldSchema, "title");
      const annotatedDescription = readFieldAnnotationString(fieldSchema, "description");
      return [
        {
          key,
          control: formAnnotation.control ?? "text",
          label:
            isLocalAcp && key === "commandPath"
              ? "Executable"
              : annotatedTitle !== undefined
                ? packageFieldText(annotatedTitle)
                : titleizeFieldKey(key),
          ...(isLocalAcp && key === "commandPath"
            ? { description: "Executable name or path on this environment." }
            : annotatedDescription !== undefined
              ? { description: packageFieldText(annotatedDescription) }
              : {}),
          ...(isLocalAcp && key === "commandPath"
            ? { placeholder: "e.g. dsh" }
            : formAnnotation.placeholder !== undefined
              ? { placeholder: packageFieldText(formAnnotation.placeholder) }
              : {}),
          clearWhenEmpty: formAnnotation.clearWhenEmpty ?? "omit",
          ...(formAnnotation.descriptionLink
            ? {
                descriptionLink: {
                  label: packageFieldText(formAnnotation.descriptionLink.label),
                  href: formAnnotation.descriptionLink.href,
                },
              }
            : {}),
          ...(isSecretSetting(fieldSchema) ? { secret: true } : {}),
          ...(acceptsSecretReference(fieldSchema) ? { acceptsSecretReference: true } : {}),
          ...(formAnnotation.control === "switch"
            ? { defaultBooleanValue: readFieldBooleanDefault(fieldSchema) }
            : {}),
          accepts: fieldAcceptsString(fieldSchema),
          ...(formAnnotation.short ? { short: true } : {}),
          ...(formAnnotation.signIn ? { signIn: true } : {}),
          ...(formAnnotation.control === "select" && formAnnotation.options
            ? { options: formAnnotation.options }
            : {}),
        } satisfies ProviderSettingsFieldModel,
      ];
    });
}

let commandArgumentDraftId = 0;
/**
 * Editable rows seeded from a configured value. `seen` is the value the rows
 * were last reconciled against; `lastPublished` is what the rows last sent to
 * the owner, so its echo does not reseed rows (and drop their ids) mid-edit.
 */
export interface RowsDraft<V, R> {
  readonly rows: ReadonlyArray<R>;
  readonly seen: V;
  readonly lastPublished: V | undefined;
}

export function seedRowsDraft<V, R>(
  value: V,
  toRows: (value: V) => ReadonlyArray<R>,
): RowsDraft<V, R> {
  return { rows: toRows(value), seen: value, lastPublished: undefined };
}

/** Reseeds the rows when the configured value changes from outside this editor. */
export function reconcileRowsDraft<V, R>(
  draft: RowsDraft<V, R>,
  incoming: V,
  equal: (left: V, right: V) => boolean,
  toRows: (value: V) => ReadonlyArray<R>,
): RowsDraft<V, R> {
  if (draft.seen === incoming || equal(draft.seen, incoming)) return draft;
  const echo = draft.lastPublished !== undefined && equal(draft.lastPublished, incoming);
  return { rows: echo ? draft.rows : toRows(incoming), seen: incoming, lastPublished: undefined };
}

const makeCommandArgumentDraftRow = (value: string) => ({
  id: `provider-argument-${commandArgumentDraftId++}`,
  value,
});

// A reseed keeps the id of the next unclaimed row with the same value, so another tab's edit
// does not remount a row mid-typing and drop what it holds. A value that lost copies remounts:
// nothing says which copy went, so a deleted row's unfinished edit must not land on a survivor.
export function toCommandArgumentRows(
  args: ReadonlyArray<string>,
  previousRows: ReadonlyArray<{ readonly id: string; readonly value: string }> = [],
) {
  const count = (values: ReadonlyArray<string>, value: string) =>
    values.filter((candidate) => candidate === value).length;
  const previousValues = previousRows.map((row) => row.value);
  const unclaimed = previousRows.filter(
    (row) => count(previousValues, row.value) <= count(args, row.value),
  );
  return args.map((value) => {
    const match = unclaimed.findIndex((row) => row.value === value);
    const [previous] = match < 0 ? [] : unclaimed.splice(match, 1);
    return previous === undefined ? makeCommandArgumentDraftRow(value) : { id: previous.id, value };
  });
}

function commandArgumentsEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>) {
  return left.length === right.length && left.every((argument, index) => argument === right[index]);
}

function configuredCommandArgs(value: ProviderSettingsFormProps["value"]) {
  const configured =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>).commandArgs
      : undefined;
  return Array.isArray(configured)
    ? configured.filter((argument): argument is string => typeof argument === "string")
    : [];
}

/** For a single control in a settings row: a path, address or key needs the room. */
export const WIDE_SETTINGS_CONTROL_CLASSNAME =
  "w-full min-w-0 @min-[32rem]/settings-row:w-[min(24rem,50cqw)]";

/** Empties one field. */
export function ClearFieldButton({
  field,
  onClick,
}: {
  readonly field: string;
  readonly onClick: () => void;
}) {
  const { t } = useTranslation();
  const label = t("Clear {field}", { field });
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-muted"
          onClick={onClick}
          aria-label={label}
        >
          <XIcon className="size-3.5" />
        </Button>
      }
      label={label}
    />
  );
}

function ProviderCommandArguments({
  value,
  onChange,
}: Pick<ProviderSettingsFormProps, "value" | "onChange">) {
  const args = configuredCommandArgs(value);
  const [storedDraft, setDraft] = useState(() => seedRowsDraft(args, toCommandArgumentRows));
  const draft = reconcileRowsDraft(storedDraft, args, commandArgumentsEqual, (incoming) =>
    toCommandArgumentRows(incoming, storedDraft.rows),
  );
  if (draft !== storedDraft) setDraft(draft);
  const rows = draft.rows;
  const save = useSaveFeedback();
  const unsaved = !commandArgumentsEqual(
    rows.map((row) => row.value),
    args,
  );

  const updateArguments = (nextRows: typeof rows) => {
    const next = nextRows.map((row) => row.value);
    setDraft({ rows: nextRows, seen: draft.seen, lastPublished: next });
    const config =
      value !== null && typeof value === "object" ? { ...(value as Record<string, unknown>) } : {};
    save.track(onChange({ ...config, commandArgs: next }));
  };

  return (
    <ArgumentRows rows={rows} onChange={updateArguments} commitOnBlur>
      {({ title, description, addButton, list }) => (
        <SettingsRow
          title={
            <>
              {title}
              <SaveMark
                status={save.status === "failed" && !unsaved ? "idle" : save.status}
                onRetry={() => updateArguments(rows)}
              />
            </>
          }
          description={description}
          control={addButton}
        >
          {list && <div className="mt-3 min-w-0 pb-2">{list}</div>}
        </SettingsRow>
      )}
    </ArgumentRows>
  );
}

function readProviderConfigString(config: unknown, key: string): string {
  if (config === null || typeof config !== "object") return "";
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

function readProviderConfigBoolean(config: unknown, key: string, defaultValue = false): boolean {
  if (config === null || typeof config !== "object") return defaultValue;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "boolean" ? value : defaultValue;
}

export function nextProviderConfigWithFieldValue(
  config: unknown,
  field: ProviderSettingsFieldModel,
  value: string | boolean | SecretReference,
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};

  if (typeof value === "object") {
    base[field.key] = value;
    return base;
  }

  if (typeof value === "boolean") {
    const emptyBooleanValue = field.defaultBooleanValue ?? false;
    if (field.clearWhenEmpty === "omit" && value === emptyBooleanValue) {
      delete base[field.key];
    } else {
      base[field.key] = value;
    }
    return Object.keys(base).length > 0 ? base : undefined;
  }

  const trimmed = value.trim();
  if (field.clearWhenEmpty === "omit" && trimmed.length === 0) {
    delete base[field.key];
  } else if (field.accepts?.(value) !== false) {
    base[field.key] = value;
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

interface ProviderSettingsFormProps {
  readonly fieldKeys?: ReadonlyArray<string> | undefined;
  readonly definition: SettingsFormDefinition;
  readonly value: unknown;
  readonly idPrefix: string;
  readonly variant: "card" | "dialog" | "settings";
  /** Returning whether the change was saved shows it beside the field. */
  readonly onChange: (nextConfig: Record<string, unknown> | undefined) => SaveResult;
  /** Where the secret providers offered for `SettingsSecretValue` fields are configured. */
  readonly environmentId?: EnvironmentId | undefined;
  /** Only the fields that decide how it signs in, or only the others. All without it. */
  readonly part?: "signIn" | "launch" | undefined;
}

function SecretSettingsControl({
  field,
  value,
  inputId,
  descriptionId,
  environmentId,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly descriptionId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const sources = useSecretSources(environmentId);
  const saved =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)[field.key]
      : undefined;
  const reference = isSecretReference(saved) ? saved : undefined;
  const configured = reference !== undefined || (typeof saved === "string" && saved.length > 0);
  return (
    <div
      className={`flex items-start gap-2 ${WIDE_SETTINGS_CONTROL_CLASSNAME} max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11`}
    >
      <SecretSourceInput
        id={inputId}
        aria-describedby={descriptionId}
        aria-label={field.label}
        size="sm"
        className="min-w-0 flex-1"
        value={reference ?? ""}
        configured={reference === undefined && configured}
        sources={sources}
        onCommit={(next) => onChange(nextProviderConfigWithFieldValue(value, field, next))}
        onSecretChange={(secret) =>
          onChange(nextProviderConfigWithFieldValue(value, field, secret ?? ""))
        }
      />
      {configured ? (
        <ClearFieldButton
          field={field.label}
          onClick={() => onChange(nextProviderConfigWithFieldValue(value, field, ""))}
        />
      ) : null}
    </div>
  );
}

function ProviderSettingsSelect({
  field,
  value,
  inputId,
  size,
  className,
  fill = false,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly size: "sm" | "xs";
  readonly className?: string | undefined;
  readonly fill?: boolean;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const options = field.options ?? [];
  const fallback = options[0]?.value ?? "";
  const current = readSelectValue(value, field.key, options);
  const label = options.find((option) => option.value === current)?.label ?? current;
  return (
    <Select
      value={current}
      onValueChange={(next) => {
        if (typeof next !== "string") return;
        onChange(nextProviderConfigWithFieldValue(value, field, next === fallback ? "" : next));
      }}
    >
      <SelectTrigger
        id={inputId}
        size={size}
        className={className}
        fill={fill}
        aria-label={field.label}
      >
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProviderSettingsTextInput({
  field,
  value,
  invalid,
  inputId,
  descriptionId,
  onCommit,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: string;
  readonly invalid: boolean;
  readonly inputId: string;
  readonly descriptionId: string | undefined;
  readonly onCommit: (next: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`flex flex-col gap-1 ${
        field.short
          ? "w-full min-w-0 @min-[32rem]/settings-row:w-56"
          : WIDE_SETTINGS_CONTROL_CLASSNAME
      }`}
    >
      <DraftInput
        dir="ltr"
        id={inputId}
        aria-describedby={descriptionId}
        size="sm"
        type={field.control === "password" ? "password" : undefined}
        autoComplete={field.control === "password" ? "off" : undefined}
        value={value}
        placeholder={field.placeholder}
        onCommit={onCommit}
        aria-invalid={invalid || undefined}
        spellCheck={false}
      />
      {invalid ? (
        <p role="alert" className="text-2xs text-destructive">
          {t("Enter a valid value. It was not saved.")}
        </p>
      ) : null}
    </div>
  );
}

function FieldFrame(props: {
  readonly variant: ProviderSettingsFormProps["variant"];
  readonly children: ReactNode;
}) {
  if (props.variant === "card") {
    return <div>{props.children}</div>;
  }
  return <div className="grid gap-1.5">{props.children}</div>;
}

interface ProviderSettingsFieldRowProps {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly idPrefix: string;
  readonly variant: ProviderSettingsFormProps["variant"];
  readonly onChange: ProviderSettingsFormProps["onChange"];
  readonly environmentId: EnvironmentId | undefined;
}

function ProviderSettingsFieldRow({
  field,
  value,
  idPrefix,
  variant,
  onChange,
  environmentId,
}: ProviderSettingsFieldRowProps) {
  const inputId = `${idPrefix}-${field.key}`;
  const save = useSaveFeedback();
  const change = (next: Record<string, unknown> | undefined) => save.track(onChange(next));
  const persisted = readProviderConfigString(value, field.key);
  // Typed text the saved config does not have yet. It stays in the field until the config moves on.
  const [storedAttempt, setAttempt] = useState<{
    readonly persisted: string;
    readonly text: string;
    readonly invalid: boolean;
  } | null>(null);
  const attempt = storedAttempt?.persisted === persisted ? storedAttempt : null;
  if (storedAttempt !== null && attempt === null) setAttempt(null);
  const shownText =
    attempt !== null && (attempt.invalid || save.status !== "idle") ? attempt.text : persisted;
  const commitText = (text: string) => {
    const clears = field.clearWhenEmpty === "omit" && text.trim().length === 0;
    const invalid = !clears && field.accepts?.(text) === false;
    setAttempt({ persisted, text, invalid });
    if (invalid) save.track();
    else change(nextProviderConfigWithFieldValue(value, field, text));
  };
  const failedText = save.status === "failed" ? attempt?.text : undefined;
  const isText = field.control === "text" && !field.secret;
  const descriptionClassName =
    variant === "dialog"
      ? "text-2xs text-muted-foreground"
      : "mt-1 block text-xs text-muted-foreground";
  const label = (
    <span className="min-w-0 [overflow-wrap:anywhere] text-xs font-medium text-foreground">
      {field.label}
    </span>
  );
  const descriptionContent =
    field.description || field.descriptionLink ? (
      <>
        {field.description}
        {field.descriptionLink ? (
          <>
            {" "}
            <InlineButton
              className="max-w-full [--inline-button-white-space:normal] [overflow-wrap:anywhere]"
              render={
                <a href={field.descriptionLink.href} target="_blank" rel="noreferrer noopener" />
              }
            >
              {field.descriptionLink.label}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </InlineButton>
          </>
        ) : null}
      </>
    ) : null;
  const description = descriptionContent ? (
    <span className={descriptionClassName}>{descriptionContent}</span>
  ) : null;

  if (variant === "settings") {
    const descriptionId = descriptionContent ? `${inputId}-description` : undefined;
    const secretConfigured = field.secret === true && persisted.length > 0;
    const control =
      field.control === "switch" ? (
        <Switch
          checked={readProviderConfigBoolean(value, field.key, field.defaultBooleanValue)}
          onCheckedChange={(checked) =>
            change(nextProviderConfigWithFieldValue(value, field, Boolean(checked)))
          }
          aria-label={field.label}
          aria-describedby={descriptionId}
        />
      ) : field.control === "select" ? (
        <div className="min-w-0 w-full max-w-full @min-[32rem]/settings-row:w-56">
          <ProviderSettingsSelect
            fill
            field={field}
            value={value}
            inputId={inputId}
            size="sm"
            onChange={change}
          />
        </div>
      ) : field.control === "textarea" ? (
        <div className="w-full max-w-full @min-[32rem]/settings-row:w-[min(24rem,50cqw)]">
          <Textarea
            dir="ltr"
            id={inputId}
            aria-describedby={descriptionId}
            value={readProviderConfigString(value, field.key)}
            onChange={(event) =>
              change(nextProviderConfigWithFieldValue(value, field, event.target.value))
            }
            placeholder={field.placeholder}
            spellCheck={false}
          />
        </div>
      ) : field.acceptsSecretReference && environmentId !== undefined ? (
        <SecretSettingsControl
          field={field}
          value={value}
          inputId={inputId}
          descriptionId={descriptionId}
          environmentId={environmentId}
          onChange={change}
        />
      ) : field.secret ? (
        <div
          className={`flex items-center gap-2 ${WIDE_SETTINGS_CONTROL_CLASSNAME} max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11`}
        >
          <SecretInput
            id={inputId}
            aria-describedby={descriptionId}
            size="sm"
            className="min-w-0 flex-1"
            configured={secretConfigured}
            value=""
            onCommit={(next) => change(nextProviderConfigWithFieldValue(value, field, next))}
          />
          {secretConfigured ? (
            <ClearFieldButton
              field={field.label}
              onClick={() => change(nextProviderConfigWithFieldValue(value, field, ""))}
            />
          ) : null}
        </div>
      ) : (
        <ProviderSettingsTextInput
          field={field}
          value={shownText}
          invalid={attempt?.invalid === true}
          inputId={inputId}
          descriptionId={descriptionId}
          onCommit={commitText}
        />
      );

    return (
      <SettingsRow
        title={
          <>
            {field.control === "switch" ? (
              field.label
            ) : (
              <label htmlFor={inputId}>{field.label}</label>
            )}
            <SaveMark
              // Another client's write replaced the text that was not saved.
              status={isText && save.status === "failed" && attempt === null ? "idle" : save.status}
              onRetry={failedText === undefined ? undefined : () => commitText(failedText)}
            />
          </>
        }
        description={
          descriptionContent ? <span id={descriptionId}>{descriptionContent}</span> : undefined
        }
        control={control}
      />
    );
  }

  if (field.control === "switch") {
    return (
      <FieldFrame variant={variant}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            {label}
            {description}
          </div>
          <Switch
            checked={readProviderConfigBoolean(value, field.key, field.defaultBooleanValue)}
            onCheckedChange={(checked) =>
              onChange(nextProviderConfigWithFieldValue(value, field, Boolean(checked)))
            }
            aria-label={field.label}
          />
        </div>
      </FieldFrame>
    );
  }

  if (field.control === "select") {
    return (
      <FieldFrame variant={variant}>
        <label htmlFor={inputId} className={cn(variant === "card" && "block")}>
          {label}
          <div className={cn("min-w-0", cn("w-full", variant === "card" && "mt-1.5"))}>
            <ProviderSettingsSelect
              fill
              field={field}
              value={value}
              inputId={inputId}
              size="sm"
              onChange={onChange}
            />
          </div>
          {description}
        </label>
      </FieldFrame>
    );
  }

  if (field.control === "textarea") {
    return (
      <FieldFrame variant={variant}>
        <label htmlFor={inputId} className={cn(variant === "card" && "block")}>
          {label}
          <span className={cn("block", variant === "card" && "mt-1.5")}>
            <Textarea
              dir="ltr"
              id={inputId}
              value={readProviderConfigString(value, field.key)}
              onChange={(event) =>
                onChange(nextProviderConfigWithFieldValue(value, field, event.target.value))
              }
              placeholder={field.placeholder}
              spellCheck={false}
            />
          </span>
          {description}
        </label>
      </FieldFrame>
    );
  }

  const type = field.control === "password" ? "password" : undefined;
  const BufferedInput = field.secret ? SecretInput : DraftInput;
  const ControlledInput = field.secret ? SecretInput : Input;
  return (
    <FieldFrame variant={variant}>
      <label htmlFor={inputId} className={cn(variant === "card" && "block")}>
        {label}
        {variant === "card" ? (
          <BufferedInput
            dir="ltr"
            id={inputId}
            size="sm"
            className="mt-1.5"
            type={field.secret ? undefined : type}
            autoComplete={!field.secret && field.control === "password" ? "off" : undefined}
            value={readProviderConfigString(value, field.key)}
            onCommit={(next) => onChange(nextProviderConfigWithFieldValue(value, field, next))}
            placeholder={field.placeholder}
            spellCheck={false}
          />
        ) : (
          <ControlledInput
            dir="ltr"
            id={inputId}
            type={field.secret ? undefined : type}
            autoComplete={!field.secret && field.control === "password" ? "off" : undefined}
            value={readProviderConfigString(value, field.key)}
            onChange={(event) =>
              onChange(nextProviderConfigWithFieldValue(value, field, event.target.value))
            }
            placeholder={field.placeholder}
            spellCheck={false}
          />
        )}
        {description}
      </label>
    </FieldFrame>
  );
}

export function ProviderSettingsForm({
  fieldKeys,
  definition,
  value,
  idPrefix,
  variant,
  onChange,
  environmentId,
  part,
}: ProviderSettingsFormProps) {
  const { t } = useTranslation();
  const fields = deriveProviderSettingsFields(definition, value ?? {})
    .filter((field) => fieldKeys === undefined || fieldKeys.includes(field.key))
    .filter((field) => part === undefined || (field.signIn === true) === (part === "signIn"))
    .map((field) => ({
      ...field,
      label: t(field.label),
      description: field.description === undefined ? undefined : t(field.description),
      ...(field.descriptionLink && {
        descriptionLink: { ...field.descriptionLink, label: t(field.descriptionLink.label) },
      }),
      placeholder: field.placeholder === undefined ? undefined : t(field.placeholder),
      options: field.options?.map((option) => ({ ...option, label: t(option.label) })),
    }));
  const isLocalAcp =
    part !== "signIn" &&
    definition.driverKind === "acpRegistry" &&
    readProviderConfigString(value, "source") === "local";

  if (fields.length === 0) {
    return null;
  }

  return (
    <>
      {fields.map((field) => (
        <ProviderSettingsFieldRow
          key={field.key}
          field={field}
          value={value}
          idPrefix={idPrefix}
          variant={variant}
          onChange={onChange}
          environmentId={environmentId}
        />
      ))}
      {isLocalAcp ? <ProviderCommandArguments value={value} onChange={onChange} /> : null}
    </>
  );
}
