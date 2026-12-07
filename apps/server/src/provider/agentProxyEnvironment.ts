import type { ProviderInstanceEnvironment, ServerSettings } from "@t3tools/contracts";

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"];
const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];

export function agentProxyEnvironment(
  settings: Pick<ServerSettings, "agentProxyUrl" | "agentNoProxy">,
): ProviderInstanceEnvironment {
  if (!settings.agentProxyUrl) return [];
  const noProxy = [
    ...new Set([...LOOPBACK_HOSTS, ...settings.agentNoProxy.split(/[\s,]+/).filter(Boolean)]),
  ].join(",");
  return [
    ...PROXY_VARIABLES.flatMap((name) => [name, name.toLowerCase()]).map((name) => ({
      name,
      value: settings.agentProxyUrl,
      sensitive: false,
    })),
    { name: "NO_PROXY", value: noProxy, sensitive: false },
    { name: "no_proxy", value: noProxy, sensitive: false },
  ];
}
