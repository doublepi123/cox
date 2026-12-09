import type { ServerProviderModel } from "@t3tools/contracts";
import {
  providerModelsFromSettings,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import { EMPTY_PI_MODEL_CAPABILITIES } from "@t3tools/provider-pi/server";
import type { OmoSettings } from "../settings.ts";
import {
  OMO_MODEL_PROFILE_CANDIDATES,
  OMO_MODEL_PROFILE_LABELS,
  resolveOmoModelProfile,
  type OmoProfileInventoryModel,
} from "../modelProfiles.ts";

export const presentation = {
  displayName: "OMO Native",
  showInteractionModeToggle: false,
  supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
  reportsContextWindow: true,
} as const;

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export type OmoInventoryModel = OmoProfileInventoryModel & { readonly name?: string };

export function inventoryModel(value: unknown): OmoInventoryModel | undefined {
  const model = record(value);
  if (typeof model.provider !== "string" || typeof model.id !== "string") return undefined;
  const thinkingLevelMap = record(model.thinkingLevelMap);
  return {
    provider: model.provider,
    id: model.id,
    ...(typeof model.name === "string" ? { name: model.name } : {}),
    ...(model.reasoning === true ? { reasoning: true } : {}),
    ...(Object.keys(thinkingLevelMap).length > 0 ? { thinkingLevelMap } : {}),
  };
}

export function omoProfileModelName(
  settings: OmoSettings,
  inventory: ReadonlyArray<OmoInventoryModel> | undefined,
): string {
  if (settings.modelProfile === "manual") return "OMO default";
  const label = OMO_MODEL_PROFILE_LABELS[settings.modelProfile];
  if (inventory === undefined) return `OMO profile: ${label}`;
  const selected = resolveOmoModelProfile(
    OMO_MODEL_PROFILE_CANDIDATES[settings.modelProfile],
    inventory,
    settings.modelServiceManaged
      ? new Set(
          settings.customModels.map((model) => (typeof model === "string" ? model : model.slug)),
        )
      : undefined,
    settings.modelServiceUpstreamIds,
  );
  if (!selected) return `${label} → no matching model`;
  const slug = `${selected.model.provider}/${selected.model.id}`;
  const configured = settings.customModels.find(
    (model) => typeof model !== "string" && model.slug === slug,
  );
  const name =
    (typeof configured === "object" ? configured.name : undefined) ??
    selected.model.name ??
    selected.model.id;
  return `${label} → ${name}`;
}

export function modelsFromSettings(
  settings: OmoSettings,
  discovered: ReadonlyArray<ServerProviderModel> = [],
  inventory?: ReadonlyArray<OmoInventoryModel>,
): ServerProviderDraft["models"] {
  return providerModelsFromSettings(
    settings.modelServiceManaged && settings.modelProfile === "manual"
      ? discovered
      : [
          {
            slug: "default",
            name: omoProfileModelName(settings, inventory),
            ...(settings.modelProfile === "manual"
              ? {}
              : {
                  shortName: `OMO profile: ${OMO_MODEL_PROFILE_LABELS[settings.modelProfile]}`,
                  isDefault: true,
                }),
            isCustom: false,
            capabilities: EMPTY_PI_MODEL_CAPABILITIES,
          },
          ...discovered,
        ],
    settings.customModels,
    EMPTY_PI_MODEL_CAPABILITIES,
  );
}
