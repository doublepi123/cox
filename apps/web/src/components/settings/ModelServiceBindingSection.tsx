import {
  type EnvironmentId,
  type ModelServiceBinding,
  type OmoModelRoutingRow,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  isModelServiceTargetAvailable,
  MODEL_SERVICE_AGENT_DRIVERS,
  modelServiceDefaultRuntimeId,
  modelServiceEffectiveDefaultTarget,
  modelServiceReasoningDescriptor,
  modelServiceTargets,
} from "@t3tools/shared/modelServices";
import { useTranslation } from "../../i18n";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { ModelServiceBindingFields } from "./ModelServiceBindingFields";
import { OmoSettingsSection, omoBoundRoleModels } from "./OmoSettingsSection";

export function ModelServiceBindingSection({
  environmentId,
  instanceId,
  instance,
  omoModelRouting,
  readOnly,
  onUpdate,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly omoModelRouting?: ReadonlyArray<OmoModelRoutingRow> | undefined;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean> | void;
}) {
  const { t } = useTranslation();
  const services = useEnvironmentSettings(environmentId, (settings) => settings.modelServices);
  const [binding, setBinding] = useState<ModelServiceBinding | undefined>(instance.modelService);
  const savedBindingKey = JSON.stringify(instance.modelService ?? null);
  const bindingChanged = JSON.stringify(binding ?? null) !== savedBindingKey;
  const [previousSavedBindingKey, setPreviousSavedBindingKey] = useState(savedBindingKey);
  if (previousSavedBindingKey !== savedBindingKey) {
    setPreviousSavedBindingKey(savedBindingKey);
    if (JSON.stringify(binding ?? null) === previousSavedBindingKey)
      setBinding(instance.modelService);
  }
  const [saving, setSaving] = useState(false);
  if (!(MODEL_SERVICE_AGENT_DRIVERS as ReadonlyArray<string>).includes(instance.driver))
    return null;
  const targets = binding ? modelServiceTargets(services, binding) : [];
  const hasModels = targets.some(isModelServiceTargetAvailable);
  const defaultId = binding ? modelServiceDefaultRuntimeId(binding) : undefined;
  const effectiveDefaultTarget = binding
    ? modelServiceEffectiveDefaultTarget(services, binding)
    : undefined;
  const unsupportedDefaultReasoning =
    Boolean(binding?.defaultReasoning) &&
    effectiveDefaultTarget !== undefined &&
    effectiveDefaultTarget.model.capabilities !== null &&
    !(
      modelServiceReasoningDescriptor(instance.driver, effectiveDefaultTarget.model.capabilities)
        ?.options ?? []
    ).some((option) => option.id === binding?.defaultReasoning);
  const canSave =
    !binding ||
    (hasModels &&
      !unsupportedDefaultReasoning &&
      (!defaultId || targets.some((model) => model.id === defaultId)));
  const { modelService: _previous, ...independent } = instance;
  const candidate = binding ? { ...independent, modelService: binding } : independent;
  return (
    <>
      <SettingsRow
        title={t("Model service")}
        description={t("Choose centrally managed model sources for this agent.")}
        control={
          <Button size="sm" variant="ghost-muted" render={<Link to="/settings/model-services" />}>
            {t("Manage model services")}
          </Button>
        }
      >
        <ModelServiceBindingFields
          driver={instance.driver}
          services={services}
          binding={binding}
          readOnly={readOnly || saving}
          onChange={setBinding}
        />
        {!readOnly && instance.driver !== "omo" ? (
          <div className="mt-3">
            <Button
              size="sm"
              variant="outline"
              disabled={!canSave || !bindingChanged || saving}
              onClick={() => {
                const update = onUpdate(candidate);
                if (update) {
                  setSaving(true);
                  void update.finally(() => setSaving(false));
                }
              }}
            >
              {t(saving ? "Saving configuration…" : "Apply model service")}
            </Button>
          </div>
        ) : null}
      </SettingsRow>
      {instance.driver === "omo" ? (
        <OmoSettingsSection
          environmentId={environmentId}
          {...(instanceId === undefined ? {} : { instanceId })}
          savedInstance={instance}
          modelRouting={omoModelRouting}
          onSavingChange={setSaving}
          onReset={() => setBinding(instance.modelService)}
          instance={candidate}
          models={omoBoundRoleModels(targets, services)}
          canSave={canSave}
          readOnly={readOnly}
          onUpdate={onUpdate}
        />
      ) : null}
    </>
  );
}
