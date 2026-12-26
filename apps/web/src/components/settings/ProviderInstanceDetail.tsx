import {
  isProviderDriverKind,
  type AcpRegistryUrlAuthAction,
  type EnvironmentId,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type SecretReference,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type {
  ProviderClientDefinition,
  ProviderEnvironmentField,
} from "@t3tools/provider-core/client";
import { usageAccessReadsSentence } from "@t3tools/client-runtime/state/usage-access";
import {
  type CustomModelDefinition,
  readCustomModelEntries,
  toCustomModelSetting,
} from "@t3tools/shared/model";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import {
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  MoreVertical,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AcpSessionManagementSection } from "./AcpSessionManagementSection";
import { GatewayModelsRefresh } from "./GatewayModelsRefresh";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import {
  ProviderEnvironmentSection,
  readProviderEnvironmentVariable,
} from "./ProviderEnvironmentSection";
import {
  type ProjectOverrideControl,
  ProviderEnableControl,
  providerInstanceView,
  ProviderTitleIcon,
} from "./ProviderInstanceParts";
import { ProviderModelsSection } from "./ProviderModelsSection";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";
import { deriveProviderSettingsFields, ProviderSettingsForm } from "./ProviderSettingsForm";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SaveMark, useSaveFeedback } from "./SaveFeedback";
import { type SecretSource, SecretSourceInput } from "./SecretSourceInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function readConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Preserve explicit empty arrays/objects; clearing a custom list differs from selecting driver defaults. */
function nextConfigBlobWithValue(
  config: unknown,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};
  base[key] = value;
  return base;
}

export function deriveProviderModelsForDisplay(input: {
  readonly liveModels: ReadonlyArray<ServerProviderModel> | undefined;
  readonly customModels: ReadonlyArray<CustomModelDefinition>;
}): ReadonlyArray<ServerProviderModel> {
  const liveCustomModelsBySlug = new Map(
    Arr.filterMap(input.liveModels ?? [], (model) =>
      model.isCustom ? Result.succeed([model.slug, model] as const) : Result.failVoid,
    ),
  );
  const overrides = new Map(input.customModels.map((entry) => [entry.slug, entry]));
  const serverModels =
    input.liveModels
      ?.filter((model) => !model.isCustom)
      .map((model) => {
        const override = overrides.get(model.slug);
        return override
          ? {
              ...model,
              name: override.name === override.slug ? model.name : override.name,
              capabilities: override.capabilities ?? model.capabilities,
            }
          : model;
      }) ?? [];
  return [
    ...serverModels,
    ...input.customModels.map((entry) => {
      const live = liveCustomModelsBySlug.get(entry.slug);
      return live
        ? {
            ...live,
            name: entry.name === entry.slug ? live.name : entry.name,
            capabilities: entry.capabilities ?? live.capabilities,
          }
        : {
            slug: entry.slug,
            name: entry.name,
            isCustom: true,
            capabilities: entry.capabilities ?? null,
          };
    }),
  ];
}

function providerEnvironmentWithoutNames(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  names: ReadonlySet<string>,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  return (environment ?? []).filter((variable) => !names.has(variable.name));
}

function nextProviderEnvironmentWithFieldValue(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  field: ProviderEnvironmentField,
  value: string,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const trimmed = value.trim();
  const next: ProviderInstanceEnvironmentVariable[] = [];
  let found = false;
  for (const variable of environment ?? []) {
    if (variable.name !== field.name) {
      next.push(variable);
      continue;
    }
    found = true;
    if (trimmed.length > 0) {
      next.push({
        name: variable.name,
        value: trimmed,
        sensitive: field.sensitive ?? true,
      });
    }
  }
  if (!found && trimmed.length > 0) {
    next.push({ name: field.name, value: trimmed, sensitive: field.sensitive ?? true });
  }
  return next;
}

function nextProviderEnvironmentWithFieldSecret(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  field: ProviderEnvironmentField,
  secret: SecretReference | undefined,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const others = providerEnvironmentWithoutNames(environment, new Set([field.name]));
  return secret === undefined
    ? others
    : [...others, { name: field.name, value: secret, sensitive: true }];
}

function ProviderEnvironmentFieldRow(props: {
  readonly field: ProviderEnvironmentField;
  readonly variable: ProviderInstanceEnvironmentVariable | undefined;
  readonly idPrefix: string;
  readonly onCommit: (field: ProviderEnvironmentField, value: string) => void;
  readonly onSecretChange: (
    field: ProviderEnvironmentField,
    secret: SecretReference | undefined,
  ) => void;
  readonly onRemove: (field: ProviderEnvironmentField) => void;
  readonly secretSources: ReadonlyArray<SecretSource>;
}) {
  const { t } = useTranslation();
  const inputId = `${props.idPrefix}-environment-${props.field.name}`;
  const value = props.variable?.valueRedacted ? "" : (props.variable?.value ?? "");
  return (
    <SettingsRow
      title={<label htmlFor={inputId}>{props.field.label}</label>}
      description={props.field.description}
      control={
        <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-56">
          {props.field.sensitive === false ? (
            <div className="min-w-0 flex-1">
              <DraftInput
                dir="ltr"
                id={inputId}
                size="sm"
                autoComplete="off"
                value={typeof value === "string" ? value : ""}
                onCommit={(next) => props.onCommit(props.field, next)}
                placeholder={props.field.placeholder}
                spellCheck={false}
              />
            </div>
          ) : (
            <SecretSourceInput
              id={inputId}
              size="sm"
              className="min-w-0 flex-1"
              value={value}
              onCommit={(next) => props.onCommit(props.field, next)}
              placeholder={props.field.placeholder}
              configured={props.variable?.valueRedacted === true}
              spellCheck={false}
              aria-label={props.field.label}
              sources={props.secretSources}
              onSecretChange={(secret) => props.onSecretChange(props.field, secret)}
            />
          )}
          {props.variable ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              onClick={() => props.onRemove(props.field)}
              aria-label={t("Clear {name}", { name: props.field.label })}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function ManualCommand({
  command,
  name,
  installs = false,
}: {
  readonly command: string;
  readonly name: string;
  readonly installs?: boolean;
}) {
  const { t } = useTranslation();
  const { copyToClipboard } = useCopyToClipboard<void>({
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: installs
          ? t("{provider} install command copied", { provider: name })
          : t("{provider} update command copied", { provider: name }),
        description: installs
          ? t("Run it in a terminal, then refresh.")
          : t("Run it in a terminal when you are ready to update."),
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: installs
            ? t("Could not copy {provider} install command", { provider: name })
            : t("Could not copy {provider} update command", { provider: name }),
          description: error.message,
        }),
      );
    },
  });
  return (
    <div className="flex w-fit max-w-full min-w-0 items-center gap-1 rounded-md border border-border/70 bg-background/60 py-0.5 pr-0.5 pl-2">
      <code dir="ltr" className="min-w-0 truncate font-mono text-xs text-foreground">
        {command}
      </code>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            onClick={() => copyToClipboard(command)}
            aria-label={installs ? t("Copy install command") : t("Copy update command")}
          >
            <CopyIcon />
          </Button>
        }
        side="top"
        label={t("Copy command")}
      />
    </div>
  );
}

export interface ProviderInstanceDetailProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly driverOption: ProviderClientDefinition | undefined;
  readonly liveProvider: ServerProvider | undefined;
  readonly readOnly?: boolean | undefined;
  readonly canWriteSettings?: boolean | undefined;
  readonly projectOverride?: ProjectOverrideControl | undefined;
  readonly secretSources?: ReadonlyArray<SecretSource>;
  readonly acpProjects?:
    | ReadonlyArray<{
        readonly id: ProjectId;
        readonly title: string;
        readonly workspaceRoot: string;
      }>
    | undefined;
  readonly setup?: ReactNode;
  readonly runtime?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean> | void;
  readonly onDelete?: (() => void) | undefined;
  readonly onRunVersionAction?: (() => void) | undefined;
  readonly isUpdating?: boolean | undefined;
  readonly managedUpdateProgress?: string | null | undefined;
  readonly managedUpdateProblem?: string | null | undefined;
  readonly onAcceptUrlAuth?: ((action: AcpRegistryUrlAuthAction) => void) | undefined;
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => Promise<boolean> | void;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
}

const NO_SECRET_SOURCES: ReadonlyArray<SecretSource> = [];
const NO_PROJECTS: NonNullable<ProviderInstanceDetailProps["acpProjects"]> = [];
const NO_CUSTOM_MODELS: ReadonlyArray<CustomModelDefinition> = [];

export function ProviderInstanceDetail({
  environmentId,
  instanceId,
  instance,
  driverOption,
  liveProvider,
  readOnly = false,
  canWriteSettings = true,
  projectOverride,
  secretSources = NO_SECRET_SOURCES,
  acpProjects = NO_PROJECTS,
  setup,
  runtime,
  headerAction,
  hiddenModels,
  favoriteModels,
  modelOrder,
  onUpdate,
  onDelete,
  onRunVersionAction,
  isUpdating = false,
  managedUpdateProgress,
  managedUpdateProblem,
  onAcceptUrlAuth,
  onHiddenModelsChange,
  onFavoriteModelsChange,
  onToggleFavorite,
  onModelOrderChange,
}: ProviderInstanceDetailProps) {
  const { t, language } = useTranslation();
  const view = providerInstanceView(
    {
      instance,
      provider: liveProvider,
      projectOverride,
      driverOption,
      isUpdating,
      managedUpdateProgress,
      managedUpdateProblem,
    },
    language,
  );
  const {
    name: displayName,
    enabled,
    summary,
    versionLabel,
    versionAdvisory,
    isReinstall,
    hasCompatibilityWarning,
    updateProgress,
    updateProblem,
    inlineStatusDetail,
    statusDiagnostic,
    updateCommand,
    latestVersionLabel,
  } = view;
  const authEmail = liveProvider?.auth.email?.trim();
  const isAuthenticated = enabled && liveProvider?.auth.status === "authenticated";
  const authLabel =
    enabled && liveProvider?.auth.status === "authenticated"
      ? (liveProvider.auth.label ?? liveProvider.auth.type ?? null)
      : null;
  const urlAuthAction = liveProvider?.auth.action;
  const accentColor = normalizeProviderAccentColor(instance.accentColor);
  const driverKind: ProviderDriverKind | null = isProviderDriverKind(instance.driver)
    ? instance.driver
    : null;
  const codexSetupMode = instance.driver === "codex" ? readCodexSetupMode(instance.config) : null;
  const nameSave = useSaveFeedback();
  const usageSave = useSaveFeedback();
  const inertWhenReadOnly = {
    inert: readOnly,
    "aria-disabled": readOnly || undefined,
    className: readOnly ? "opacity-50 select-none" : undefined,
  };

  const storedCustomModels =
    instance.config !== null && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>).customModels
      : undefined;
  const customModels =
    instance.driver === "antigravity"
      ? NO_CUSTOM_MODELS
      : readCustomModelEntries(storedCustomModels);
  const modelsForDisplay = deriveProviderModelsForDisplay({
    liveModels: liveProvider?.models,
    customModels,
  });

  const updateUsageAccess = (allowed: boolean) =>
    onUpdate({ ...instance, usageAccess: allowed ? "allowed" : "denied" });
  const updateConfig = (nextConfig: Record<string, unknown> | undefined) => {
    const { config: _omit, ...rest } = instance;
    onUpdate(
      nextConfig !== undefined
        ? ({ ...rest, config: nextConfig } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };
  const updateCustomModels = useStableCallback(
    async (next: ReadonlyArray<CustomModelDefinition>): Promise<boolean> => {
      const nextConfig = nextConfigBlobWithValue(
        instance.config,
        "customModels",
        next.map(toCustomModelSetting),
      );
      const { config: _omit, ...rest } = instance;
      const saved = onUpdate({ ...rest, config: nextConfig } as ProviderInstanceConfig);
      return saved instanceof Promise ? saved : true;
    },
  );
  const updateEnvironment = (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) => {
    const cleaned = environment.filter((variable) => variable.name.trim().length > 0);
    const { environment: _omit, ...rest } = instance;
    return onUpdate(
      cleaned.length > 0
        ? ({ ...rest, environment: cleaned } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };
  const environmentFields = driverOption?.environmentFields ?? [];
  const environmentFieldNames = new Set(environmentFields.map((field) => field.name));
  const genericEnvironment = providerEnvironmentWithoutNames(
    instance.environment,
    environmentFieldNames,
  );
  const updateGenericEnvironment = (
    environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  ) => {
    const names = new Set(environment.map((variable) => variable.name));
    const dedicatedEnvironment = (instance.environment ?? []).filter(
      (variable) => environmentFieldNames.has(variable.name) && !names.has(variable.name),
    );
    return updateEnvironment([...dedicatedEnvironment, ...environment]);
  };
  const updateEnvironmentField = (field: ProviderEnvironmentField, value: string) => {
    return updateEnvironment(
      nextProviderEnvironmentWithFieldValue(instance.environment, field, value),
    );
  };
  const updateEnvironmentFieldSecret = (
    field: ProviderEnvironmentField,
    secret: SecretReference | undefined,
  ) => {
    updateEnvironment(nextProviderEnvironmentWithFieldSecret(instance.environment, field, secret));
  };
  const removeEnvironmentField = (field: ProviderEnvironmentField) => {
    return updateEnvironment(
      providerEnvironmentWithoutNames(instance.environment, new Set([field.name])),
    );
  };

  const readsUsage = Object.values(PROVIDER_PRESENTATION).some(
    (presentation) => presentation.driverKind === instance.driver,
  );
  const versionUpdateButton =
    versionAdvisory && onRunVersionAction ? (
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={isUpdating}
        onClick={onRunVersionAction}
      >
        {isUpdating ? <Spinner aria-hidden /> : <DownloadIcon aria-hidden />}
        {isUpdating
          ? t("Updating")
          : versionAdvisory.targetVersion
            ? t("Install {name}", {
                name:
                  getVersionLabel(versionAdvisory.targetVersion) ?? versionAdvisory.targetVersion,
              })
            : t(isReinstall ? "Reinstall" : "Update now")}
      </Button>
    ) : null;

  const editorStatusNode =
    isAuthenticated && authEmail ? (
      <>
        <span>{t("Authenticated as")}</span>
        <RedactedSensitiveText
          value={authEmail}
          ariaLabel={t("Toggle account email visibility")}
          revealTooltip={t("Click to reveal email")}
          hideTooltip={t("Click to hide email")}
          className="max-w-full truncate"
        />
        {authLabel ? <span>· {t(authLabel)}</span> : null}
        {inlineStatusDetail ? (
          <span className="min-w-0 [overflow-wrap:anywhere]">· {inlineStatusDetail}</span>
        ) : null}
      </>
    ) : (
      <>
        <span>{summary.headline}</span>
        {inlineStatusDetail ? (
          <span className="min-w-0 [overflow-wrap:anywhere]">· {inlineStatusDetail}</span>
        ) : null}
      </>
    );

  const statusContent = (
    <>
      <div
        tabIndex={statusDiagnostic ? 0 : undefined}
        title={statusDiagnostic ?? undefined}
        className="flex min-w-0 flex-wrap items-baseline gap-x-1.5"
      >
        {editorStatusNode}
      </div>
      {updateProgress || updateProblem ? (
        <p
          aria-live="polite"
          className={cn(
            "pt-1 text-xs leading-snug [overflow-wrap:anywhere]",
            updateProblem ? "text-warning" : "text-muted-foreground",
          )}
        >
          {updateProgress ?? updateProblem}
        </p>
      ) : null}
      {versionUpdateButton ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">{versionUpdateButton}</div>
      ) : null}
      {versionAdvisory && (versionAdvisory.detail || updateCommand) ? (
        <div className="grid gap-1.5 pt-1 text-xs">
          <p
            className={cn(
              "[overflow-wrap:anywhere]",
              (hasCompatibilityWarning || isReinstall) && "text-warning",
              !(hasCompatibilityWarning || isReinstall) && "text-muted-foreground",
            )}
          >
            {versionAdvisory.detail}
          </p>
          {versionLabel || latestVersionLabel ? (
            <p className="text-muted-foreground">
              {versionLabel ? t("Installed version") + `: ${versionLabel}` : null}
              {versionLabel && latestVersionLabel ? " · " : null}
              {latestVersionLabel
                ? t(versionAdvisory.targetVersion ? "Recommended version" : "Latest version") +
                  `: ${latestVersionLabel}`
                : null}
            </p>
          ) : null}
          {updateCommand ? <ManualCommand command={updateCommand} name={displayName} /> : null}
        </div>
      ) : null}
      {urlAuthAction && onAcceptUrlAuth ? (
        <div className="grid max-w-xl gap-1.5 pt-1 text-xs">
          <p>{urlAuthAction.message}</p>
          <code className="break-all text-2xs">{urlAuthAction.url}</code>
          <Button
            render={
              <a
                href={urlAuthAction.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onAcceptUrlAuth(urlAuthAction)}
              />
            }
            size="xs"
            variant="outline"
            className="w-fit"
            disabled={readOnly}
          >
            <ExternalLinkIcon />
            {t("Continue authentication")}
          </Button>
        </div>
      ) : null}
    </>
  );

  const runtimeFields = driverOption ? (
    <ProviderSettingsForm
      definition={driverOption}
      fieldKeys={
        instance.modelService
          ? driverKind === "omo"
            ? ["binaryPath", "launchArgs", "modelProfile"]
            : driverKind === "codex"
              ? ["binaryPath", "sandboxNetworkAccess", "autoCompactTokenLimit", "launchArgs"]
              : ["binaryPath", "launchArgs"]
          : driverKind === "codex" || driverKind === "claudeAgent"
            ? Object.keys(driverOption.settingsSchema.fields).filter(
                (key) => key !== "baseUrl" && key !== "apiKey",
              )
            : undefined
      }
      value={instance.config}
      idPrefix={`provider-instance-${instanceId}`}
      variant="settings"
      onChange={updateConfig}
      environmentId={environmentId}
    />
  ) : (
    <SettingsRow
      title={t("Driver")}
      description={
        <span>
          {t("This instance uses")}{" "}
          <code className="text-foreground">{String(instance.driver)}</code>
          {t(", which is not available in this build. Its configuration is preserved.")}
        </span>
      }
    />
  );

  const menuActions = (
    <>
      {headerAction ? (
        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
          {headerAction}
        </span>
      ) : null}
      {!readOnly && onDelete ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-destructive"
          disabled={readOnly}
          onClick={onDelete}
          aria-label={t("Delete instance {name}", { name: instanceId })}
        >
          <Trash2Icon />
        </Button>
      ) : null}
      {!readOnly && onDelete ? (
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={t("More actions for {name}", { name: displayName })}
                  />
                }
              />
            }
            side="top"
            label={t("More actions")}
          >
            <MoreVertical />
          </SharedTooltipTrigger>
          <MenuPopup align="end">
            <MenuItem variant="destructive" onClick={onDelete}>
              {t("Remove provider")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );

  const environmentIdForAcp = environmentId;
  const environmentFieldRows =
    environmentFields.length > 0 ? (
      <>
        {environmentFields.map((field) => (
          <ProviderEnvironmentFieldRow
            key={field.name}
            field={field}
            variable={readProviderEnvironmentVariable(instance.environment, field.name)}
            idPrefix={`provider-instance-${instanceId}`}
            onCommit={updateEnvironmentField}
            onSecretChange={updateEnvironmentFieldSecret}
            onRemove={removeEnvironmentField}
            secretSources={secretSources}
          />
        ))}
      </>
    ) : null;

  return (
    <>
      <header className="flex items-center gap-3 px-3 sm:px-4">
        <ProviderTitleIcon instance={instance} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 dir="auto" className="truncate text-base font-semibold text-foreground">
              {displayName}
            </h2>
            {driverOption?.badgeLabel ? (
              <span className="shrink-0">
                <Badge variant="warning" size="sm">
                  {driverOption.badgeLabel}
                </Badge>
              </span>
            ) : null}
          </div>
          <div aria-live="polite" className="text-xs text-muted-foreground">
            <span>{updateProgress ?? summary.headline}</span>
            {versionLabel ? (
              <>
                <span aria-hidden> · </span>
                <span className="tabular-nums">{versionLabel}</span>
              </>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11">
          {menuActions}
          <ProviderEnableControl
            instance={instance}
            projectOverride={projectOverride}
            readOnly={readOnly || !canWriteSettings}
            onUpdate={onUpdate}
          />
        </div>
      </header>

      {projectOverride ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          {t(
            "The switch applies to this project. Everything below applies to the whole environment.",
          )}
        </p>
      ) : null}

      <SettingsSection title={t("Status")} hideTitle>
        <SettingsRow title={t("Status")} status={statusContent} />
        <SettingsRow
          title={
            <>
              {t("Display name")}
              <SaveMark status={nameSave.status} />
            </>
          }
          description={t("Shown in the model picker and in threads.")}
          control={
            <div
              {...inertWhenReadOnly}
              className={cn(
                "flex w-full min-w-0 items-center justify-end gap-2 @min-[32rem]/settings-row:w-auto",
                inertWhenReadOnly.className,
              )}
            >
              <ProviderAccentColorPicker
                layout="inline"
                displayName={displayName}
                value={accentColor}
                onCommit={(value) => nameSave.track(onUpdate(withAccentColor(instance, value)))}
              />
              <div className="min-w-0 flex-1 @min-[32rem]/settings-row:w-56">
                <DraftInput
                  id={`provider-instance-${instanceId}-display-name`}
                  aria-label={t("Display name")}
                  size="sm"
                  value={instance.displayName ?? ""}
                  onCommit={(value) => nameSave.track(onUpdate(withDisplayName(instance, value)))}
                  placeholder={driverOption?.label ?? t("Instance label")}
                  spellCheck={false}
                />
              </div>
            </div>
          }
        />
        {readsUsage ? (
          <SettingsRow
            title={
              <>
                {t("Show in Usage")}
                <SaveMark status={usageSave.status} />
              </>
            }
            description={
              usageAccessReadsSentence(instance.driver, t) ??
              t("Let Cox read this provider's local usage and sign-in files.")
            }
            control={
              <Switch
                checked={instance.usageAccess === "allowed"}
                disabled={readOnly}
                onCheckedChange={(checked) => usageSave.track(updateUsageAccess(Boolean(checked)))}
                aria-label={t("Show {provider} in Usage", { provider: displayName })}
              />
            }
          />
        ) : null}
      </SettingsSection>

      {setup || environmentFields.length > 0 ? (
        <SettingsSection title={t("Setup")}>
          {setup}
          {environmentFields.length > 0 ? (
            <div {...inertWhenReadOnly} className={inertWhenReadOnly.className}>
              {environmentFieldRows}
            </div>
          ) : null}
        </SettingsSection>
      ) : null}

      {!instance.modelService &&
      driverOption &&
      (driverKind === "codex" || driverKind === "claudeAgent") ? (
        <SettingsSection title={t("API gateway")} {...inertWhenReadOnly}>
          <ProviderSettingsForm
            definition={driverOption}
            value={instance.config}
            idPrefix={`provider-instance-${instanceId}-gateway`}
            variant="settings"
            onChange={updateConfig}
            environmentId={environmentId}
            fieldKeys={["baseUrl", "apiKey"]}
          />
          <p className="px-3 pb-3 text-xs text-muted-foreground sm:px-4">
            {t(
              "API settings override subscription authentication for this instance. Add a separate provider instance to keep both connections.",
            )}
          </p>
        </SettingsSection>
      ) : null}

      {instance.driver === "codex" && codexSetupMode === "managed" ? (
        <div {...inertWhenReadOnly} className={inertWhenReadOnly.className}>
          <SettingsSection title={t("Runtime")}>{runtime ?? runtimeFields}</SettingsSection>
        </div>
      ) : !driverOption || deriveProviderSettingsFields(driverOption).length > 0 ? (
        <SettingsSection title={t("Runtime")} {...inertWhenReadOnly}>
          {runtimeFields}
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("Environment")} {...inertWhenReadOnly}>
        <ProviderEnvironmentSection
          environment={genericEnvironment}
          onChange={(environment) => {
            const result = updateGenericEnvironment(environment);
            return result instanceof Promise ? result : undefined;
          }}
          secretSources={secretSources}
        />
      </SettingsSection>

      {environmentIdForAcp !== undefined &&
      (liveProvider?.driver === "acpRegistry" || liveProvider?.nativeSessions?.canList === true) ? (
        <AcpSessionManagementSection
          environmentId={environmentIdForAcp}
          instanceId={instanceId}
          provider={liveProvider}
          projects={acpProjects}
          readOnly={readOnly}
        />
      ) : null}

      {driverOption !== undefined ? (
        <SettingsSection title={t("Models")}>
          <div className="px-3 py-3 sm:px-4">
            {environmentId &&
            (driverKind === "codex" || driverKind === "claudeAgent") &&
            (readConfigString(instance.config, "baseUrl") ||
              readConfigString(instance.config, "apiKey")) ? (
              <GatewayModelsRefresh
                environmentId={environmentId}
                instanceId={instanceId}
                disabled={readOnly || instance.enabled === false}
              />
            ) : null}
            <p className="mb-3 text-xs text-muted-foreground">
              {t(
                "Model preferences and custom models are saved on the selected environment and shared across connected devices.",
              )}
            </p>
            <ProviderModelsSection
              canManageCustomModels={!readOnly}
              canWritePreferences={canWriteSettings}
              instanceId={instanceId}
              driverKind={driverKind}
              models={modelsForDisplay}
              customModels={customModels}
              hiddenModels={hiddenModels}
              favoriteModels={favoriteModels}
              modelOrder={modelOrder}
              onChange={updateCustomModels}
              onHiddenModelsChange={onHiddenModelsChange}
              onFavoriteModelsChange={onFavoriteModelsChange}
              onToggleFavorite={onToggleFavorite}
              onModelOrderChange={onModelOrderChange}
            />
          </div>
        </SettingsSection>
      ) : null}
    </>
  );
}

function withDisplayName(instance: ProviderInstanceConfig, value: string): ProviderInstanceConfig {
  const trimmed = value.trim();
  const { displayName: _omit, ...rest } = instance;
  return trimmed.length > 0
    ? ({ ...rest, displayName: trimmed } as ProviderInstanceConfig)
    : (rest as ProviderInstanceConfig);
}

function withAccentColor(instance: ProviderInstanceConfig, value: string): ProviderInstanceConfig {
  const normalized = normalizeProviderAccentColor(value);
  const { accentColor: _omit, ...rest } = instance;
  return normalized
    ? ({ ...rest, accentColor: normalized } as ProviderInstanceConfig)
    : (rest as ProviderInstanceConfig);
}

function getVersionLabel(version: string | null | undefined): string | null {
  if (!version) return null;
  return /^\d/.test(version) ? `v${version}` : version;
}
