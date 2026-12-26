import type { ProviderInstanceEnvironmentVariable, SecretReference } from "@t3tools/contracts";
import type { ProviderSignInKey } from "@t3tools/provider-core/client";
import { LockIcon, LockOpenIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type SecretSource, SecretSourceInput } from "./SecretSourceInput";
import { ClearFieldButton, WIDE_SETTINGS_CONTROL_CLASSNAME } from "./ProviderSettingsForm";
import { reconcileRowsDraft, seedRowsDraft, type RowsDraft } from "./ProviderSettingsForm";
import { SaveMark, type SaveResult, useSaveFeedback } from "./SaveFeedback";
import { SettingsRow } from "./settingsLayout";

type Environment = ReadonlyArray<ProviderInstanceEnvironmentVariable>;

const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export const ENVIRONMENT_VARIABLE_NAME_PLACEHOLDER = "VARIABLE_NAME";
const DRAFT_ROW_ID_PREFIX = "provider-env-";
let draftRowId = 0;
let savedRowId = 0;

export type EnvironmentDraftRow = {
  readonly id: string;
  readonly name: string;
  readonly value: ProviderInstanceEnvironmentVariable["value"];
  readonly sensitive: boolean;
  readonly valueRedacted?: boolean;
};

type EnvironmentDraft = RowsDraft<Environment, EnvironmentDraftRow>;

const makeEnvironmentDraftRow = (): EnvironmentDraftRow => ({
  id: `${DRAFT_ROW_ID_PREFIX}${draftRowId++}`,
  name: "",
  value: "",
  sensitive: true,
});

function environmentRowBlocksPublish(row: EnvironmentDraftRow): boolean {
  const name = row.name.trim();
  if (ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) return false;
  return (
    name.length > 0 || row.value !== "" || row.sensitive !== true || row.valueRedacted === true
  );
}

function toEnvironmentDraftRows(
  environment: Environment,
  previousRows: ReadonlyArray<EnvironmentDraftRow> = [],
): ReadonlyArray<EnvironmentDraftRow> {
  const unclaimed = [...previousRows];
  return environment.map((variable) => {
    const match = unclaimed.findIndex((row) => row.name === variable.name);
    const [previous] = match < 0 ? [] : unclaimed.splice(match, 1);
    return {
      id: previous?.id ?? `saved-env-${savedRowId++}`,
      name: variable.name,
      value: variable.value,
      sensitive: variable.sensitive,
      ...(variable.valueRedacted !== undefined ? { valueRedacted: variable.valueRedacted } : {}),
    };
  });
}

function environmentValuesEqual(
  left: ProviderInstanceEnvironmentVariable["value"],
  right: ProviderInstanceEnvironmentVariable["value"],
): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  return left.provider === right.provider && left.reference === right.reference;
}

function providerEnvironmentsEqual(left: Environment, right: Environment): boolean {
  return (
    left.length === right.length &&
    left.every((variable, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        variable.name === other.name &&
        environmentValuesEqual(variable.value, other.value) &&
        variable.sensitive === other.sensitive &&
        variable.valueRedacted === other.valueRedacted
      );
    })
  );
}

const seedEnvironmentDraft = (environment: Environment): EnvironmentDraft =>
  seedRowsDraft(environment, toEnvironmentDraftRows);

function reconcileEnvironmentDraft(
  stored: EnvironmentDraft,
  environment: Environment,
): EnvironmentDraft {
  const draft = reconcileRowsDraft(stored, environment, providerEnvironmentsEqual, (incoming) =>
    toEnvironmentDraftRows(incoming, stored.rows),
  );
  if (draft.rows === stored.rows) return draft;
  const acknowledged = new Set(stored.seen.map((variable) => variable.name));
  const unpublished = stored.rows.filter(
    (row) =>
      row.id.startsWith(DRAFT_ROW_ID_PREFIX) &&
      !acknowledged.has(row.name) &&
      !draft.rows.some((incoming) => incoming.name === row.name),
  );
  return unpublished.length > 0 ? { ...draft, rows: [...draft.rows, ...unpublished] } : draft;
}

function publishEnvironmentRows(rows: ReadonlyArray<EnvironmentDraftRow>): Environment | null {
  const published: ProviderInstanceEnvironmentVariable[] = [];
  for (const row of rows) {
    if (environmentRowBlocksPublish(row)) return null;
    const name = row.name.trim();
    if (!ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) continue;
    const { id: _id, ...rest } = row;
    published.push({ ...rest, name });
  }
  return published;
}

const patchEnvironmentRow = (
  row: EnvironmentDraftRow,
  patch: Partial<Omit<EnvironmentDraftRow, "id">>,
): EnvironmentDraftRow => ({
  ...row,
  ...patch,
  ...(patch.value !== undefined ? { valueRedacted: false } : {}),
});

function withEnvironmentRowSecret(
  row: EnvironmentDraftRow,
  secret: SecretReference | undefined,
): EnvironmentDraftRow {
  const { valueRedacted: _valueRedacted, ...rest } = row;
  return { ...rest, value: secret ?? "" };
}

function environmentVariableIssueText(
  issue: "name" | "managed",
  managedReason: string | undefined,
  t: (key: string) => string,
): string {
  if (issue === "managed") return managedReason ?? t("Your organization manages this variable.");
  return t("Use letters, numbers, and underscores for the name, and don't start with a number.");
}

export function readProviderEnvironmentVariable(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  name: string,
): ProviderInstanceEnvironmentVariable | undefined {
  return environment?.find((variable) => variable.name === name);
}

/** The key a provider can use in place of a sign-in. It takes the account's row while in use. */
export function ProviderSignInKeyRow({
  signInKey,
  variable,
  managedReason,
  readOnly,
  secretSources,
  onChange,
  onSecretChange,
  onClose,
}: {
  /** From `signInKeyText`. */
  readonly signInKey: ProviderSignInKey;
  readonly variable: ProviderInstanceEnvironmentVariable | undefined;
  readonly managedReason: string | undefined;
  readonly readOnly: boolean;
  readonly secretSources: ReadonlyArray<SecretSource>;
  readonly onChange: (value: string) => SaveResult;
  readonly onSecretChange: (secret: SecretReference | undefined) => SaveResult;
  /** Goes back to signing in, removing the key if one is set. */
  readonly onClose: () => SaveResult;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const save = useSaveFeedback();
  return (
    <SettingsRow
      title={
        <>
          <label htmlFor={inputId}>{signInKey.label}</label>
          <SaveMark status={save.status} />
        </>
      }
      description={
        managedReason === undefined ? (
          signInKey.description
        ) : (
          <>
            {signInKey.description}
            {signInKey.description ? " " : null}
            {managedReason}
          </>
        )
      }
      control={
        <div
          inert={readOnly}
          className={cn(
            "flex items-start gap-2",
            WIDE_SETTINGS_CONTROL_CLASSNAME,
            readOnly && "opacity-50 select-none",
          )}
        >
          <SecretSourceInput
            id={inputId}
            size="sm"
            className="min-w-0 flex-1"
            value={variable === undefined || variable.valueRedacted ? "" : variable.value}
            onCommit={(next) => save.track(onChange(next))}
            placeholder={signInKey.placeholder}
            configured={variable?.valueRedacted === true}
            spellCheck={false}
            autoFocus={variable === undefined}
            aria-label={signInKey.label}
            sources={secretSources}
            onSecretChange={(secret) => save.track(onSecretChange(secret))}
          />
          {variable === undefined ? (
            <Button size="sm" variant="ghost" onClick={onClose}>
              {t("Cancel")}
            </Button>
          ) : (
            <ClearFieldButton field={signInKey.label} onClick={() => save.track(onClose())} />
          )}
        </div>
      }
    />
  );
}

function EnvironmentVariableRow({
  variable,
  number,
  focusName,
  duplicate,
  managed,
  secretSources,
  onChange,
  onSecretChange,
  onRemove,
}: {
  readonly variable: EnvironmentDraftRow;
  readonly number: number;
  readonly focusName: boolean;
  readonly duplicate: boolean;
  readonly managed: ProviderEnvironmentSectionProps["managed"];
  readonly secretSources: ReadonlyArray<SecretSource>;
  readonly onChange: (patch: Partial<Omit<EnvironmentDraftRow, "id">>) => void;
  readonly onSecretChange: (secret: SecretReference | undefined) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useTranslation();
  const messageId = useId();
  const [refusedName, setRefusedName] = useState(false);
  const stored = variable.valueRedacted === true;
  const label = variable.name || number;
  const unnamed = variable.name.trim() === "";
  const blocks = environmentRowBlocksPublish(variable);
  const problem = refusedName
    ? environmentVariableIssueText("managed", managed?.reason, t)
    : !blocks
      ? null
      : unnamed
        ? t("Not saved yet. Enter a name.")
        : environmentVariableIssueText("name", undefined, t);
  const hint =
    problem ??
    (unnamed
      ? t("Not saved yet. Enter a name.")
      : duplicate
        ? t("Another variable has this name. Only the last one is used.")
        : null);

  const commitName = (text: string) => {
    const name = text.trim();
    // A row named like a pinned variable renders as the policy's, with no way to edit or remove it.
    const refused = managed?.names.has(name) === true;
    setRefusedName(refused);
    if (!refused) onChange({ name });
  };
  const valueProps = {
    size: "sm",
    font: "mono",
    value: stored || typeof variable.value !== "string" ? "" : variable.value,
    onCommit: (value: string) => onChange({ value }),
    placeholder: t("value"),
    spellCheck: false,
    "aria-label": t("Environment variable value {number}", { number }),
  } as const;

  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 flex-wrap items-start gap-1.5 @min-[32rem]/settings-row:flex-nowrap">
        <div className="w-full min-w-0 @min-[32rem]/settings-row:w-2/5 @min-[32rem]/settings-row:shrink-0">
          <DraftInput
            size="sm"
            font="mono"
            value={variable.name}
            onCommit={commitName}
            autoFocus={focusName}
            autoComplete="off"
            disabled={stored}
            placeholder={ENVIRONMENT_VARIABLE_NAME_PLACEHOLDER}
            spellCheck={false}
            aria-label={t("Environment variable name {number}", { number })}
            aria-invalid={(!stored && problem !== null) || undefined}
            aria-describedby={hint === null ? undefined : messageId}
          />
        </div>
        {variable.sensitive ? (
          <SecretSourceInput
            {...valueProps}
            value={stored ? "" : variable.value}
            configured={stored}
            sources={secretSources}
            onSecretChange={onSecretChange}
          >
            {({ source, value }) => (
              <>
                {source}
                {value}
              </>
            )}
          </SecretSourceInput>
        ) : (
          <div className="min-w-0 flex-1">
            <DraftInput {...valueProps} autoComplete="off" />
          </div>
        )}
        {typeof variable.value === "string" ? (
          <SharedTooltipTrigger
            render={
              <span className="inline-flex">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost-muted"
                  disabled={stored}
                  onClick={() => {
                    const sensitive = !variable.sensitive;
                    onChange({
                      sensitive,
                      ...(sensitive && variable.valueRedacted === undefined
                        ? {}
                        : { valueRedacted: sensitive ? variable.valueRedacted : false }),
                    });
                  }}
                  aria-pressed={variable.sensitive}
                  aria-label={t("Mark environment variable {name} as sensitive", { name: label })}
                >
                  {variable.sensitive ? (
                    <LockIcon className="size-3.5" />
                  ) : (
                    <LockOpenIcon className="size-3.5" />
                  )}
                </Button>
              </span>
            }
            label={
              stored
                ? t("Saved as a secret. Enter a new value to make it plain text.")
                : variable.sensitive
                  ? t("Secret. Click to make it plain text that stays visible.")
                  : t("Plain text. Click to make it a secret that is hidden once saved.")
            }
          />
        ) : (
          <span className="hidden size-7 shrink-0 @min-[32rem]/settings-row:block" />
        )}
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              onClick={onRemove}
              aria-label={t("Remove environment variable {name}", { name: label })}
            >
              <XIcon className="size-3.5" />
            </Button>
          }
          label={t("Remove variable")}
        />
      </div>
      {hint === null ? null : (
        <p
          id={messageId}
          role={problem === null ? undefined : "alert"}
          className={
            problem === null ? "text-2xs text-muted-foreground" : "text-2xs text-destructive"
          }
        >
          {hint}
        </p>
      )}
    </div>
  );
}

interface ProviderEnvironmentSectionProps {
  readonly environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>;
  /** Returning whether the change was saved shows it beside the title. */
  readonly onChange: (
    environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  ) => SaveResult;
  /** Variables an administrator's policy pins: listed by name, never editable or removable. */
  readonly managed?: { readonly names: ReadonlySet<string>; readonly reason: string } | undefined;
  readonly secretSources?: ReadonlyArray<SecretSource>;
}

export function ProviderEnvironmentSection(props: ProviderEnvironmentSectionProps) {
  const { t } = useTranslation();
  const save = useSaveFeedback();
  const [addedId, setAddedId] = useState<string | null>(null);
  const [storedDraft, setDraft] = useState(() => seedEnvironmentDraft(props.environment));
  const draft = reconcileEnvironmentDraft(storedDraft, props.environment);
  if (draft !== storedDraft) setDraft(draft);
  const rows = draft.rows;

  /** The variables save as one list, so one row that can't be saved holds back the others. */
  const updateRows = (nextRows: ReadonlyArray<EnvironmentDraftRow>) => {
    const published = publishEnvironmentRows(nextRows);
    if (published === null) {
      setDraft({ ...draft, rows: nextRows });
      return;
    }
    setDraft({ rows: nextRows, seen: draft.seen, lastPublished: published });
    save.track(props.onChange(published));
  };
  const updateRow = (id: string, update: (row: EnvironmentDraftRow) => EnvironmentDraftRow) =>
    updateRows(rows.map((row) => (row.id === id ? update(row) : row)));

  const addVariable = () => {
    const added = makeEnvironmentDraftRow();
    setAddedId(added.id);
    setDraft({ ...draft, rows: [...rows, added] });
  };

  const publishable = publishEnvironmentRows(rows);
  const failed =
    save.status === "failed" &&
    publishable !== null &&
    !providerEnvironmentsEqual(publishable, props.environment);

  return (
    <SettingsRow
      title={
        <>
          {t("Environment variables")}
          <SaveMark
            status={save.status === "failed" && !failed ? "idle" : save.status}
            onRetry={() => updateRows(rows)}
          />
        </>
      }
      description={t("Set each time this provider starts, for example an API key or a base URL.")}
      control={
        <Button type="button" size="sm" variant="outline" onClick={addVariable}>
          <PlusIcon />
          {t("Add variable")}
        </Button>
      }
    >
      {rows.length > 0 ? (
        <div className="mt-3 min-w-0 space-y-3 pb-2 @min-[32rem]/settings-row:space-y-2">
          {rows.map((variable, index) =>
            props.managed?.names.has(variable.name) ? (
              <div key={variable.id} className="flex min-w-0 flex-wrap items-center gap-1.5">
                <code className="min-w-0 truncate text-xs @min-[32rem]/settings-row:w-2/5 @min-[32rem]/settings-row:shrink-0">
                  {variable.name}
                </code>
                <span className="text-xs text-muted-foreground">{props.managed.reason}</span>
              </div>
            ) : (
              <EnvironmentVariableRow
                key={variable.id}
                variable={variable}
                number={index + 1}
                focusName={variable.id === addedId}
                duplicate={rows.some((row, at) => at !== index && row.name === variable.name)}
                managed={props.managed}
                secretSources={props.secretSources ?? []}
                onChange={(patch) =>
                  updateRow(variable.id, (row) => patchEnvironmentRow(row, patch))
                }
                onSecretChange={(secret) =>
                  updateRow(variable.id, (row) => withEnvironmentRowSecret(row, secret))
                }
                onRemove={() => updateRows(rows.filter((row) => row.id !== variable.id))}
              />
            ),
          )}
          {publishable === null && rows.length > 1 ? (
            <p className="text-xs text-muted-foreground">
              {t("Changes to the other variables are saved once the marked one is fixed.")}
            </p>
          ) : null}
          {rows.some((row) => row.valueRedacted === true) ? (
            <p className="text-xs text-muted-foreground">
              {t("To rename a saved secret or make it plain text, enter its value again.")}
            </p>
          ) : null}
        </div>
      ) : null}
    </SettingsRow>
  );
}
