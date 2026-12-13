import { useTranslation } from "../../i18n";
import { DraftInput } from "../ui/draft-input";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW,
  BrowserSearchEngine,
  BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH,
  DEFAULT_BROWSER_SEARCH_ENGINE,
} from "@t3tools/contracts";
import { isValidSearchUrlTemplate } from "@t3tools/shared/preview";

import { useClientSettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { ScopedSwitch } from "./ScopedSwitch";
import { Switch } from "../ui/switch";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  SettingsPageContainer,
  SettingsSection,
  SettingsRow,
  SettingResetButton,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const SEARCH_ENGINE_LABELS: Readonly<Record<BrowserSearchEngine, string>> = {
  duckduckgo: "DuckDuckGo",
  google: "Google",
  bing: "Bing",
  brave: "Brave Search",
  kagi: "Kagi",
  ecosia: "Ecosia",
  custom: "Custom",
};

function BrowserSearchEngineSetting() {
  const { t } = useTranslation();
  const engine = useClientSettings((settings) => settings.browserSearchEngine);
  const customUrl = useClientSettings((settings) => settings.browserCustomSearchUrl);
  const updateSettings = useUpdatePrimarySettings();

  return (
    <>
      <SettingsRow
        {...searchableSetting("browser-search-engine")}
        description={t("What the address bar searches when you type something that isn't a URL.")}
        resetAction={
          engine !== DEFAULT_BROWSER_SEARCH_ENGINE || customUrl !== "" ? (
            <SettingResetButton
              label={t("search engine")}
              onClick={() =>
                updateSettings({
                  browserSearchEngine: DEFAULT_BROWSER_SEARCH_ENGINE,
                  browserCustomSearchUrl: "",
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={engine}
            onValueChange={(value) => {
              const next = BrowserSearchEngine.literals.find((literal) => literal === value);
              if (next !== undefined) {
                updateSettings({ browserSearchEngine: next });
              }
            }}
          >
            <div className="min-w-0 w-full sm:w-40">
              <SelectTrigger fill size="sm" aria-label={t("Search engine")}>
                <SelectValue>{t(SEARCH_ENGINE_LABELS[engine])}</SelectValue>
              </SelectTrigger>
            </div>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {BrowserSearchEngine.literals.map((literal) => (
                <SelectItem hideIndicator key={literal} value={literal}>
                  {t(SEARCH_ENGINE_LABELS[literal])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {engine === "custom" ? (
        <SettingsRow
          title={t("Custom search URL")}
          description={t("Use %s where the search terms go.")}
          status={
            isValidSearchUrlTemplate(customUrl)
              ? undefined
              : t("Enter an http or https URL containing %s. Searches use DuckDuckGo until then.")
          }
          control={
            <div className="min-w-0 w-full sm:w-64">
              <DraftInput
                nativeInput
                size="sm"
                aria-label={t("Custom search URL")}
                placeholder="https://example.com/search?q=%s"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH}
                value={customUrl}
                onCommit={(next) => updateSettings({ browserCustomSearchUrl: next.trim() })}
              />
            </div>
          }
        />
      ) : null}
    </>
  );
}

export function PullRequestLinksOpenInAppSetting() {
  const { t: translateUi } = useTranslation();
  const openInApp = useClientSettings((settings) => settings.pullRequestLinksOpenInApp);
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsRow
      {...searchableSetting("pull-request-links-open-in-app")}
      description={translateUi(
        "Clicking a pull request link opens it in Cox. Turn off to open pull request links like any other link, on your git host.",
      )}
      resetAction={
        openInApp ? null : (
          <SettingResetButton
            label={translateUi("open pull requests in Cox")}
            onClick={() => updateSettings({ pullRequestLinksOpenInApp: true })}
          />
        )
      }
      control={
        <Switch
          checked={openInApp}
          onCheckedChange={(checked) =>
            updateSettings({ pullRequestLinksOpenInApp: Boolean(checked) })
          }
          aria-label={translateUi("Open pull requests in Cox")}
        />
      }
    />
  );
}

function AgentBrowserAccessSetting() {
  const { t } = useTranslation();
  const { scope } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";

  return (
    <SettingsRow
      serverScoped
      settingKeys={["enableAgentBrowserAccess"]}
      {...searchableSetting("agent-browser-access")}
      description={
        isProjectScope
          ? t(
              "Allow agents in this project to use the shared browser. Applies when the agent session next starts.",
            )
          : t("Allow agents to use the shared browser. Projects can override it.")
      }
      resetAction={
        settings.enableAgentBrowserAccess !== DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess ? (
          <SettingResetButton
            label={t("default browser access")}
            onClick={() =>
              updateSettings({
                enableAgentBrowserAccess: DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["enableAgentBrowserAccess"]}
          aria-label={t("Agent browser access")}
          checked={settings.enableAgentBrowserAccess}
          onCheckedChange={(enabled) => updateSettings({ enableAgentBrowserAccess: enabled })}
        />
      }
    />
  );
}

function BrowserAutoShowFloatingPreviewSetting({ disabled }: { readonly disabled: boolean }) {
  const { t: translateUi } = useTranslation();
  const autoShow = useClientSettings((settings) => settings.browserAutoShowFloatingPreview);
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsRow
      {...searchableSetting("browser-auto-show-floating-preview")}
      description={translateUi(
        "Show the floating preview when an agent opens a browser unless the agent says otherwise, and when you close the right panel.",
      )}
      resetAction={
        !disabled && autoShow !== DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW ? (
          <SettingResetButton
            label={translateUi("auto-show floating preview")}
            onClick={() =>
              updateSettings({
                browserAutoShowFloatingPreview: DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          disabled={disabled}
          checked={autoShow}
          onCheckedChange={(checked) =>
            updateSettings({ browserAutoShowFloatingPreview: Boolean(checked) })
          }
          aria-label={translateUi("Auto-show floating preview")}
        />
      }
    />
  );
}


export function BrowserSettingsPanel() {
  const { t } = useTranslation();
  return (
    <SettingsPageContainer>
      <SettingsSection title={t("Local browser")}>
        <AgentBrowserAccessSetting />
        <BrowserSearchEngineSetting />
        <BrowserAutoShowFloatingPreviewSetting disabled={false} />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
