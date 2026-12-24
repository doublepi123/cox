import {
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type MemoryAgent,
  type ModelCapabilities,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import {
  isModelServiceTargetAvailable,
  modelServiceModelSlug,
  modelServiceTargetName,
  modelServiceTargets,
  normalizeModelServiceSelection,
  resolveModelServiceSelectionTarget,
  type ModelServiceTarget,
} from "@t3tools/shared/modelServices";
import { useTranslation } from "~/i18n";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import type { ModelEsque } from "../chat/providerIconUtils";

export type MemoryAgentStatus =
  | { readonly kind: "none"; readonly label: null }
  | { readonly kind: "available"; readonly label: string }
  | { readonly kind: "stale"; readonly label: string; readonly agent: MemoryAgent }
  | { readonly kind: "unavailable"; readonly label: string };

export type MemoryAgentPickerData = {
  readonly instances: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly statusFor: (agent: MemoryAgent | null) => MemoryAgentStatus;
  readonly buildAgent: (selection: ModelSelection) => MemoryAgent | null;
};

type ServiceSettings = Pick<
  ServerSettings,
  "providerInstances" | "projectSettingsOverrides" | "modelServices"
>;

const MEMORY_AGENT_OPTION_IDS: Readonly<Record<string, true>> = {
  reasoningEffort: true,
  variant: true,
  effort: true,
  thinking: true,
  reasoning_effort: true,
  serviceTier: true,
  fastMode: true,
};

function configuredInstance(settings: ServiceSettings, instanceId: ProviderInstanceId) {
  return Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]
    : undefined;
}

function supportedCapabilities(capabilities: ModelCapabilities | null): ModelCapabilities | null {
  if (capabilities === null) return null;
  const optionDescriptors = capabilities.optionDescriptors?.filter((descriptor) =>
    Object.hasOwn(MEMORY_AGENT_OPTION_IDS, descriptor.id),
  );
  if (
    optionDescriptors === undefined ||
    optionDescriptors.length === capabilities.optionDescriptors?.length
  ) {
    return capabilities;
  }
  return { ...capabilities, optionDescriptors };
}

function memoryAgentCapabilities(
  target: ModelServiceTarget,
  existing: ServerProviderModel | undefined,
): ModelCapabilities | null {
  return supportedCapabilities(existing?.capabilities ?? target.model.capabilities ?? null);
}

function modelForTarget(
  driver: ProviderDriverKind,
  target: ModelServiceTarget,
  existing: ServerProviderModel | undefined,
): ServerProviderModel {
  const slug = modelServiceModelSlug(driver, target.id);
  const aliases = [
    ...target.legacyIds.map((id) => modelServiceModelSlug(driver, id)),
    ...(existing?.slug && existing.slug !== slug ? [existing.slug] : []),
    ...(existing?.aliases ?? []),
  ].filter((alias, index, all) => alias !== slug && all.indexOf(alias) === index);
  return {
    slug,
    name: modelServiceTargetName(target, false),
    ...(existing?.shortName ? { shortName: existing.shortName } : {}),
    ...(aliases.length > 0 ? { aliases } : {}),
    isCustom: false,
    capabilities: memoryAgentCapabilities(target, existing),
  };
}

function optionForTarget(driver: ProviderDriverKind, target: ModelServiceTarget): ModelEsque {
  return {
    slug: modelServiceModelSlug(driver, target.id),
    name: modelServiceTargetName(target, false),
  };
}

function withSupportedOptions(selection: ModelSelection): ModelSelection {
  if (selection.options === undefined) return selection;
  const options = selection.options.filter((option) =>
    Object.hasOwn(MEMORY_AGENT_OPTION_IDS, option.id),
  );
  if (options.length === selection.options.length) return selection;
  return createModelSelection(selection.instanceId, selection.model, options);
}

function buildAgentFromSelection(
  settings: ServiceSettings,
  projectId: ProjectId | null,
  selection: ModelSelection,
): MemoryAgent | null {
  if (!resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId))
    return null;
  const target = resolveModelServiceSelectionTarget(settings, selection);
  if (!target || !isModelServiceTargetAvailable(target)) return null;
  return {
    modelSelection: withSupportedOptions(normalizeModelServiceSelection(settings, selection)),
    serviceId: target.ref.serviceId,
    modelId: target.ref.modelId,
    serviceRevision: target.service.revision,
  };
}

export function createMemoryAgentPicker(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  projectId: ProjectId | null,
): MemoryAgentPickerData {
  const allEntries = providerInstanceEntriesFor(providers, settings, projectId);
  const instances: Array<ProviderInstanceEntry> = [];
  const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<ModelEsque>>();
  for (const entry of allEntries) {
    if (
      !entry.enabled ||
      !resolveProjectProviderInstanceEnabled(settings, projectId, entry.instanceId)
    )
      continue;
    const binding = configuredInstance(settings, entry.instanceId)?.modelService;
    if (!binding) continue;
    const targets = modelServiceTargets(settings.modelServices, binding).filter(
      isModelServiceTargetAvailable,
    );
    if (targets.length === 0) continue;
    const models = targets.map((target) => {
      const slug = modelServiceModelSlug(entry.driverKind, target.id);
      const existing = entry.models.find(
        (model) =>
          model.slug === slug ||
          target.legacyIds.some((id) => model.slug === modelServiceModelSlug(entry.driverKind, id)),
      );
      return modelForTarget(entry.driverKind, target, existing);
    });
    instances.push({ ...entry, models });
    modelOptionsByInstance.set(
      entry.instanceId,
      targets.map((target) => optionForTarget(entry.driverKind, target)),
    );
  }
  const labelFor = (agent: MemoryAgent) => {
    const target = resolveModelServiceSelectionTarget(settings, agent.modelSelection);
    const entry = allEntries.find(
      (candidate) => candidate.instanceId === agent.modelSelection.instanceId,
    );
    const modelName = target ? modelServiceTargetName(target, false) : agent.modelSelection.model;
    const parts = [modelName];
    if (target?.service.name) parts.push(target.service.name);
    if (entry?.displayName) parts.push(entry.displayName);
    return parts.filter((part, index) => part && parts.indexOf(part) === index).join(" · ");
  };
  return {
    instances,
    modelOptionsByInstance,
    buildAgent: (selection) => buildAgentFromSelection(settings, projectId, selection),
    statusFor: (agent) => {
      if (!agent) return { kind: "none", label: null };
      const label = labelFor(agent);
      const instance = configuredInstance(settings, agent.modelSelection.instanceId);
      if (
        !resolveProjectProviderInstanceEnabled(
          settings,
          projectId,
          agent.modelSelection.instanceId,
        ) ||
        !instance?.modelService
      )
        return { kind: "unavailable", label };
      const target = resolveModelServiceSelectionTarget(settings, agent.modelSelection);
      if (
        !target ||
        !isModelServiceTargetAvailable(target) ||
        target.ref.serviceId !== agent.serviceId ||
        target.ref.modelId !== agent.modelId
      )
        return { kind: "unavailable", label };
      if (target.service.revision !== agent.serviceRevision) {
        return { kind: "stale", label, agent };
      }
      return { kind: "available", label };
    },
  };
}

export function MemoryAgentPicker({
  environmentId,
  picker,
  agent,
  status,
  disabled,
  onSelectionChange,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly picker: MemoryAgentPickerData;
  readonly agent: MemoryAgent | null;
  readonly status: MemoryAgentStatus;
  readonly disabled: boolean;
  readonly onSelectionChange: (selection: ModelSelection) => void;
}) {
  const { t } = useTranslation();
  const activeEntry = agent
    ? picker.instances.find((entry) => entry.instanceId === agent.modelSelection.instanceId)
    : undefined;
  const activeInstanceId =
    agent?.modelSelection.instanceId ??
    picker.instances[0]?.instanceId ??
    NO_PROVIDER_MODEL_SELECTION.instanceId;
  const activeModel = agent?.modelSelection.model ?? "";
  const triggerLabel = agent ? (status.label ?? agent.modelSelection.model) : t("Choose agent");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <ProviderModelPicker
        environmentId={environmentId}
        disabled={disabled || picker.instances.length === 0}
        activeInstanceId={activeInstanceId}
        model={activeModel}
        lockedProvider={null}
        instanceEntries={picker.instances}
        modelOptionsByInstance={picker.modelOptionsByInstance}
        isComposerOwned={false}
        triggerLabel={triggerLabel}
        triggerAriaLabel={
          agent ? t("Memory agent: {agent}", { agent: triggerLabel }) : t("Choose memory agent")
        }
        getModelDisabledReason={(instanceId, model) => {
          const option = picker.modelOptionsByInstance
            .get(instanceId)
            ?.find((candidate) => candidate.slug === model);
          return option?.isUnavailable ? t("This model is unavailable.") : null;
        }}
        onInstanceModelChange={(instanceId, model) => {
          onSelectionChange(createModelSelection(instanceId, model));
        }}
      />
      {agent && activeEntry ? (
        <TraitsPicker
          provider={activeEntry.driverKind}
          instanceId={agent.modelSelection.instanceId}
          models={activeEntry.models}
          model={agent.modelSelection.model}
          modelOptions={agent.modelSelection.options ?? []}
          allowPromptInjectedEffort={false}
          planModeEnabled={false}
          disabled={disabled}
          onModelOptionsChange={(options) => {
            onSelectionChange(
              createModelSelection(
                agent.modelSelection.instanceId,
                agent.modelSelection.model,
                options,
              ),
            );
          }}
        />
      ) : null}
    </div>
  );
}
