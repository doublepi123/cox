import { useTranslation } from "../../i18n";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import {
  DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT,
  MAX_WORKFLOW_SKIPPED_RUNS_KEPT,
} from "@t3tools/contracts/settings";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { searchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function WorkflowSettings() {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("Workflows")}>
      <WorkflowsRow />
      <WorkflowSkippedRunsRow />
    </SettingsSection>
  );
}

function WorkflowsRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("workflows-beta")}
      settingKeys={["workflowsEnabled"]}
      description={t(
        "Run workflows from this server's Cox home. Open Workflows from the command palette. When turned off, runs wait until it is on again.",
      )}
      control={
        <>
          <Switch
            checked={settings.workflowsEnabled}
            onCheckedChange={(checked) => updateSettings({ workflowsEnabled: Boolean(checked) })}
            aria-label={t("Workflows")}
          />
          {settings.workflowsEnabled && environment !== null ? (
            <Button
              size="sm"
              variant="outline"
              render={<Link to="/workflows" search={{ env: environment.environmentId }} />}
            >
              {t("Open workflows")}
              <ArrowUpRightIcon aria-hidden="true" />
            </Button>
          ) : null}
        </>
      }
    />
  );
}

const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };

export function WorkflowSkippedRunsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["workflowSkippedRunsKept"]);
  const { t } = useTranslation();
  if (!settings.workflowsEnabled) return null;
  const kept = settings.workflowSkippedRunsKept;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("workflow-skipped-runs")}
      settingKeys={["workflowSkippedRunsKept"]}
      description={t(
        "How many skipped runs each workflow keeps in its history. Older skipped runs are deleted; runs that did something are always kept.",
      )}
      resetAction={
        mixed || kept !== DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT ? (
          <SettingResetButton
            label={t("Skipped runs kept")}
            onClick={() =>
              updateSettings({ workflowSkippedRunsKept: DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT })
            }
          />
        ) : null
      }
      control={
        <div className="w-24">
          <NumberField
            value={mixed ? null : kept}
            min={0}
            max={MAX_WORKFLOW_SKIPPED_RUNS_KEPT}
            format={NO_GROUPING}
            size="sm"
            onValueCommitted={(value) => {
              if (value === null || !Number.isInteger(value) || (!mixed && value === kept)) return;
              updateSettings({ workflowSkippedRunsKept: value });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldInput
                aria-label={t("Skipped runs kept")}
                placeholder={mixed ? t("Mixed") : undefined}
              />
            </NumberFieldGroup>
          </NumberField>
        </div>
      }
    />
  );
}
