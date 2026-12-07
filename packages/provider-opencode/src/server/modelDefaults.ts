import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts";

import type { OpenCodeSettings } from "../settings.ts";

const CONFIG_CONTENT = "OPENCODE_CONFIG_CONTENT";

function parseConfigObject(content: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function withOpenCodeModelDefaults(
  settings: Pick<OpenCodeSettings, "model" | "smallModel">,
  environment: ResolvedProviderInstanceEnvironment,
  inherited: NodeJS.ProcessEnv,
): ResolvedProviderInstanceEnvironment {
  const defaults = {
    ...(settings.model ? { model: settings.model } : {}),
    ...(settings.smallModel ? { small_model: settings.smallModel } : {}),
  };
  if (Object.keys(defaults).length === 0) return environment;
  const configured = environment.find((variable) => variable.name === CONFIG_CONTENT);
  const content = parseConfigObject(configured?.value ?? inherited[CONFIG_CONTENT] ?? "{}");
  if (content === undefined) return environment;
  return [
    ...environment.filter((variable) => variable.name !== CONFIG_CONTENT),
    {
      name: CONFIG_CONTENT,
      value: JSON.stringify({ ...content, ...defaults }),
      sensitive: true,
    },
  ];
}
