import type { OmoModelRoutingRow } from "@t3tools/contracts";
import type { OmoSettings } from "../settings.ts";
import { buildOmoTaskConfiguration } from "./configuration.ts";

export function configuredOmoRoutingRows(
  settings: OmoSettings,
  version?: string | null,
): readonly OmoModelRoutingRow[] {
  const { config, fixedRoles } = buildOmoTaskConfiguration(settings, "", version);
  const rows = (
    kind: OmoModelRoutingRow["kind"],
    roles: Readonly<
      Record<string, { readonly models: readonly (string | { readonly model: string })[] }>
    >,
    overrides: readonly string[],
  ) =>
    Object.entries(roles).map(([name, role]) => {
      const first = role.models[0];
      const effective = typeof first === "string" ? first : (first?.model ?? null);
      return {
        kind,
        name,
        effective,
        source: overrides.includes(name)
          ? "override"
          : effective === null
            ? "unresolved"
            : "provider-fallback",
      } satisfies OmoModelRoutingRow;
    });
  return [
    ...rows("agent", config.agents, fixedRoles.agents),
    ...rows("category", config.categories, fixedRoles.categories),
  ];
}
