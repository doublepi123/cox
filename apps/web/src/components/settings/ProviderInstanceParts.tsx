import {
  isRetiredProviderDriver,
  PROVIDER_DISPLAY_NAMES,
  resolveProviderInstanceEnabled,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import { CheckIcon, LayersIcon } from "lucide-react";

import { translate, useTranslation, type Language } from "../../i18n";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { withProviderEnabled } from "./ProviderSettingsPanel.logic";
import {
  getProviderReinstallCommand,
  getProviderStatusKey,
  getProviderSummary,
  getProviderVersionAdvisoryPresentation,
  getProviderVersionLabel,
  PROVIDER_STATUS_STYLES,
  type ProviderStatusKey,
} from "./providerStatus";
import { SettingResetButton } from "./settingsLayout";

export interface ProjectOverrideControl {
  readonly overridden: boolean;
  readonly mixed: boolean;
  readonly effectiveEnabled: boolean;
  readonly disabled: boolean;
  /** Why this environment cannot take a choice for the project. */
  readonly denial: string | undefined;
  readonly onChange: (next: boolean) => void;
  readonly onReset: () => void;
}

export function providerInstanceName(
  instance: ProviderInstanceConfig,
  driverOption?: Pick<ProviderClientDefinition, "label"> | undefined,
): string {
  return (
    instance.displayName?.trim() ||
    driverOption?.label ||
    PROVIDER_DISPLAY_NAMES[instance.driver] ||
    String(instance.driver)
  );
}

/** Shared status and version presentation for the provider list and the open provider. */
export function providerInstanceView(
  {
    instance,
    provider,
    projectOverride,
    driverOption,
    isUpdating = false,
    managedUpdateProgress,
    managedUpdateProblem,
  }: {
    readonly instance: ProviderInstanceConfig;
    readonly provider: ServerProvider | undefined;
    readonly projectOverride:
      | Pick<ProjectOverrideControl, "effectiveEnabled" | "mixed">
      | undefined;
    readonly driverOption?: Pick<ProviderClientDefinition, "label"> | undefined;
    readonly isUpdating?: boolean | undefined;
    readonly managedUpdateProgress?: string | null | undefined;
    readonly managedUpdateProblem?: string | null | undefined;
  },
  language: Language = "en",
) {
  const switchedOn = projectOverride?.effectiveEnabled ?? resolveProviderInstanceEnabled(instance);
  // On in some of a project's checkouts still runs there, so its status shows.
  const enabled = switchedOn || projectOverride?.mixed === true;
  const effectiveProvider = provider && { ...provider, enabled };
  const compatibility = enabled ? provider?.compatibilityAdvisory : undefined;
  const statusKey: ProviderStatusKey = enabled
    ? getProviderStatusKey(effectiveProvider)
    : "disabled";
  const statusStyle = PROVIDER_STATUS_STYLES[statusKey];
  const summary = enabled
    ? getProviderSummary(effectiveProvider, language)
    : { headline: translate(language, "Disabled"), detail: null };
  const versionLabel = getProviderVersionLabel(provider?.version);
  const updateAdvisory = getProviderVersionAdvisoryPresentation(
    provider?.versionAdvisory,
    provider?.compatibilityAdvisory,
    enabled,
  );
  const reinstallCommand =
    enabled && !updateAdvisory ? getProviderReinstallCommand(provider) : null;
  const isReinstall = reinstallCommand !== null;
  const versionAdvisory =
    updateAdvisory ??
    (isReinstall
      ? {
          title: translate(language, "Reinstall needed"),
          detail: translate(
            language,
            "This installation is missing files it needs to start. Reinstall it to fix it.",
          ),
          updateCommand: reinstallCommand,
          emphasis: "strong" as const,
          targetVersion: null,
        }
      : null);
  const updateState = provider?.updateState;
  const updateProgress = isUpdating
    ? ((updateState?.status === "queued" || updateState?.status === "running"
        ? updateState.message
        : null) ??
      managedUpdateProgress ??
      translate(language, "Starting update"))
    : null;
  const updateProblem = !isUpdating
    ? (managedUpdateProblem ??
      (updateState?.status === "failed" || updateState?.status === "unchanged"
        ? updateState.message
        : null))
    : null;
  const hasCompatibilityWarning =
    compatibility !== undefined &&
    compatibility.status !== "supported" &&
    compatibility.status !== "unknown";
  const inlineStatusDetail = hasCompatibilityWarning
    ? compatibility?.status === "broken"
      ? translate(language, "Incompatible")
      : compatibility?.status === "unsupported"
        ? translate(language, "Unsupported")
        : translate(language, "Limited support")
    : summary.detail;
  return {
    name: providerInstanceName(instance, driverOption),
    switchedOn,
    enabled,
    statusKey,
    statusDotClassName: statusStyle.dot,
    summary,
    versionLabel,
    versionAdvisory,
    reinstallCommand,
    isReinstall,
    hasCompatibilityWarning,
    updateProgress,
    updateProblem,
    inlineStatusDetail,
    statusDiagnostic:
      hasCompatibilityWarning && (statusKey === "warning" || statusKey === "error")
        ? summary.detail
        : null,
    updateCommand: versionAdvisory?.updateCommand ?? null,
    updateTitle: versionAdvisory?.title ?? null,
    latestVersionLabel: getProviderVersionLabel(
      versionAdvisory?.targetVersion ?? provider?.versionAdvisory?.latestVersion,
    ),
    documentationUrl: provider?.setup?.documentationUrl,
    accentColor: normalizeProviderAccentColor(instance.accentColor),
    driverKind: instance.driver,
  };
}

export function ProviderTitleIcon({
  instance,
  className,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly className?: string | undefined;
}) {
  const accentColor = normalizeProviderAccentColor(instance.accentColor);
  const config =
    instance.config !== null && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>)
      : null;
  const source = typeof config?.source === "string" ? config.source : undefined;
  const agentId = typeof config?.agentId === "string" ? config.agentId : undefined;
  const registryIconUrl =
    typeof config?.registryIconUrl === "string" ? config.registryIconUrl : undefined;
  const local = source === "local";
  return (
    <ProviderInstanceIcon
      driverKind={instance.driver}
      displayName={providerInstanceName(instance)}
      accentColor={accentColor}
      acpRegistryAgentId={local ? undefined : (agentId ?? undefined)}
      acpRegistryIconUrl={local ? undefined : (registryIconUrl ?? undefined)}
      showBadge={Boolean(accentColor)}
      className={cn("h-5 min-w-5", className)}
      size="compact"
      iconClassName="size-4 text-foreground/80"
    />
  );
}

export function ProjectOverrideInheritance({
  projectEnabled,
  deviceEnabled,
}: {
  /** Null when the project's checkouts disagree. */
  readonly projectEnabled: boolean | null;
  readonly deviceEnabled: boolean;
}) {
  const { t } = useTranslation();
  const layers = [
    { key: "project", label: t("Project"), enabled: projectEnabled, effective: true },
    { key: "device", label: t("Device"), enabled: deviceEnabled, effective: false },
  ];
  return (
    <Popover>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={t("Overridden for this project. Show where this value comes from")}
              />
            }
          />
        }
        side="top"
        label={t("Overridden for this project")}
      >
        <LayersIcon className="size-3 text-primary" />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" width="md" padding="none">
        <ol role="list" className="px-3 py-2.5 text-sm">
          {layers.map((layer) => (
            <li
              key={layer.key}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1",
                layer.effective && "bg-foreground/[0.06]",
              )}
            >
              <span
                className={cn(
                  "min-w-0 truncate",
                  layer.effective ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {layer.label}
              </span>
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  layer.effective ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {layer.enabled === null ? t("Mixed") : layer.enabled ? t("On") : t("Off")}
                {layer.effective ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                ) : (
                  <span aria-hidden className="size-3.5 shrink-0" />
                )}
              </span>
            </li>
          ))}
        </ol>
      </PopoverPopup>
    </Popover>
  );
}

/** Turns the provider on or off, for the selected project when there is one. */
export function ProviderEnableControl({
  instance,
  projectOverride,
  readOnly,
  onUpdate,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly instance: ProviderInstanceConfig;
  readonly projectOverride: ProjectOverrideControl | undefined;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean> | void;
}) {
  const { t } = useTranslation();
  const name = providerInstanceName(instance);
  const deviceEnabled = resolveProviderInstanceEnabled(instance);
  const switchedOn = projectOverride?.effectiveEnabled ?? deviceEnabled;
  const mixed = projectOverride?.mixed === true;
  const retired = isRetiredProviderDriver(instance.driver);
  return (
    <span className="flex shrink-0 items-center gap-1">
      {projectOverride?.overridden ? (
        <span className="flex items-center">
          <ProjectOverrideInheritance
            projectEnabled={mixed ? null : switchedOn}
            deviceEnabled={deviceEnabled}
          />
          <SettingResetButton
            label={t("{name} enablement", { name })}
            tooltip={projectOverride.denial ?? t("Reset to the device setting")}
            disabled={projectOverride.disabled || readOnly}
            onClick={projectOverride.onReset}
          />
        </span>
      ) : null}
      <Switch
        checked={switchedOn}
        mixed={mixed}
        disabled={retired || (projectOverride ? projectOverride.disabled : readOnly)}
        onCheckedChange={(checked) => {
          const next = Boolean(checked);
          if (projectOverride) projectOverride.onChange(next);
          else void onUpdate(withProviderEnabled(instance, next));
        }}
        aria-label={t("Enable {name}", { name })}
      />
    </span>
  );
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Applies the changes a field made on top of the last saved instance to the latest queued
 * instance, so an edit made while another save is in flight does not drop that save's change.
 */
export function rebaseProviderInstance(
  base: ProviderInstanceConfig | undefined,
  next: ProviderInstanceConfig,
  latest: ProviderInstanceConfig,
): ProviderInstanceConfig {
  const previous = base ?? latest;
  const result: Record<string, unknown> = { ...latest, driver: latest.driver };
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    if (key === "driver") continue;
    const previousValue = (previous as Record<string, unknown>)[key];
    const nextValue = (next as Record<string, unknown>)[key];
    if (previousValue === nextValue) continue;
    if (key === "config" && isPlainObject(previousValue) && isPlainObject(nextValue)) {
      const latestConfig = isPlainObject(latest.config) ? latest.config : {};
      const merged: Record<string, unknown> = { ...latestConfig };
      const configKeys = new Set([...Object.keys(previousValue), ...Object.keys(nextValue)]);
      for (const configKey of configKeys) {
        if (previousValue[configKey] === nextValue[configKey]) continue;
        if (nextValue[configKey] === undefined) delete merged[configKey];
        else merged[configKey] = nextValue[configKey];
      }
      result.config = merged;
      continue;
    }
    if (nextValue === undefined) delete result[key];
    else result[key] = nextValue;
  }
  return result as ProviderInstanceConfig;
}
