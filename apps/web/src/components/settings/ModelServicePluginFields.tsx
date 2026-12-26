import {
  isSecretReference,
  type EnvironmentId,
  type ModelServicePluginField,
  type ModelServicePluginInfo,
  type ModelServicePluginOption,
  type ModelServiceId,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { ArrowDownIcon, ArrowUpIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useTranslation } from "../../i18n";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

const inputClass =
  "min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 font-normal";

type PluginConfig = Readonly<Record<string, unknown>>;
type PluginSecrets = Readonly<Record<string, SettingsSecretValue>>;
type PluginOptionDependency = string | number | boolean | readonly string[];
type PluginOptionDependencies = Readonly<Record<string, PluginOptionDependency>>;

const OPTION_DEPENDENCY_DEBOUNCE_MS = 250;

function pluginFieldOptions(field: ModelServicePluginField): readonly ModelServicePluginOption[] {
  return field.enumOptions ?? (field.enum ?? []).map((value) => ({ value, label: value }));
}

function pluginOptionDependencies(
  field: ModelServicePluginField,
  properties: Readonly<Record<string, ModelServicePluginField>>,
  config: PluginConfig,
): PluginOptionDependencies | undefined {
  if (field.dependsOn === undefined) return undefined;
  const dependencies: Record<string, PluginOptionDependency> = {};
  for (const key of field.dependsOn) {
    const declaration = properties[key];
    if (declaration === undefined || declaration.secret === true) continue;
    const value = config[key];
    if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      dependencies[key] = value;
    } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      dependencies[key] = [...value];
    }
  }
  return dependencies;
}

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
      if (
        field.type === "array" &&
        (!Array.isArray(value) ||
          value.some((item) => typeof item !== "string" || !item.trim()) ||
          new Set(value).size !== value.length)
      )
        return false;
      if (field.type === "string" && typeof value !== "string") return false;
      if (field.type === "boolean" && typeof value !== "boolean") return false;
      if (field.type === "integer" && (typeof value !== "number" || !Number.isSafeInteger(value)))
        return false;
      if (field.type === "number" && (typeof value !== "number" || !Number.isFinite(value)))
        return false;
      const options = field.enumOptions;
      if (options !== undefined && field.optionsSource !== "dynamic") {
        const selected = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
        if (
          selected.some(
            (item) =>
              item !== "" &&
              !options.some((option) => option.value === item && option.disabled !== true),
          )
        )
          return false;
      }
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

function OptionField({
  field,
  fieldKey,
  environmentId,
  serviceId,
  dependencies,
  raw,
  disabled,
  required,
  onChange,
}: {
  readonly field: ModelServicePluginField;
  readonly fieldKey: string;
  readonly environmentId: EnvironmentId;
  readonly serviceId: ModelServiceId | undefined;
  readonly dependencies: PluginOptionDependencies | undefined;
  readonly raw: unknown;
  readonly disabled: boolean;
  readonly required: boolean;
  readonly onChange: (value: string | readonly string[] | undefined) => void;
}) {
  const { t } = useTranslation();
  const plugin = useAtomCommand(serverEnvironment.modelServicePlugin, { reportFailure: false });
  const dynamic = field.optionsSource === "dynamic";
  const [outcome, setOutcome] = useState<{
    readonly key: string;
    readonly result: readonly ModelServicePluginOption[] | null;
    readonly failed: boolean;
  }>();
  const [refresh, setRefresh] = useState(0);
  const latestRequest = useRef(0);
  const previousDependencies = useRef<string | undefined>(undefined);
  const dependenciesKey = JSON.stringify(dependencies ?? {});
  const requestKey = JSON.stringify([serviceId ?? null, dependenciesKey, refresh]);
  const result = outcome?.result;
  const failed = outcome?.key === requestKey && outcome.failed;
  const loading = dynamic && serviceId !== undefined && outcome?.key !== requestKey;
  const descriptionId = useId();
  const request = useEffectEvent((serviceId: ModelServiceId) =>
    plugin({
      environmentId,
      input: {
        action: "config.options",
        serviceId,
        field: fieldKey,
        ...(dependencies === undefined ? {} : { dependencies }),
      },
    }),
  );
  useEffect(() => {
    if (!dynamic || !serviceId) return;
    const dependenciesChanged =
      previousDependencies.current !== undefined &&
      previousDependencies.current !== dependenciesKey;
    previousDependencies.current = dependenciesKey;
    const requestId = ++latestRequest.current;
    let active = true;
    const run = () => {
      void request(serviceId)
        .then((response) => {
          if (!active || latestRequest.current !== requestId) return;
          if (response._tag === "Success" && response.value.options !== undefined) {
            setOutcome({ key: requestKey, result: response.value.options, failed: false });
          } else {
            setOutcome((current) => ({
              key: requestKey,
              result: current?.result ?? null,
              failed: true,
            }));
          }
        })
        .catch(() => {
          if (!active || latestRequest.current !== requestId) return;
          setOutcome((current) => ({
            key: requestKey,
            result: current?.result ?? null,
            failed: true,
          }));
        });
    };
    const timeout = dependenciesChanged
      ? window.setTimeout(run, OPTION_DEPENDENCY_DEBOUNCE_MS)
      : undefined;
    if (timeout === undefined) run();
    return () => {
      active = false;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [dynamic, serviceId, dependenciesKey, requestKey]);
  const label = field.title?.trim() || fieldKey;
  const options: readonly ModelServicePluginOption[] = dynamic
    ? (result ?? [])
    : pluginFieldOptions(field);
  const saved = raw ?? field.default;
  const selected: string[] = Array.isArray(saved)
    ? saved.filter((v): v is string => typeof v === "string")
    : typeof saved === "string"
      ? [saved]
      : [];
  const ordered = field.widget === "ordered-list";
  const lookup = new Map(options.map((option) => [option.value, option]));
  const optionsResolved = !dynamic || Array.isArray(result);
  const stale = new Set(optionsResolved ? selected.filter((value) => !lookup.has(value)) : []);
  const keys = new Set(selected);
  const rows = [
    ...selected
      .filter((value) => ordered || !lookup.has(value))
      .map(
        (value) =>
          lookup.get(value) ?? {
            value,
            label: value,
            ...(stale.has(value) ? { description: t("Not available") } : {}),
            disabled: stale.has(value),
          },
      ),
    ...options.filter((option) => !ordered || !keys.has(option.value)),
  ];
  const move = (from: number, to: number) => {
    const next = [...selected];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  const unavailable = dynamic && (!serviceId || result === undefined);
  const selectedOption = rows.find((option) => option.value === selected[0]);
  const optionDescriptionId = selectedOption?.description ? `${descriptionId}-option` : undefined;
  const describedBy =
    [field.description ? `${descriptionId}-field` : undefined, optionDescriptionId]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <fieldset className="min-w-0 space-y-1 text-sm">
      <legend className="sr-only">{label}</legend>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="font-medium [overflow-wrap:anywhere]">{label}</span>
        {dynamic && serviceId ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled || loading || result === undefined}
            onClick={() => setRefresh((current) => current + 1)}
          >
            <RefreshCwIcon className="size-3.5" />
            {t("Refresh options")}
          </Button>
        ) : null}
      </div>
      {field.description ? (
        <p
          id={`${descriptionId}-field`}
          className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
        >
          {field.description}
        </p>
      ) : null}
      {dynamic && (!serviceId || failed || loading) ? (
        <p role={failed ? "alert" : "status"} className="text-xs text-muted-foreground">
          {t(
            !serviceId
              ? "Save and enable this service to load options."
              : failed
                ? "Could not load options."
                : "Loading options…",
          )}
        </p>
      ) : !unavailable && options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("No options available.")}</p>
      ) : null}
      {field.type === "string" ? (
        <select
          className={inputClass}
          aria-label={label}
          aria-describedby={describedBy}
          aria-invalid={stale.size > 0 || undefined}
          value={selected[0] ?? ""}
          required={required}
          disabled={disabled || unavailable}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">{t("Select an option")}</option>
          {rows.map((option) => (
            <option
              key={option.value}
              disabled={option.disabled}
              title={option.description}
              value={option.value}
            >
              {option.label}
            </option>
          ))}
        </select>
      ) : !unavailable ? (
        <div className="max-h-72 divide-y divide-border/50 overflow-y-auto">
          {rows.map((option: ModelServicePluginOption, index) => {
            const checked = keys.has(option.value);
            return (
              <div key={option.value} className="flex min-w-0 items-center gap-1">
                <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1">
                  <Checkbox
                    aria-label={option.label}
                    aria-invalid={stale.has(option.value) || undefined}
                    checked={checked}
                    disabled={disabled || (option.disabled && !checked)}
                    onCheckedChange={(next) =>
                      onChange(
                        next
                          ? [...selected, option.value]
                          : selected.filter((v) => v !== option.value),
                      )
                    }
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {ordered && checked ? `${index + 1}. ` : null}
                    {option.label}
                    {option.badge ? (
                      <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs">
                        {option.badge}
                      </span>
                    ) : null}
                    {option.description ? (
                      <span
                        className={`block text-xs ${stale.has(option.value) ? "text-destructive" : "text-muted-foreground"}`}
                      >
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </label>
                {ordered && checked ? (
                  <div className="flex gap-1 max-sm:[&_button]:size-11">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={disabled || index === 0}
                      aria-label={t("Move {name} up", { name: option.label })}
                      onClick={() => move(index, index - 1)}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={disabled || index === selected.length - 1}
                      aria-label={t("Move {name} down", { name: option.label })}
                      onClick={() => move(index, index + 1)}
                    >
                      <ArrowDownIcon />
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {field.type === "string" && selectedOption?.description ? (
        <p
          id={optionDescriptionId}
          className={`text-xs [overflow-wrap:anywhere] ${stale.has(selectedOption.value) ? "text-destructive" : "text-muted-foreground"}`}
        >
          {selectedOption.description}
        </p>
      ) : null}
    </fieldset>
  );
}

function PluginField({
  serviceId,
  dependencies,
  id,
  fieldKey,
  field,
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
  readonly serviceId: ModelServiceId | undefined;
  readonly dependencies: PluginOptionDependencies | undefined;
  readonly environmentId: EnvironmentId;
  readonly config: PluginConfig;
  readonly secrets: PluginSecrets;
  readonly disabled: boolean;
  readonly required: boolean;
  readonly onConfigChange: (next: PluginConfig) => void;
  readonly onSecretsChange: (next: PluginSecrets) => void;
}) {
  const { t } = useTranslation();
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
  if (
    field.type === "array" ||
    field.optionsSource === "dynamic" ||
    field.enumOptions !== undefined
  ) {
    return (
      <OptionField
        field={field}
        fieldKey={fieldKey}
        raw={raw}
        serviceId={serviceId}
        dependencies={dependencies}
        environmentId={environmentId}
        disabled={disabled}
        required={required}
        onChange={(value) => onConfigChange(withConfigValue(config, fieldKey, value))}
      />
    );
  }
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
  serviceId,
  optionsKey,
  environmentId,
  config,
  secrets,
  disabled = false,
  onConfigChange,
  onSecretsChange,
}: {
  readonly plugin: ModelServicePluginInfo;
  readonly serviceId: ModelServiceId | undefined;
  readonly optionsKey: string;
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
    .filter(([, field]) => fieldVisible(field, schema.properties, config))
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
  const groups = new Map<string, typeof entries>();
  for (const entry of entries) {
    const group = entry.field.section ?? "";
    const members = groups.get(group);
    if (members) members.push(entry);
    else groups.set(group, [entry]);
  }
  return (
    <div className="grid min-w-0 gap-4">
      {Array.from(groups, ([section, members]) => {
        const fields = members.map(({ key, field }) => (
          <PluginField
            key={field.optionsSource === "dynamic" ? `${optionsKey}:${key}` : key}
            id={`${baseId}-${key}`}
            fieldKey={key}
            field={field}
            serviceId={serviceId}
            dependencies={pluginOptionDependencies(field, schema.properties, config)}
            environmentId={environmentId}
            config={config}
            secrets={secrets}
            disabled={disabled}
            required={required.has(key)}
            onConfigChange={onConfigChange}
            onSecretsChange={onSecretsChange}
          />
        ));
        return section ? (
          <details key={section} className="min-w-0 rounded-lg bg-muted/25 px-3 open:pb-3">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium [overflow-wrap:anywhere]">
              {section}
            </summary>
            <div className="grid min-w-0 gap-4">{fields}</div>
          </details>
        ) : (
          fields
        );
      })}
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
    <details className="min-w-0 space-y-2 rounded-lg bg-muted/25 px-3 open:pb-3">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
        <span>{t("Plugin permissions")}</span>
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          {t("Hosts: {hosts} · Environment variables: {env}", {
            hosts: hosts.length,
            env: environment.length,
          })}
        </span>
      </summary>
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
    </details>
  );
}
