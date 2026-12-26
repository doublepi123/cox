import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import { resolveEnvironmentMachineKind, type EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, LayersIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { textDirection } from "../../textDirection";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";

import { ITEM_ROW_CLASSNAME } from "./itemRows";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useRenderedSettingsPathname } from "./useRenderedSettingsPathname";
import type { SettingsScopeSearch } from "./settingsScope";
import {
  projectScopeMenuGroups,
  selectProjectAxis,
  settingsScopeEnvironmentAddress,
  settingsScopeEnvironmentLabels,
  settingsScopeProjectMachines,
} from "./settingsScopeAxis";

interface ScopeChoice {
  label: string;
  secondary?: string;
  icon: ReactNode;
  search: SettingsScopeSearch;
  action?: ReactNode;
}

export function SettingsScopeNotice({
  children,
  target,
  targetId,
  eligibleEnvironmentIds,
  renderProjectAction,
  inline = false,
}: {
  /** A line above the choices; leave it out when the page already says what to pick. */
  children?: string;
  /** Renders inside a section instead of as its own page. */
  inline?: boolean;
  target: "environment" | "all" | "project" | "checkout";
  targetId?: string;
  eligibleEnvironmentIds?: readonly EnvironmentId[];
  /** A project row's own control, shown on hover, on focus and always on touch. Phones leave it out. */
  renderProjectAction?: (group: SidebarProjectSnapshot) => ReactNode;
}) {
  const { t } = useTranslation();
  const { selectScope, search, groups } = useSettingsScope();
  const navigate = useNavigate({ from: "/settings" });
  const pathname = useRenderedSettingsPathname();
  const { environments } = useEnvironments();
  const environmentIcon = (environment: EnvironmentPresentation | undefined) =>
    environment ? (
      <EnvironmentMachineIcon
        aria-hidden
        kind={resolveEnvironmentMachineKind(environment.serverConfig)}
        className="size-4 shrink-0 text-muted-foreground"
      />
    ) : null;
  const choiceGroups =
    target === "checkout"
      ? groups.filter((group) => !search.project || group.projectKey === search.project)
      : [null];
  const renderChoices = (group: SidebarProjectSnapshot | null) => {
    const choices: ScopeChoice[] = group
      ? group.memberProjects.map((member) => {
          const environment = environments.find(
            (entry) => entry.environmentId === member.environmentId,
          );
          const { primary, secondary } = environment
            ? settingsScopeEnvironmentLabels(environment, environments)
            : {
                primary: member.environmentLabel ?? t("Environment"),
                secondary: member.environmentId,
              };
          return {
            label: primary,
            secondary: [secondary, member.workspaceRoot].filter(Boolean).join(" · "),
            icon: environmentIcon(environment),
            search: {
              project: group.projectKey,
              machine: member.environmentId,
              checkout: member.physicalProjectKey,
            },
          };
        })
      : target === "project"
        ? projectScopeMenuGroups(groups, search).map((group) => ({
            label: group.displayName,
            secondary: [
              ...(group.archived ? [t("Archived")] : []),
              ...(groups.some(
                (other) =>
                  other.projectKey !== group.projectKey && other.displayName === group.displayName,
              )
                ? settingsScopeProjectMachines(group, environments)
                : []),
              ...(group.workspaceRoot ? [group.workspaceRoot] : []),
            ]
              .filter(Boolean)
              .join(" · "),
            icon: <ProjectFavicon project={group} className="size-4 shrink-0" />,
            search: selectProjectAxis(search, group.projectKey),
            action: renderProjectAction?.(group),
          }))
        : target === "environment"
          ? environments
              .filter(
                (entry) =>
                  eligibleEnvironmentIds === undefined ||
                  eligibleEnvironmentIds.includes(entry.environmentId),
              )
              .map((entry) => {
                const { primary, secondary } = settingsScopeEnvironmentLabels(entry, environments);
                return {
                  label: primary,
                  secondary: secondary || settingsScopeEnvironmentAddress(entry),
                  icon: environmentIcon(entry),
                  search: { machine: entry.environmentId },
                };
              })
          : [
              {
                label: t("Open all environments"),
                icon: <LayersIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />,
                search: {},
              },
            ];
    if (choices.length === 0) return null;
    return choices.map((choice) => {
      const key = JSON.stringify(choice.search);
      const row = (
        <button
          key={key}
          type="button"
          className={cn(
            ITEM_ROW_CLASSNAME,
            "flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none transition-colors duration-150 motion-reduce:transition-none hover:bg-accent/50 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-accent/70",
            choice.action && "first:rounded-[inherit] group-hover/choice:bg-accent/50",
          )}
          onClick={() => {
            if (targetId)
              void navigate({
                to: pathname,
                search: () => ({
                  project: undefined,
                  machine: undefined,
                  checkout: undefined,
                  ...choice.search,
                }),
                hash: targetId,
              });
            else selectScope(choice.search);
          }}
        >
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center sm:mt-0">
            {choice.icon}
          </span>
          <span className="flex min-w-0 max-w-full flex-1 flex-col items-start gap-0.5 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-2">
            <span
              className="min-w-0 max-w-full break-words text-sm font-medium leading-5 text-foreground [overflow-wrap:anywhere]"
              dir={textDirection(choice.label)}
            >
              {choice.label}
            </span>
            {choice.secondary ? (
              <SharedTooltipTrigger
                render={
                  <span
                    dir="ltr"
                    className="min-w-0 max-w-full break-words text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere] sm:min-w-16 sm:flex-1"
                  />
                }
                label={choice.secondary}
              >
                {choice.secondary}
              </SharedTooltipTrigger>
            ) : null}
          </span>
          {choice.action ? <span aria-hidden className="hidden w-6 shrink-0 sm:block" /> : null}
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      );
      if (!choice.action) return row;
      return (
        <div key={key} className="group/choice relative first:rounded-t-xl last:rounded-b-xl">
          {row}
          <span className="absolute inset-y-0 end-11 hidden items-center opacity-0 transition-opacity group-focus-within/choice:opacity-100 group-hover/choice:opacity-100 pointer-coarse:opacity-100 sm:flex">
            {choice.action}
          </span>
        </div>
      );
    });
  };
  const notice = (
    <div className="space-y-3">
      {children ? (
        <p
          role="status"
          className="max-w-2xl text-pretty px-3 text-[0.8125rem] leading-relaxed text-muted-foreground sm:px-4"
        >
          {children}
        </p>
      ) : null}
      <div className="space-y-4">
        {choiceGroups.map((group) => {
          const choices = renderChoices(group);
          if (!choices) return null;
          return group?.displayName ? (
            <SettingsSection
              key={group.projectKey}
              title={
                <span
                  className="min-w-0 break-words [overflow-wrap:anywhere]"
                  dir={textDirection(group.displayName)}
                >
                  {group.displayName}
                </span>
              }
            >
              {choices}
            </SettingsSection>
          ) : (
            <SettingsGroup key={group?.projectKey ?? target}>{choices}</SettingsGroup>
          );
        })}
      </div>
    </div>
  );
  return inline ? notice : <SettingsPageContainer>{notice}</SettingsPageContainer>;
}
