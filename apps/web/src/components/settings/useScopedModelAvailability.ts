import {
  DEFAULT_SERVER_SETTINGS,
  isProviderCheckoutInvestigationCapable,
  isProviderTextGenerationCapable,
  type ClientSettings,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
  type UnifiedSettings,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";

import { getClientSettings, mergeEnvironmentSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import {
  readEnvironmentProviders,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "../../state/environments";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";

type ModelSettingKey = Extract<keyof ServerSettings, `${string}ModelSelection`>;

const isModelSettingKey = (key: string): key is ModelSettingKey => key.endsWith("ModelSelection");

function lacksModel(
  { settings, projectId }: ScopedSettingsTarget,
  providers: readonly ServerProvider[] | undefined,
  key: ModelSettingKey,
  { instanceId, model }: Pick<ModelSelection, "instanceId" | "model">,
  sourceDriver: ProviderDriverKind | undefined,
  clientSettings: ClientSettings,
): boolean {
  if (!providers) return false;
  const textGeneration = key !== "defaultModelSelection" && key !== "fallbackModelSelection";
  const eligibleProviders = providers.filter(
    (provider) =>
      (!textGeneration || isProviderTextGenerationCapable(provider)) &&
      (key !== "reviewGuideModelSelection" || isProviderCheckoutInvestigationCapable(provider)),
  );
  const entry = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(eligibleProviders),
    settings,
    projectId,
  ).find((option) => option.instanceId === instanceId);
  const options = getCustomModelOptionsByInstance(
    mergeEnvironmentSettings(settings, clientSettings),
    eligibleProviders,
  ).get(instanceId);
  return (
    !entry?.enabled ||
    !entry.isAvailable ||
    (sourceDriver !== undefined && entry.driverKind !== sourceDriver) ||
    !options?.some((option) => option.slug === model && !option.isUnavailable)
  );
}

/** The targets that cannot run a model `patch` sets, read when it is saved. */
export function targetsLackingModel(
  targets: readonly ScopedSettingsTarget[],
  source: ScopedSettingsTarget,
  patch: ServerSettingsPatch,
): readonly ScopedSettingsTarget[] {
  return Object.keys(patch)
    .filter(isModelSettingKey)
    .flatMap((key) => {
      const { instanceId, model } = patch[key] ?? {};
      // A reset goes everywhere: a server without the default model falls back by itself.
      if (
        instanceId === undefined ||
        model === undefined ||
        Equal.equals(patch[key], DEFAULT_SERVER_SETTINGS[key])
      ) {
        return [];
      }
      const driver = readEnvironmentProviders(source.environmentId)?.find(
        (provider) => provider.instanceId === instanceId,
      )?.driver;
      return targets.filter((target) =>
        lacksModel(
          target,
          readEnvironmentProviders(target.environmentId),
          key,
          { instanceId, model },
          driver,
          getClientSettings(),
        ),
      );
    });
}

/** Why no selected environment can run a model. Saving skips the ones that lack it. */
export function useScopedModelDisabledReason(
  key: ModelSettingKey,
  settings: UnifiedSettings,
  entries: readonly ProviderInstanceEntry[],
) {
  const { t } = useTranslation();
  const { targets } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  return (instanceId: ProviderInstanceId, model: string): string | null => {
    const driver = entries.find((entry) => entry.instanceId === instanceId)?.driverKind;
    const first = targets[0];
    return first !== undefined &&
      targets.every((target) =>
        lacksModel(
          target,
          providersByEnvironment.get(target.environmentId),
          key,
          { instanceId, model },
          driver,
          settings,
        ),
      )
      ? t(
          "This model is unavailable on {environment}. Select that environment to choose its model separately.",
          { environment: first.label },
        )
      : null;
  };
}
