import { useAtomValue } from "@effect/atom-react";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import { useEnvironments } from "~/state/environments";
import { hasMcpFailuresAtom } from "~/state/presentation";
import { isProviderSettingsEnvironmentAvailable } from "./ProviderSettingsPanel.logic";
import type { SettingsScopeSearch } from "./settingsScope";
import {
  filterAvailableSettingsSearchItems,
  getThreadAutoSettlementSearchAvailability,
} from "./settingsSearch";

export function useHasSecretProvidersEnvironment() {
  const { environments } = useEnvironments();
  return environments.some((environment) =>
    hasFeatureFlag(environment.serverConfig, "secretProviders"),
  );
}

/** Keep Tools reachable after removal so the user can turn an agent's server back on. */
export function useHasMcpGatewayEnvironment() {
  const { environments } = useEnvironments();
  const hasFailures = useAtomValue(hasMcpFailuresAtom);
  return (
    hasFailures ||
    environments.some(
      ({ serverConfig }) =>
        serverConfig !== null &&
        (serverConfig.settings.mcpGatewayEnabled ||
          serverConfig.settings.disabledAgentMcpServers.length > 0 ||
          Object.keys(serverConfig.settings.mcpServers).length > 0),
    )
  );
}

export function useAvailableSettingsSearchItems(scopeSearch: SettingsScopeSearch = {}) {
  const { environments } = useEnvironments();
  // Explicit booleans keep flags out of the filter cache so environment updates do not rebuild the list.
  const hasEnvironment =
    environments.some((environment) => environment.serverConfig !== null) === true;
  const hasProviderSettingsEnvironment =
    environments.some((environment) =>
      isProviderSettingsEnvironmentAvailable({
        connectionPhase: environment.connection.phase,
        hasServerConfig: environment.serverConfig !== null,
      }),
    ) === true;
  const hasMacProviderSettingsEnvironment =
    environments.some(
      (environment) =>
        (scopeSearch.machine === undefined || environment.environmentId === scopeSearch.machine) &&
        environment.serverConfig?.environment.platform.os === "darwin" &&
        isProviderSettingsEnvironmentAvailable({
          connectionPhase: environment.connection.phase,
          hasServerConfig: true,
        }),
    ) === true;
  const hasSecretProvidersEnvironment = useHasSecretProvidersEnvironment();
  const hasMcpGatewayEnvironment = useHasMcpGatewayEnvironment();
  const hasThreadAutoSettlement =
    getThreadAutoSettlementSearchAvailability(environments).eligibleEnvironmentIds.length > 0;
  return filterAvailableSettingsSearchItems({
    localEnvironmentDisabled: false,

    hasEnvironment,
    hasProviderSettingsEnvironment,
    hasMacProviderSettingsEnvironment,

    hasThreadAutoSettlement,
    hasSecretProvidersEnvironment,
    hasMcpGatewayEnvironment,
  });
}
