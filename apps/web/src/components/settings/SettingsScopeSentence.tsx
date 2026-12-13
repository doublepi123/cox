import { foldSearchText } from "@t3tools/shared/path";
import { useRenderedSettingsPathname } from "./useRenderedSettingsPathname";
import { useTranslation } from "../../i18n";
import { CheckIcon, ChevronDownIcon, GitBranchIcon, GlobeIcon } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { textDirection } from "../../textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { PickerRowContent } from "../ui/picker-row-content";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { type SettingsScopeSearch } from "./settingsScope";
import {
  ALL_ENVIRONMENTS_VALUE,
  ALL_PROJECTS_VALUE,
  environmentAxisValue,
  projectAxisValue,
  projectScopeMenuGroups,
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeEnvironmentLabel,
  settingsScopeProjectMachines,
} from "./settingsScopeAxis";

export const SETTINGS_DEVICE_ONLY_PATHS: ReadonlySet<string> = new Set([
  "/settings/general",
  "/settings/appearance",
  "/settings/chat",
  "/settings/diffs",
  "/settings/access",
  "/settings/about",
  "/settings/open-source-licenses",
]);

interface SettingsScopeMenuProps {
  readonly value: SettingsScopeSearch;
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly environments: readonly EnvironmentPresentation[];
  readonly onChange: (next: SettingsScopeSearch) => void;
}

export function SettingsScopeSentence() {
  const { t } = useTranslation();
  const scope = useOptionalSettingsScope();
  const pathname = useRenderedSettingsPathname();
  const { environments } = useEnvironments();
  if (scope === null || SETTINGS_DEVICE_ONLY_PATHS.has(pathname)) return null;
  const props: SettingsScopeMenuProps = {
    value: scope.search,
    groups: scope.groups,
    environments,
    onChange: scope.selectScope,
  };
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-3 text-sm text-muted-foreground sm:px-4">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0">{t("Applying settings for")}</span>
        <EnvironmentScopeMenu {...props} />
        <ProjectScopeMenu {...props} />
        <CheckoutScopeMenu {...props} />
      </span>
    </p>
  );
}

interface ScopeOption {
  value: string;
  label: string;
  secondary?: string;
  icon?: ReactNode;
  offline?: boolean;
}

function ScopeOptionLabel({ option }: { option: ScopeOption }) {
  const { t } = useTranslation();
  return (
    <>
      <PickerRowContent
        icon={option.icon}
        title={
          <span className="truncate" dir={textDirection(option.label)}>
            {option.label}
          </span>
        }
        description={
          option.secondary ? (
            <span className="truncate text-xs text-muted-foreground">{option.secondary}</span>
          ) : null
        }
      />
      {option.offline ? (
        <span className="shrink-0 text-xs text-muted-foreground">{t("Offline")}</span>
      ) : null}
    </>
  );
}

function ScopeMenu({
  ariaLabel,
  icon,
  label,
  value,
  options,
  allOption,
  searchLabel,
  onChange,
}: {
  ariaLabel: string;
  icon: ReactNode;
  label: string;
  value: string;
  options: ScopeOption[];
  allOption: ScopeOption | null;
  searchLabel: string;
  onChange: (next: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const Trigger = options.length > 6 ? ComboboxTrigger : MenuTrigger;
  const trigger = (
    <span className="inline-flex min-w-0 max-w-72 shrink">
      <Trigger
        aria-label={`${ariaLabel}: ${label}`}
        render={<Button variant="outline" size="sm" shrink />}
      >
        {icon}
        <span className="min-w-0 truncate" dir={textDirection(label)}>
          {label}
        </span>
        <ChevronDownIcon
          aria-hidden
          strokeWidth={1.75}
          className="-me-0.5 size-3.5 shrink-0 text-muted-foreground opacity-70"
        />
      </Trigger>
    </span>
  );
  const choices = allOption ? [allOption, ...options] : options;
  if (options.length > 6) {
    const needle = foldSearchText(query.trim());
    const filteredItems = choices.filter((option) =>
      foldSearchText(`${option.label} ${option.secondary ?? ""} ${option.value}`).includes(needle),
    );
    return (
      <Combobox
        items={choices}
        filteredItems={filteredItems}
        filter={null}
        autoHighlight
        itemToStringLabel={(option) => option.label}
        isItemEqualToValue={(a, b) => a.value === b.value}
        value={choices.find((option) => option.value === value) ?? null}
        onOpenChange={(open) => {
          if (!open) setQuery("");
        }}
        onValueChange={(option) => {
          if (option) onChange(option.value);
        }}
      >
        {trigger}
        <ComboboxPopup align="start" width="lg">
          <ComboboxSearchInput
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ComboboxEmpty>{t("No matches found.")}</ComboboxEmpty>
          <ComboboxList>
            {(option: ScopeOption) => (
              <ComboboxItem key={option.value} value={option}>
                <ScopeOptionLabel option={option} />
                {option.value === value ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                ) : null}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    );
  }
  return (
    <Menu>
      {trigger}
      <MenuPopup align="start">
        <div className="w-72 max-w-full">
          <MenuRadioGroup
            value={value}
            onValueChange={(next) => {
              if (typeof next === "string") onChange(next);
            }}
          >
            {choices.map((option, index) => (
              <Fragment key={option.value}>
                <MenuRadioItem value={option.value} closeOnClick>
                  <span className="flex min-w-0 items-center gap-2">
                    <ScopeOptionLabel option={option} />
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
                {index === 0 && allOption ? <MenuSeparator /> : null}
              </Fragment>
            ))}
          </MenuRadioGroup>
        </div>
      </MenuPopup>
    </Menu>
  );
}

function EnvironmentScopeMenu({ value, groups, environments, onChange }: SettingsScopeMenuProps) {
  const { t } = useTranslation();
  const selectedGroup = groups.find((group) => group.projectKey === value.project);
  const memberEnvironmentIds = new Set(
    selectedGroup?.memberProjects.map((member) => member.environmentId),
  );
  const options = environments
    .filter(
      (environment) =>
        selectedGroup === undefined ||
        memberEnvironmentIds.has(environment.environmentId) ||
        value.machine === environment.environmentId,
    )
    .map((environment) => ({
      value: environment.environmentId,
      label: settingsScopeEnvironmentLabel(environment, environments),
      ...(environment.displayUrl ? { secondary: environment.displayUrl } : {}),
    }));
  const selected = environments.find((environment) => environment.environmentId === value.machine);
  const label = selected
    ? settingsScopeEnvironmentLabel(selected, environments)
    : t("All environments");
  return (
    <ScopeMenu
      ariaLabel={t("Environment scope")}
      icon={<GlobeIcon className="size-3.5 shrink-0" />}
      label={label}
      value={environmentAxisValue(value)}
      options={options}
      allOption={{ value: ALL_ENVIRONMENTS_VALUE, label: t("All environments") }}
      searchLabel={t("Search environments")}
      onChange={(next) => onChange(selectEnvironmentAxis(value, next))}
    />
  );
}

function CheckoutScopeMenu({ value, groups, onChange }: SettingsScopeMenuProps) {
  const { t } = useTranslation();
  const group = groups.find((candidate) => candidate.projectKey === value.project);
  if (!group) return null;
  const members = group.memberProjects.filter(
    (member) => value.machine === undefined || member.environmentId === value.machine,
  );
  if (members.length < 2) return null;
  const selected = members.find((member) => member.physicalProjectKey === value.checkout);
  return (
    <ScopeMenu
      ariaLabel={t("Checkout scope")}
      icon={<GitBranchIcon className="size-3.5 shrink-0" />}
      label={selected?.workspaceRoot.split(/[\\/]/).at(-1) ?? t("All checkouts")}
      value={value.checkout ?? ALL_PROJECTS_VALUE}
      options={members.map((member) => ({
        value: member.physicalProjectKey,
        label: member.workspaceRoot.split(/[\\/]/).at(-1) ?? member.workspaceRoot,
        secondary: member.workspaceRoot,
      }))}
      allOption={{ value: ALL_PROJECTS_VALUE, label: t("All checkouts") }}
      searchLabel={t("Search checkouts")}
      onChange={(next) => {
        const search: SettingsScopeSearch = {};
        if (value.project) search.project = value.project;
        if (value.machine) search.machine = value.machine;
        if (next !== ALL_PROJECTS_VALUE) search.checkout = next;
        onChange(search);
      }}
    />
  );
}

function ProjectScopeMenu({ value, groups, environments, onChange }: SettingsScopeMenuProps) {
  const { t } = useTranslation();
  const selected = groups.find((group) => group.projectKey === value.project);
  const projects = projectScopeMenuGroups(groups, value).map((group) => ({
    group,
    machines: settingsScopeProjectMachines(group, environments, true).join(", "),
  }));
  return (
    <ScopeMenu
      ariaLabel={t("Project scope")}
      icon={selected ? <ProjectFavicon project={selected} className="size-3.5 shrink-0" /> : null}
      label={selected?.displayName ?? t(value.project ? "Unavailable project" : "All projects")}
      value={projectAxisValue(value)}
      onChange={(next) => onChange(selectProjectAxis(value, next))}
      searchLabel={t("Search projects")}
      allOption={{ value: ALL_PROJECTS_VALUE, label: t("All projects") }}
      options={projects.map(({ group, machines }) => {
        const sameName = projects.filter(
          (other) =>
            other.group.projectKey !== group.projectKey &&
            other.group.displayName === group.displayName,
        );
        const location =
          sameName.length === 0
            ? environments.length > 1
              ? group.workspaceRoot
              : ""
            : sameName.some((other) => other.machines === machines)
              ? `${machines} · ${group.workspaceRoot}`
              : machines;
        return {
          value: group.projectKey,
          label: group.displayName,
          secondary: group.archived
            ? [t("Archived"), location].filter(Boolean).join(" · ")
            : location,
          icon: <ProjectFavicon project={group} className="size-3.5 shrink-0" />,
        };
      })}
    />
  );
}
