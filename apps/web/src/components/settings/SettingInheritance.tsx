import { overrideChangesField, pickSettingField, type SettingField } from "./scopedSettings";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import {
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  IdleCompactionMode,
  PROJECT_FILE_BACKED_SETTINGS,
  type ProjectFileBackedSettingKey,
  resolveEnvironmentMachineKind,
  type ServerSettings,
  type ServerSettingsPatch,
  type WorktreeSubmodules,
} from "@t3tools/contracts";
import { CheckIcon, ChevronRightIcon, LayersIcon } from "lucide-react";
import * as Equal from "effect/Equal";

import { cn } from "../../lib/utils";
import type { EnvironmentPresentation } from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { resolveEnvModeLabel, WORKTREE_SUBMODULES_LABELS } from "../BranchToolbar.logic";
import { PULL_REQUEST_MERGE_METHOD_LABELS } from "../pullRequest/pullRequestDetail.logic";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

import { useOptionalSettingsScope } from "./SettingsScopeContext";
import type { ProjectOverrideEntry, ScopedSettingsTarget } from "./scopedSettings";
import { isProjectScopedSettingKey } from "./scopedSettings";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import { useUpdateScopedSettings } from "./useScopedSettings";
import { textDirection } from "../../textDirection";

interface InheritanceLayer {
  readonly key: "project" | "environment" | "t3.json" | "built-in";
  readonly label: string;
  readonly value: string;
  readonly effective: boolean;
  readonly set: boolean;
}

const WRITING_STYLE_LABELS: Record<string, string> = {
  repo_conventions: "Repository conventions",
  conventional_commits: "Conventional Commits",
  custom: "Custom instructions",
};

const BACKGROUND_ACTIVITY_PROFILE_LABELS: Record<string, string> = {
  balanced: "Balanced",
  performance: "Performance",
  "battery-saver": "Battery saver",
  custom: "Advanced",
};

function formatValue(key: keyof ServerSettings, value: unknown): string {
  if (value === null || value === undefined) {
    return key === "pullRequestMergeMethod"
      ? translateCurrent("Last selected")
      : key === "sidebarAutoSettleAfterDays"
        ? translateCurrent("Never")
        : key === "defaultModelSelection"
          ? translateCurrent("Automatic")
          : key === "sourceControlWriterModelSelection"
            ? translateCurrent("Text generation model")
            : key === "reviewGuideModelSelection"
              ? translateCurrent("Source control writer model")
              : key === "defaultThreadEnvMode" || key === "worktreeSubmodules"
                ? translateCurrent("Inherit")
                : translateCurrent("Not set");
  }
  if (typeof value === "boolean") return value ? translateCurrent("On") : translateCurrent("Off");
  if (typeof value === "number") {
    return key === "sidebarAutoSettleAfterDays"
      ? `${value} ${value === 1 ? translateCurrent("day") : translateCurrent("days")}`
      : String(value);
  }
  if (typeof value === "string") {
    if (key === "defaultThreadEnvMode" && (value === "local" || value === "worktree")) {
      return resolveEnvModeLabel(value);
    }
    if (key === "worktreeSubmodules" && value in WORKTREE_SUBMODULES_LABELS) {
      return translateCurrent(WORKTREE_SUBMODULES_LABELS[value as WorktreeSubmodules]);
    }
    if (key === "pullRequestMergeMethod" && value in PULL_REQUEST_MERGE_METHOD_LABELS) {
      return translateCurrent(
        PULL_REQUEST_MERGE_METHOD_LABELS[value as keyof typeof PULL_REQUEST_MERGE_METHOD_LABELS],
      );
    }
    if (key === "idleCompaction" || key === "compactIdleThreads") {
      const mode = IdleCompactionMode.literals.find((candidate) => candidate === value);
      if (mode)
        return translateCurrent(
          mode === "off"
            ? "Never"
            : mode === "onReturn"
              ? "When you return"
              : "Before the cache expires (beta)",
        );
    }
    return value === "" ? translateCurrent("Empty") : value;
  }
  if (Array.isArray(value))
    return `${value.length} ${value.length === 1 ? translateCurrent("item") : translateCurrent("items")}`;
  if (typeof value === "object") {
    if (key === "backgroundActivity" && "profile" in value && typeof value.profile === "string") {
      return translateCurrent(BACKGROUND_ACTIVITY_PROFILE_LABELS[value.profile] ?? value.profile);
    }
    if ("model" in value && typeof value.model === "string") return value.model;
    if ("mode" in value && typeof value.mode === "string") {
      if (key === "worktreeCleanup")
        return value.mode === "off" ? translateCurrent("Off") : translateCurrent("Custom");
      return key === "sourceControlWritingStyle"
        ? translateCurrent(WRITING_STYLE_LABELS[value.mode] ?? value.mode)
        : value.mode;
    }
  }
  return translateCurrent("Custom");
}

function settingValueForLayer(settings: ServerSettings, key: keyof ServerSettings): unknown {
  return key === "idleCompaction" || key === "compactIdleThreads"
    ? globalIdleCompaction(settings)
    : settings[key];
}

export function isEnvironmentSettingCustomized(
  settings: ServerSettings,
  key: keyof ServerSettings,
  field?: SettingField,
): boolean {
  return !Equal.equals(
    pickSettingField(settingValueForLayer(settings, key), field),
    pickSettingField(settingValueForLayer(DEFAULT_SERVER_SETTINGS, key), field),
  );
}

/** Matches resolveProjectSettings order. */
export function settingInheritanceLayers(
  target: ScopedSettingsTarget,
  environmentSettings: ServerSettings,
  key: keyof ServerSettings,
  field?: SettingField,
): readonly InheritanceLayer[] {
  const pick = (value: unknown) => pickSettingField(value, field);
  const environmentValue = pick(settingValueForLayer(environmentSettings, key));
  const defaultValue = pick(settingValueForLayer(DEFAULT_SERVER_SETTINGS, key));
  const keySource = isProjectScopedSettingKey(key) ? target.sources[key] : "environment";
  const source =
    keySource === "project" &&
    !overrideChangesField(
      target.settings[key],
      settingValueForLayer(environmentSettings, key),
      field,
    )
      ? "environment"
      : keySource;
  const environmentSet = !Equal.equals(environmentValue, defaultValue);
  const fileBacked = isProjectFileBackedSettingKey(key);
  const layers: InheritanceLayer[] = [];
  if (target.projectId !== null && isProjectScopedSettingKey(key)) {
    layers.push({
      key: "project",
      label: translateCurrent("Project"),
      value:
        source === "project"
          ? formatValue(key, pick(target.settings[key]))
          : translateCurrent("Inherits"),
      effective: source === "project",
      set: source === "project",
    });
  }
  layers.push({
    key: "environment",
    label: target.label,
    value: environmentSet ? formatValue(key, environmentValue) : translateCurrent("Inherits"),
    effective: source === "environment" && environmentSet,
    set: environmentSet,
  });
  if (fileBacked && target.projectId !== null) {
    layers.push({
      key: "t3.json",
      label: "t3.json",
      value:
        source === "t3.json"
          ? formatValue(key, pick(target.settings[key]))
          : translateCurrent("Inherits"),
      effective: source === "t3.json",
      set: source === "t3.json",
    });
  }
  // File-backed defaults come from the resolver, not the schema's decoded null.
  const builtIn = fileBacked ? pick(PROJECT_FILE_BACKED_SETTINGS[key].builtIn) : defaultValue;
  layers.push({
    key: "built-in",
    label: translateCurrent("Default"),
    value: formatValue(key, builtIn),
    effective: source === "environment" && !environmentSet,
    set: true,
  });
  return layers;
}

function isProjectFileBackedSettingKey(
  key: keyof ServerSettings,
): key is ProjectFileBackedSettingKey {
  return Object.hasOwn(PROJECT_FILE_BACKED_SETTINGS, key);
}

export type SettingInheritanceState =
  | "default"
  | "environment"
  | "inherited"
  | "overridden"
  | "mixed";

export interface SettingOverridingProject extends ProjectOverrideEntry {
  readonly label: string;
  readonly open: () => void;
}

function ApplyToAll({
  settingKey,
  field,
  source,
}: {
  settingKey: keyof ServerSettings;
  field: SettingField | undefined;
  source: ScopedSettingsTarget;
}) {
  const { t } = useTranslation();
  const updateSettings = useUpdateScopedSettings();
  const value = settingValueForLayer(source.settings, settingKey);
  const patch: ServerSettingsPatch = {
    [settingKey]: pickSettingField(value, typeof field === "string" ? [field] : field),
  };
  return (
    <Button size="xs" variant="outline" onClick={() => updateSettings(patch, { source })}>
      {t("Apply to all")}
    </Button>
  );
}

export function SettingInheritance({
  state,
  summary,
  targets,
  environments,
  keys,
  field,
  canApplyToAll,
  overridingProjects = [],
  onClearOverrides,
}: {
  state: SettingInheritanceState;
  summary: string;
  targets: readonly ScopedSettingsTarget[];
  environments: readonly Pick<
    EnvironmentPresentation,
    "environmentId" | "label" | "displayUrl" | "serverConfig"
  >[];
  keys: readonly (keyof ServerSettings)[];
  field?: SettingField | undefined;
  canApplyToAll: boolean;
  overridingProjects?: readonly SettingOverridingProject[];
  onClearOverrides?: (entries: readonly ProjectOverrideEntry[]) => void;
}) {
  const { t } = useTranslation();
  const scopeContext = useOptionalSettingsScope();
  const key = keys[0];
  if (!key || targets.length === 0) return null;
  const hasMultipleEnvironments = new Set(targets.map((target) => target.environmentId)).size > 1;
  const overrideSummary =
    overridingProjects.length > 0
      ? t(
          overridingProjects.length === 1
            ? "{summary} · {count} project override"
            : "{summary} · {count} project overrides",
          { summary, count: overridingProjects.length },
        )
      : summary;
  const chains = targets.flatMap((target) => {
    const environment = environments.find(
      (candidate) => candidate.environmentId === target.environmentId,
    );
    if (!environment?.serverConfig) return [];
    const labels = settingsScopeEnvironmentLabels(environment, environments);
    const path = scopeContext?.scope.members.find(
      (member) => member.environmentId === target.environmentId && member.id === target.projectId,
    )?.workspaceRoot;
    const secondary = [labels.secondary, path?.split(/[\\/]/).filter(Boolean).slice(-2).join("/")]
      .filter(Boolean)
      .join(" · ");
    const layers = settingInheritanceLayers(target, environment.serverConfig.settings, key, field);
    const winningLayer = layers.find((layer) => layer.effective);
    return [
      {
        id: `${target.environmentId}:${target.projectId ?? ""}`,
        target,
        label: [labels.primary, secondary].filter(Boolean).join(" · "),
        machineLabel: [labels.primary, labels.secondary].filter(Boolean).join(" · "),
        overrides: environment.serverConfig.settings.projectSettingsOverrides,
        machine: resolveEnvironmentMachineKind(environment.serverConfig),
        layers,
        winningLayer,
        source: isProjectScopedSettingKey(key) ? target.sources[key] : "environment",
        resolution: {
          winner: winningLayer?.key,
          layers: layers.map(({ key, value }) => [key, value]),
          settings: keys.map((settingKey) =>
            pickSettingField(settingValueForLayer(target.settings, settingKey), field),
          ),
        },
      },
    ];
  });
  const primary =
    chains.find(
      ({ target }) =>
        target.environmentId === scopeContext?.target?.environmentId &&
        target.projectId === scopeContext?.target?.projectId,
    ) ?? chains[0];
  const machineLabelFor = (environmentId: string) =>
    chains.find((entry) => entry.target.environmentId === environmentId)?.machineLabel ?? "";
  const groups: (typeof chains)[] = [];
  for (const chain of hasMultipleEnvironments && primary
    ? [primary, ...chains.filter((entry) => entry !== primary)]
    : chains) {
    const group =
      hasMultipleEnvironments &&
      groups.find(([first]) => first && Equal.equals(first.resolution, chain.resolution));
    if (group) group.push(chain);
    else groups.push([chain]);
  }
  return (
    <Popover>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={t("{summary}. Show where this value comes from", {
                  summary: overrideSummary,
                })}
              />
            }
          />
        }
        side="top"
        label={overrideSummary}
      >
        <LayersIcon
          aria-hidden
          className={cn(
            "size-3",
            state === "overridden" && "text-primary",
            state === "mixed" && "text-warning",
          )}
        />
      </SharedTooltipTrigger>
      <PopoverPopup align="start" width="md" padding="none">
        <PopoverTitle visuallyHidden>{overrideSummary}</PopoverTitle>
        <div className="min-w-0 divide-y divide-border/60 whitespace-normal">
          {groups.map((members) => {
            const first = members[0];
            if (!first) return null;
            const { id, target, machine, layers, winningLayer } = first;
            const chain = (
              <ol role="list" className="min-w-0 space-y-0.5 text-sm">
                {layers.map((layer) => (
                  <li
                    key={layer.key}
                    className={cn(
                      "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 rounded-md px-2 py-1",
                      layer.effective && "bg-foreground/[0.06]",
                    )}
                  >
                    <span
                      className={cn(
                        "min-w-0 break-words [overflow-wrap:anywhere]",
                        layer.effective ? "font-medium text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {layer.key === "environment" ? t("Environment") : layer.label}
                    </span>
                    <span
                      className={cn(
                        "flex min-w-0 max-w-40 items-start justify-end gap-1.5 text-end tabular-nums",
                        layer.effective
                          ? "text-foreground"
                          : layer.set
                            ? "text-muted-foreground"
                            : "text-muted-foreground/60",
                      )}
                    >
                      <span dir="ltr" className="min-w-0 break-words [overflow-wrap:anywhere]">
                        {layer.value}
                      </span>
                      {layer.effective ? (
                        <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
                      ) : (
                        <span aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            );
            return (
              <section key={id} className="min-w-0 px-3 py-2.5">
                {!hasMultipleEnvironments ? (
                  <h4 className="flex items-start gap-1.5 pb-1.5 text-xs font-medium leading-relaxed text-muted-foreground">
                    <EnvironmentMachineIcon
                      aria-hidden
                      kind={machine}
                      className="mt-0.5 size-3.5 shrink-0"
                    />
                    <span
                      dir="auto"
                      className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]"
                    >
                      {target.label}
                    </span>
                  </h4>
                ) : null}
                {hasMultipleEnvironments && groups.length > 1 ? (
                  <Collapsible>
                    <CollapsibleTrigger
                      render={<Button align="start" fill variant="ghost" size="sm-multiline" />}
                    >
                      <span className="flex w-full min-w-0 flex-col">
                        <span className="flex min-w-0 items-start gap-2">
                          <span
                            dir="ltr"
                            className="min-w-0 flex-1 break-words text-start text-sm leading-5 text-foreground tabular-nums [overflow-wrap:anywhere]"
                          >
                            {winningLayer?.value}
                          </span>
                          <span className="shrink-0 text-xs leading-5 text-muted-foreground">
                            {winningLayer?.key === "environment"
                              ? t("Environment")
                              : winningLayer?.label}
                          </span>
                          <ChevronRightIcon
                            aria-hidden
                            className="mt-0.5 size-3 shrink-0 text-muted-foreground transition-transform duration-150 [[data-panel-open]_&]:rotate-90 motion-reduce:transition-none"
                          />
                        </span>
                        <span className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
                          {members.map((member) => (
                            <span
                              key={member.id}
                              className="flex min-w-0 max-w-full items-start gap-1 leading-relaxed"
                            >
                              <EnvironmentMachineIcon
                                aria-hidden
                                kind={member.machine}
                                className="mt-0.5 size-3 shrink-0"
                              />
                              <span
                                dir="auto"
                                className="min-w-0 break-words [overflow-wrap:anywhere]"
                              >
                                {member.label}
                              </span>
                            </span>
                          ))}
                        </span>
                      </span>
                    </CollapsibleTrigger>
                    <CollapsiblePanel>
                      <div className="pt-1.5">{chain}</div>
                    </CollapsiblePanel>
                  </Collapsible>
                ) : (
                  <>
                    {chain}
                    {hasMultipleEnvironments ? (
                      <p className="px-2 pt-1.5 text-xs leading-relaxed text-muted-foreground">
                        {t("Same on all machines")}
                      </p>
                    ) : null}
                  </>
                )}
                {canApplyToAll &&
                chains.some(
                  (other) =>
                    other.source !== first.source ||
                    !Equal.equals(other.resolution.settings, first.resolution.settings),
                ) &&
                winningLayer?.key === (target.projectId === null ? "environment" : "project") ? (
                  <div className="px-2.5 pt-1.5">
                    <ApplyToAll settingKey={key} field={field} source={target} />
                  </div>
                ) : null}
                {(() => {
                  const overriding = overridingProjects.filter((project) =>
                    members.some((member) => member.target.environmentId === project.environmentId),
                  );
                  if (overriding.length === 0) return null;
                  const foldOverrides = hasMultipleEnvironments && overriding.length > 3;
                  const header = (
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 text-xs text-muted-foreground max-sm:[&_button]:min-h-11">
                      {foldOverrides ? (
                        <CollapsibleTrigger
                          render={<InlineButton tone="muted" touchTarget="padded" />}
                        >
                          <ChevronRightIcon
                            aria-hidden
                            className="size-3 transition-transform duration-150 [[data-panel-open]_&]:rotate-90 motion-reduce:transition-none"
                          />
                          {t("Overridden by")}
                        </CollapsibleTrigger>
                      ) : (
                        <span>{t("Overridden by")}</span>
                      )}
                      {onClearOverrides ? (
                        <InlineButton
                          touchTarget="padded"
                          onClick={() => onClearOverrides(overriding)}
                        >
                          {overriding.length === 1 ? t("Reset") : t("Reset all")}
                        </InlineButton>
                      ) : null}
                    </div>
                  );
                  const projects = (
                    <ul
                      role="list"
                      className={cn(
                        "mt-0.5 min-w-0 text-sm",
                        foldOverrides && "max-h-48 overflow-y-auto",
                      )}
                    >
                      {overriding.map((project) => (
                        <li
                          key={`${project.environmentId}:${project.projectId}`}
                          className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 px-2 py-1"
                        >
                          <span className="flex min-w-0 flex-col items-start [--inline-button-text-align:start] [--inline-button-white-space:normal] max-sm:[&_button]:min-h-11">
                            <InlineButton fit align="start" onClick={project.open}>
                              <span
                                className="min-w-0 break-words [overflow-wrap:anywhere]"
                                dir={textDirection(project.label)}
                              >
                                {project.label}
                              </span>
                            </InlineButton>
                            {hasMultipleEnvironments ? (
                              <span
                                dir="auto"
                                className="max-w-full break-words text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
                              >
                                {machineLabelFor(project.environmentId)}
                              </span>
                            ) : null}
                          </span>
                          <span
                            dir="ltr"
                            className="min-w-0 max-w-36 break-words text-end text-muted-foreground tabular-nums [overflow-wrap:anywhere]"
                          >
                            {isProjectScopedSettingKey(key)
                              ? formatValue(
                                  key,
                                  members.find(
                                    (member) =>
                                      member.target.environmentId === project.environmentId,
                                  )?.overrides[project.projectId]?.[key],
                                )
                              : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  );
                  return (
                    <div className="mt-2 border-t border-border/60 pt-2">
                      {foldOverrides ? (
                        <Collapsible>
                          {header}
                          <CollapsiblePanel>{projects}</CollapsiblePanel>
                        </Collapsible>
                      ) : (
                        <>
                          {header}
                          {projects}
                        </>
                      )}
                    </div>
                  );
                })()}
              </section>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
