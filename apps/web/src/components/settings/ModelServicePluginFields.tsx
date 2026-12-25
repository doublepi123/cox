import {
  isSecretReference,
  type EnvironmentId,
  type ModelServicePluginField,
  type ModelServicePluginInfo,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { XIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

const inputClass =
  "min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 font-normal";

type PluginConfig = Readonly<Record<string, unknown>>;
type PluginSecrets = Readonly<Record<string, SettingsSecretValue>>;

export function pluginConfigDefaults(
  plugin: Pick<ModelServicePluginInfo, "configSchema">,
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(plugin.configSchema?.properties ?? {})) {
    if (field.secret === true || field.default === undefined) continue;
    config[key] = field.default;
  }
  return config;
}

export function pluginConfigComplete(
  plugin: Pick<ModelServicePluginInfo, "configSchema">,
  config: PluginConfig,
  secrets: PluginSecrets,
): boolean {
  const schema = plugin.configSchema;
  if (schema === undefined) return true;
  const required = new Set(schema.required ?? []);
  for (const [key, field] of Object.entries(schema.properties)) {
    if (field.secret === true) {
      const value = secrets[key];
      const present = isSecretReference(value) || (typeof value === "string" && value.length > 0);
      if (required.has(key) && !present) return false;
      continue;
    }
    const value = config[key];
    if (value !== undefined) {
      if (field.type === "string" && typeof value !== "string") return false;
      if (field.type === "boolean" && typeof value !== "boolean") return false;
      if (field.type === "integer" && (typeof value !== "number" || !Number.isSafeInteger(value)))
        return false;
      if (field.type === "number" && (typeof value !== "number" || !Number.isFinite(value)))
        return false;
    }
    if (required.has(key) && (value === undefined || value === "") && field.default === undefined)
      return false;
  }
  return true;
}

function fieldVisible(
  field: ModelServicePluginField,
  properties: Readonly<Record<string, ModelServicePluginField>>,
  config: PluginConfig,
): boolean {
  if (field.visibleWhen === undefined) return true;
  return Object.entries(field.visibleWhen).every(([key, expected]) => {
    const raw = config[key];
    const controller = properties[key];
    const value =
      raw !== undefined
        ? raw
        : controller?.default !== undefined
          ? controller.default
          : controller?.type === "boolean"
            ? false
            : undefined;
    return value === expected || String(value) === String(expected);
  });
}

function withConfigValue(
  config: PluginConfig,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const next = { ...config };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

function parseNumberInput(value: string, type: "integer" | "number"): unknown {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  if (type === "integer")
    return Number.isSafeInteger(parsed) && /^[-+]?\d+$/.test(trimmed) ? parsed : value;
  return Number.isFinite(parsed) ? parsed : value;
}

function SecretPluginField({
  id,
  fieldKey,
  field,
  environmentId,
  secrets,
  disabled,
  required,
  onChange,
}: {
  readonly id: string;
  readonly fieldKey: string;
  readonly field: ModelServicePluginField;
  readonly environmentId: EnvironmentId;
  readonly secrets: PluginSecrets;
  readonly disabled: boolean;
  readonly required: boolean;
  readonly onChange: (next: PluginSecrets) => void;
}) {
  const { t } = useTranslation();
  const sources = useSecretSources(environmentId);
  const label = field.title?.trim() || fieldKey;
  const saved = secrets[fieldKey];
  const reference = isSecretReference(saved) ? saved : undefined;
  const configured = reference !== undefined || (typeof saved === "string" && saved.length > 0);
  const descriptionId = field.description === undefined ? undefined : `${id}-description`;
  const setSecret = (value: SettingsSecretValue) => onChange({ ...secrets, [fieldKey]: value });
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <label htmlFor={id} className="min-w-0">
        {label}
      </label>
      <div className="flex min-w-0 items-start gap-2">
        <SecretSourceInput
          id={id}
          aria-label={label}
          aria-describedby={descriptionId}
          size="sm"
          className="min-w-0 flex-1"
          value={reference ?? ""}
          configured={reference === undefined && configured}
          disabled={disabled}
          required={required}
          sources={sources}
          placeholder={field.placeholder}
          onCommit={(next) => setSecret(next)}
          onSecretChange={(secret) => setSecret(secret ?? "")}
        />
        {configured ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-destructive"
            disabled={disabled}
            aria-label={t("Clear {name}", { name: label })}
            onClick={() => setSecret("")}
          >
            <XIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {field.description ? (
        <p id={descriptionId} className="text-xs leading-relaxed font-normal text-muted-foreground">
          {field.description}
        </p>
      ) : null}
    </div>
  );
}

function PluginField({
  id,
  fieldKey,
  field,
  properties,
  environmentId,
  config,
  secrets,
  disabled,
  required,
  onConfigChange,
  onSecretsChange,
}: {
  readonly id: string;
  readonly fieldKey: string;
  readonly field: ModelServicePluginField;
  readonly properties: Readonly<Record<string, ModelServicePluginField>>;
  readonly environmentId: EnvironmentId;
  readonly config: PluginConfig;
  readonly secrets: PluginSecrets;
  readonly disabled: boolean;
  readonly required: boolean;
  readonly onConfigChange: (next: PluginConfig) => void;
  readonly onSecretsChange: (next: PluginSecrets) => void;
}) {
  const { t } = useTranslation();
  if (!fieldVisible(field, properties, config)) return null;
  if (field.secret === true)
    return (
      <SecretPluginField
        id={id}
        fieldKey={fieldKey}
        field={field}
        environmentId={environmentId}
        secrets={secrets}
        disabled={disabled}
        required={required}
        onChange={onSecretsChange}
      />
    );
  const label = field.title?.trim() || fieldKey;
  const descriptionId = field.description === undefined ? undefined : `${id}-description`;
  const raw = config[fieldKey];
  if (field.type === "boolean") {
    const checked = typeof raw === "boolean" ? raw : field.default === true;
    return (
      <div className="grid min-w-0 gap-1 text-sm">
        <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 font-medium">
          <Checkbox
            checked={checked}
            disabled={disabled}
            onCheckedChange={(next) =>
              onConfigChange(withConfigValue(config, fieldKey, next === true))
            }
          />
          <span className="min-w-0 break-words">{label}</span>
        </label>
        {field.description ? (
          <p id={descriptionId} className="text-xs leading-relaxed text-muted-foreground">
            {field.description}
          </p>
        ) : null}
      </div>
    );
  }
  const value =
    raw !== undefined
      ? String(raw)
      : field.type === "string" && field.enum !== undefined && field.default !== undefined
        ? String(field.default)
        : "";
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <label htmlFor={id} className="min-w-0">
        {label}
      </label>
      {field.type === "string" && field.enum !== undefined ? (
        <select
          id={id}
          aria-describedby={descriptionId}
          className={inputClass}
          value={value}
          disabled={disabled}
          required={required && field.default === undefined}
          onChange={(event) =>
            onConfigChange(
              withConfigValue(
                config,
                fieldKey,
                event.target.value === "" ? undefined : event.target.value,
              ),
            )
          }
        >
          <option value="">{t("Select an option")}</option>
          {field.enum.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <Input
          id={id}
          aria-describedby={descriptionId}
          value={value}
          disabled={disabled}
          required={required}
          placeholder={
            field.placeholder ?? (field.default !== undefined ? String(field.default) : undefined)
          }
          inputMode={
            field.type === "integer" ? "numeric" : field.type === "number" ? "decimal" : undefined
          }
          onChange={(event) =>
            onConfigChange(
              withConfigValue(
                config,
                fieldKey,
                field.type === "string"
                  ? event.target.value
                  : parseNumberInput(
                      event.target.value,
                      field.type === "integer" ? "integer" : "number",
                    ),
              ),
            )
          }
        />
      )}
      {field.description ? (
        <p id={descriptionId} className="text-xs leading-relaxed font-normal text-muted-foreground">
          {field.description}
        </p>
      ) : null}
    </div>
  );
}

export function ModelServicePluginFields({
  plugin,
  environmentId,
  config,
  secrets,
  disabled = false,
  onConfigChange,
  onSecretsChange,
}: {
  readonly plugin: ModelServicePluginInfo;
  readonly environmentId: EnvironmentId;
  readonly config: PluginConfig;
  readonly secrets: PluginSecrets;
  readonly disabled?: boolean;
  readonly onConfigChange: (config: PluginConfig) => void;
  readonly onSecretsChange: (secrets: PluginSecrets) => void;
}) {
  const baseId = useId();
  const schema = plugin.configSchema;
  if (schema === undefined) return null;
  const required = new Set(schema.required ?? []);
  const entries = Object.entries(schema.properties)
    .map(([key, field], index) => ({ key, field, index }))
    .toSorted((left, right) => {
      const leftOrder = left.field.order;
      const rightOrder = right.field.order;
      if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder)
        return leftOrder - rightOrder;
      if (leftOrder !== undefined && rightOrder === undefined) return -1;
      if (leftOrder === undefined && rightOrder !== undefined) return 1;
      return left.index - right.index;
    });
  if (entries.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-4">
      {entries.map(({ key, field }) => (
        <PluginField
          key={key}
          id={`${baseId}-${key}`}
          fieldKey={key}
          field={field}
          properties={schema.properties}
          environmentId={environmentId}
          config={config}
          secrets={secrets}
          disabled={disabled}
          required={required.has(key)}
          onConfigChange={onConfigChange}
          onSecretsChange={onSecretsChange}
        />
      ))}
    </div>
  );
}

export function ModelServicePluginPermissions({
  plugin,
}: {
  readonly plugin: ModelServicePluginInfo;
}) {
  const { t } = useTranslation();
  const hosts = plugin.permissions.allowedHosts;
  const environment = plugin.permissions.allowedEnv;
  return (
    <fieldset className="min-w-0 space-y-2 rounded-lg border border-border/60 bg-muted/25 p-3">
      <legend className="px-1 text-sm font-medium">{t("Plugin permissions")}</legend>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          "Cox forwards requests only to these hosts and passes only these environment variables. The plugin runs without a sandbox. Use only plugins you trust.",
        )}
      </p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-muted-foreground">{t("Allowed hosts")}</p>
          {hosts.length ? (
            <ul aria-label={t("Allowed hosts")} className="grid min-w-0 gap-1">
              {hosts.map((host) => (
                <li key={host} className="min-w-0">
                  <label className="flex min-h-7 min-w-0 items-center gap-2 text-sm">
                    <Checkbox checked disabled onCheckedChange={() => undefined} />
                    <span className="min-w-0 font-mono text-xs break-all">{host}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("None")}</p>
          )}
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Allowed environment variables")}
          </p>
          {environment.length ? (
            <ul aria-label={t("Allowed environment variables")} className="grid min-w-0 gap-1">
              {environment.map((name) => (
                <li key={name} className="min-w-0">
                  <label className="flex min-h-7 min-w-0 items-center gap-2 text-sm">
                    <Checkbox checked disabled onCheckedChange={() => undefined} />
                    <span className="min-w-0 font-mono text-xs break-all">{name}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("None")}</p>
          )}
        </div>
      </div>
    </fieldset>
  );
}
