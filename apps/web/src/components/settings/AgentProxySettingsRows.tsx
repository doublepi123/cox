import { AgentProxyUrl, type ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { useTranslation } from "../../i18n";
import { DraftInput } from "../ui/draft-input";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const isAgentProxyUrl = Schema.is(AgentProxyUrl);

export function AgentProxySettingsRows({
  settings,
  canWriteSettings,
  updateSettings,
}: {
  readonly settings: Pick<ServerSettings, "agentProxyUrl" | "agentNoProxy">;
  readonly canWriteSettings: boolean;
  readonly updateSettings: (
    patch: Partial<Pick<ServerSettings, "agentProxyUrl" | "agentNoProxy">>,
  ) => void;
}) {
  const { t } = useTranslation();
  const [invalidProxyUrl, setInvalidProxyUrl] = useState(false);
  const controlClassName = canWriteSettings
    ? "min-w-0 w-full sm:w-72"
    : "min-w-0 w-full sm:w-72 opacity-50 select-none";
  return (
    <>
      <SettingsRow
        id={searchableSetting("agent-proxy").id}
        title={t(searchableSetting("agent-proxy").title)}
        description={
          invalidProxyUrl ? (
            <span className="text-destructive">
              {t(
                "Proxy URL must use http, https, socks5 or socks5h with a host and optional port, without credentials or a path.",
              )}
            </span>
          ) : (
            t(
              "Sets HTTP_PROXY, HTTPS_PROXY and ALL_PROXY for every agent this environment starts. A proxy variable set on a provider instance takes precedence.",
            )
          )
        }
        resetAction={
          settings.agentProxyUrl ? (
            <SettingResetButton
              label={t("agent proxy")}
              onClick={() => {
                setInvalidProxyUrl(false);
                updateSettings({ agentProxyUrl: "" });
              }}
            />
          ) : null
        }
        control={
          <div
            inert={!canWriteSettings}
            aria-disabled={!canWriteSettings || undefined}
            className={controlClassName}
          >
            <DraftInput
              size="sm"
              value={settings.agentProxyUrl}
              onCommit={(next) => {
                const value = next.trim();
                const valid = isAgentProxyUrl(value);
                setInvalidProxyUrl(!valid);
                if (valid && value !== settings.agentProxyUrl) {
                  updateSettings({ agentProxyUrl: value });
                }
              }}
              placeholder="http://127.0.0.1:7890"
              spellCheck={false}
              aria-invalid={invalidProxyUrl || undefined}
              aria-label={t("Agent proxy URL")}
            />
          </div>
        }
      />
      {settings.agentProxyUrl ? (
        <SettingsRow
          title={t("Bypass proxy for")}
          description={t(
            "Comma-separated hosts or domains sent as NO_PROXY. localhost, 127.0.0.1 and ::1 are always included.",
          )}
          resetAction={
            settings.agentNoProxy ? (
              <SettingResetButton
                label={t("proxy bypass list")}
                onClick={() => updateSettings({ agentNoProxy: "" })}
              />
            ) : null
          }
          control={
            <div
              inert={!canWriteSettings}
              aria-disabled={!canWriteSettings || undefined}
              className={controlClassName}
            >
              <DraftInput
                size="sm"
                value={settings.agentNoProxy}
                onCommit={(next) => {
                  if (next.trim() !== settings.agentNoProxy) {
                    updateSettings({ agentNoProxy: next.trim() });
                  }
                }}
                placeholder=".internal.example.com"
                spellCheck={false}
                aria-label={t("Proxy bypass list")}
              />
            </div>
          }
        />
      ) : null}
    </>
  );
}
