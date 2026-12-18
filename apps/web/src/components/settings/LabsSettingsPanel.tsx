import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { FlaskConicalIcon } from "lucide-react";
import {
  persistClientSettingsUpdate,
  useClientSettings,
  useClientSettingsHydrationStatus,
} from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useTranslation } from "../../i18n";
import {
  DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT,
  MAX_WORKFLOW_SKIPPED_RUNS_KEPT,
  ToolCallVisibility,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { LegacyFeaturesSection } from "./SettingsPanels";
import { ComputerControlSettingsSection } from "./ComputerControlSettingsSection";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function LabsSettingsPanel() {
  const hydrationStatus = useClientSettingsHydrationStatus();
  const accepted = useClientSettings((settings) => settings.labsWarningAccepted);
  const hash = useLocation({ select: (location) => location.hash });
  const [targetHash, setTargetHash] = useState(hash);
  if (hash !== "" && hash !== targetHash) setTargetHash(hash);
  if (hydrationStatus === "pending") return null;
  if (accepted) return <LabsSettings />;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div inert aria-hidden className="flex min-h-0 flex-1 flex-col opacity-40 blur-xs">
        <LabsSettings />
      </div>
      <LabsWarning targetHash={targetHash} />
    </div>
  );
}

function LabsWarning({ targetHash }: { readonly targetHash: string }) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const accept = async () => {
    try {
      await persistClientSettingsUpdate((current) => ({ ...current, labsWarningAccepted: true }));
    } catch {
      toastManager.add({ type: "error", title: t("Couldn't save. Try again.") });
      return;
    }
    if (targetHash !== "") void navigate({ to: ".", hash: targetHash, replace: true });
  };
  return (
    <div className="absolute inset-0 flex items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background/40 px-4 py-10">
      <section
        role="dialog"
        aria-labelledby="labs-warning-title"
        aria-describedby="labs-warning-description"
        className="dialog-glass w-full max-w-md rounded-2xl border p-6"
      >
        <FlaskConicalIcon className="size-6 text-muted-foreground" aria-hidden />
        <h2 id="labs-warning-title" className="mt-4 text-lg leading-tight font-semibold">
          {t("Labs features are not stable")}
        </h2>
        <div id="labs-warning-description" className="mt-2 space-y-2 text-sm text-muted-foreground">
          <p>
            {t(
              "Labs features may change, break, or disappear in any update. Some can affect your threads and machines.",
            )}
          </p>
          <p>{t("Enable only the features you want to try. You can turn them off here later.")}</p>
        </div>
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={() => void navigate({ to: "/settings/general" })}>
            {t("Go back")}
          </Button>
          <Button autoFocus onClick={() => void accept()}>
            {t("I understand")}
          </Button>
        </div>
      </section>
    </div>
  );
}

function LabsSettings() {
  const { t: translateUi } = useTranslation();
  return (
    <SettingsPageContainer>
      <ComputerControlSettingsSection />
      <SettingsSection id="beta" title={translateUi("Beta")}>
        <BoringSidebarRow />
        <BoringSidebarMultilineRow />
        <BroadcastModeRow />
        <WorkflowsRow />
        <WorkflowSkippedRunsRow />
        <BackgroundCompactionRow />
        <ToolCallVisibilityRow />
        <McpGatewayRow />
      </SettingsSection>
      <LegacyFeaturesSection />
    </SettingsPageContainer>
  );
}

function BroadcastModeRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("broadcast-mode")}
      devicePreference
      description={t(
        "Hide detected emails, IP addresses and API keys on screen. Some details may still be visible. Sent and copied text stays unchanged.",
      )}
      control={
        <Switch
          checked={settings.broadcastMode}
          onCheckedChange={(broadcastMode) => updateSettings({ broadcastMode })}
          aria-label={t("Broadcast mode")}
        />
      }
    />
  );
}

function BackgroundCompactionRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("background-compaction-beta")}
      settingKeys={["backgroundCompactionEnabled"]}
      description={t(
        "Prepare a shorter context while the agent works. Supported by Codex, Claude, Pi and OpenCode 1.x.",
      )}
      control={
        <Switch
          checked={settings.backgroundCompactionEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ backgroundCompactionEnabled: Boolean(checked) })
          }
          aria-label={t("Background compaction")}
        />
      }
    />
  );
}

function WorkflowsRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("workflows-beta")}
      description={t(
        "Run workflows from this server's Cox home. Open Workflows from the command palette. When turned off, runs wait until it is on again.",
      )}
      control={
        <Switch
          checked={settings.workflowsEnabled}
          onCheckedChange={(checked) => updateSettings({ workflowsEnabled: Boolean(checked) })}
          aria-label={t("Workflows")}
        />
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
            label="Skipped runs kept"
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

function McpGatewayRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("mcp-gateway-beta")}
      settingKeys={["mcpGatewayEnabled"]}
      description={t(
        "Agents reach HTTP MCP servers through Cox, which handles sign-in separately from the agent configuration. Existing server sign-ins must be repeated here. Open threads switch when their agent restarts.",
      )}
      control={
        <Switch
          checked={settings.mcpGatewayEnabled}
          onCheckedChange={(checked) => updateSettings({ mcpGatewayEnabled: Boolean(checked) })}
          aria-label={t("MCP gateway")}
        />
      }
    />
  );
}

const TOOL_CALL_VISIBILITY_LABELS: Record<ToolCallVisibility, string> = {
  showAll: "Show all",
  hideSuccessful: "Hide successful",
  hideAll: "Hide all",
  zen: "Zen",
};
const isToolCallVisibility = Schema.is(ToolCallVisibility);

function ToolCallVisibilityRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("tool-call-visibility")}
      description={t(
        "Hide tool calls or intermediate messages. Approvals, questions, and errors always remain visible.",
      )}
      control={
        <Select
          value={settings.toolCallVisibility}
          onValueChange={(value) => {
            if (isToolCallVisibility(value)) updateSettings({ toolCallVisibility: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={t("Tool calls in chat")}>
            <SelectValue>{t(TOOL_CALL_VISIBILITY_LABELS[settings.toolCallVisibility])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(TOOL_CALL_VISIBILITY_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {t(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function BoringSidebarRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar")}
      devicePreference
      description={t(
        "Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders.",
      )}
      control={
        <Switch
          checked={settings.boringSidebarEnabled || settings.legacySidebarEnabled}
          // Turning it off also clears the opt-in of the removed legacy sidebar.
          onCheckedChange={(checked) =>
            updateSettings({ boringSidebarEnabled: Boolean(checked), legacySidebarEnabled: false })
          }
          aria-label={t("Boring sidebar (group by project)")}
        />
      }
    />
  );
}

function BoringSidebarMultilineRow() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar-multiline")}
      devicePreference
      description={t(
        "In the boring sidebar, show folder threads on two lines: the title, then the branch, pull request, and agent.",
      )}
      control={
        <Switch
          checked={settings.boringSidebarMultilineRows}
          onCheckedChange={(checked) =>
            updateSettings({ boringSidebarMultilineRows: Boolean(checked) })
          }
          aria-label={t("Two-line folder rows")}
        />
      }
    />
  );
}
