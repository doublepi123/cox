import { translateCurrent, useTranslation } from "../../i18n";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { CheckIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import {
  type AcpRegistrySearchAgent,
  AuthProvidersManageScope,
  isRetiredProviderDriver,
  ProviderInstanceId,
  ProviderDriverKind,
  type EnvironmentId,
  type ModelServiceBinding,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts";
import {
  isModelServiceTargetAvailable,
  MODEL_SERVICE_AGENT_DRIVERS,
  modelServiceTargets,
} from "@t3tools/shared/modelServices";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";

import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { AcpRegistrySearchStep, useAcpRegistrySearch } from "./AcpRegistrySearchStep";
import { resolveOfficialAcpRegistryIconUrl } from "./AcpRegistryIcon";
import { deriveAvailableInstanceId } from "./AddProviderInstanceDialog.logic";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import { ModelServiceBindingFields } from "./ModelServiceBindingFields";
import { MultipleAccountsNote } from "./MultipleAccountsNote";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { ProviderEnvironmentSection } from "./ProviderInstanceCard";
import { providerClients } from "./providerDriverMeta";
import { ProviderSettingsForm, deriveProviderSettingsFields } from "./ProviderSettingsForm";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { useSecretSources } from "./SecretSourceInput";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

/** Limit the slug to 48 chars so the composed ProviderInstanceId fits its 64-char cap. */
function slugifyLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

function deriveInstanceId(driver: ProviderDriverKind, label: string): string {
  const slug = slugifyLabel(label);
  return slug ? `${driver}_${slug}` : "";
}

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("omo");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const DEFAULT_DRIVER_OPTION = providerClients.definitions[0]!;
const DRIVER_OPTIONS = providerClients.definitions.filter(
  (option) =>
    option.driverKind !== ACP_REGISTRY_DRIVER_KIND && !isRetiredProviderDriver(option.driverKind),
);
const FEATURED_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured !== false).sort(
  (a, b) => Number(b.driverKind === "omp") - Number(a.driverKind === "omp"),
);
const MORE_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured === false);
const PROVIDER_OPTIONS = [...FEATURED_DRIVER_OPTIONS, ...MORE_DRIVER_OPTIONS];
const MODEL_SERVICE_MANAGED_CONFIG_FIELDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  codex: ["baseUrl", "apiKey"],
  claudeAgent: ["baseUrl", "apiKey"],
  pi: ["provider", "model", "apiKey", "agentDir"],
  omo: ["provider", "model", "defaultReasoning", "apiKey", "agentDir"],
  omp: ["provider", "model", "apiKey", "agentDir"],
  opencode: ["model", "smallModel", "serverUrl", "serverPassword"],
  antigravity: ["authMethod", "apiKey", "gcpProject", "gcpLocation"],
};
function validateInstanceId(id: string, existing: ReadonlySet<string>): string | null {
  if (id.length === 0) return translateCurrent("Instance ID is required.");
  if (id.length > 64) return translateCurrent("Instance ID must be 64 characters or fewer.");
  if (!INSTANCE_ID_PATTERN.test(id)) {
    return translateCurrent(
      "Instance ID must start with a letter and use only letters, digits, '-', or '_'.",
    );
  }
  if (existing.has(id))
    return translateCurrent("An instance named '{name}' already exists.", { name: id });
  return null;
}

function defaultProviderName(
  driver: ProviderDriverKind,
  label: string,
  taken: ReadonlySet<string>,
): string {
  const fallback = driver === ACP_REGISTRY_DRIVER_KIND ? `${driver}_custom` : driver;
  const provider = providerClients.get(driver)?.label;
  const id = deriveAvailableInstanceId(
    (candidate) =>
      candidate === provider ? fallback : deriveInstanceId(driver, candidate) || fallback,
    label,
    taken,
  );
  return `${label}${id.slice(driver.length).replace("_", " ")}`;
}

function ProviderOptionGrid({
  options,
  added,
  value,
  disabled,
  onValueChange,
  ...labelProps
}: {
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  readonly added: ReadonlySet<string>;
  readonly value: ProviderDriverKind;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
  readonly "aria-label"?: string;
}) {
  const { t } = useTranslation();
  return (
    <RadioGroup
      aria-label={t("Provider")}
      {...labelProps}
      disabled={disabled}
      value={value}
      onValueChange={onValueChange}
      layout="responsive-cards"
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.driverKind}
          value={option.driverKind}
          className="relative flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-2 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={option.driverKind}
            displayName={option.label}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {option.label}
          </span>
          {option.badgeLabel ? (
            <Badge variant="warning" size="sm">
              {option.badgeLabel}
            </Badge>
          ) : null}
          {added.has(option.driverKind) ? (
            <span className="text-xs text-muted-foreground">{t("Added")}</span>
          ) : null}
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

function CodexAccountChoice({
  value,
  environmentLabel,
  onChange,
}: {
  readonly value: "cli" | "chatgpt";
  readonly environmentLabel: string;
  readonly onChange: (value: "cli" | "chatgpt") => void;
}) {
  const { t } = useTranslation();
  const options = [
    {
      value: "cli",
      title: t("Codex CLI"),
      description: t("Uses the Codex CLI on {environment} and its sign-in.", {
        environment: environmentLabel,
      }),
    },
    {
      value: "chatgpt",
      title: t("ChatGPT account"),
      description: t("Cox installs its own copy of Codex and signs it in with your browser."),
    },
  ] as const;
  return (
    <RadioGroup
      aria-label={t("How to run Codex")}
      value={value}
      onValueChange={(next) => onChange(next === "chatgpt" ? "chatgpt" : "cli")}
      layout="cards"
    >
      {options.map((option) => (
        <label
          key={option.value}
          className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/60 bg-card/40 p-3 has-data-checked:border-primary has-data-checked:bg-primary/8"
        >
          <span className="mt-0.5">
            <Radio value={option.value} />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">{option.title}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{option.description}</span>
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}

function AgentLinks({ agent }: { readonly agent: AcpRegistrySearchAgent }) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 flex-wrap justify-end gap-2">
      {agent.website ? (
        <Button
          size="sm"
          variant="outline"
          render={
            <a
              aria-label={t("Open documentation for {name} ({url})", {
                name: agent.name,
                url: agent.id,
              })}
              href={agent.website}
              rel="noreferrer"
              target="_blank"
            />
          }
        >
          {t("Docs")}
          <ExternalLinkIcon aria-hidden />
        </Button>
      ) : null}
      {agent.repository ? (
        <Button
          size="sm"
          variant="outline"
          render={
            <a
              aria-label={t("Open source for {name} ({url})", {
                name: agent.name,
                url: agent.id,
              })}
              href={agent.repository}
              rel="noreferrer"
              target="_blank"
            />
          }
        >
          {t("Source")}
          <ExternalLinkIcon aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

type Choice =
  | { readonly kind: "provider"; readonly driver: ProviderDriverKind }
  | { readonly kind: "agent"; readonly agent: AcpRegistrySearchAgent }
  | { readonly kind: "command" }
  | { readonly kind: "agentId" };

const choiceKey = (choice: Choice): string =>
  choice.kind === "provider"
    ? choice.driver
    : choice.kind === "agent"
      ? `agent:${choice.agent.id}`
      : choice.kind;

interface Draft {
  /** Null while the name is the suggested one. */
  readonly label: string | null;
  readonly accentColor: string;
  /** Null while the ID follows the name. */
  readonly instanceIdOverride: string | null;
  readonly config: Record<string, unknown> | undefined;
  readonly environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>;
  readonly modelService: ModelServiceBinding | undefined;
}

const agentConfig = (agent: AcpRegistrySearchAgent): Record<string, unknown> => {
  const registryIconUrl = resolveOfficialAcpRegistryIconUrl(agent.icon);
  return {
    agentId: agent.id,
    distribution: "auto",
    ...(registryIconUrl ? { registryIconUrl } : {}),
  };
};

const newDraft = (choice: Choice): Draft => ({
  label: null,
  accentColor: "",
  instanceIdOverride: null,
  config:
    choice.kind === "agent"
      ? agentConfig(choice.agent)
      : choice.kind === "command"
        ? { source: "local", commandArgs: [] }
        : undefined,
  environment: [],
  modelService: undefined,
});

interface AddProviderInstanceDialogProps {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
  /** Opens at the agent search instead of the built-in providers. */
  readonly showMoreProviders?: boolean;
  /** False leaves out the choice to connect a ChatGPT account, as the Welcome page does. */
  readonly offerChatGptAccount?: boolean;
  /** False where `onCreated` opens the new provider's page, which has its own sign-in. */
  readonly signInAfterAdding?: boolean;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  onOpenChange,
  onCreated,
  offerChatGptAccount = true,
  signInAfterAdding = true,
}: AddProviderInstanceDialogProps) {
  const { t } = useTranslation();
  const settings = useEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const formId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState(0);
  const [selectedDriver, setSelectedDriver] = useState<ProviderDriverKind>(DEFAULT_DRIVER_KIND);
  const [choice, setChoice] = useState<Choice>({ kind: "provider", driver: DEFAULT_DRIVER_KIND });
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [codexAccount, setCodexAccount] = useState<"cli" | "chatgpt">("cli");
  const [addingChatGptAccount, setAddingChatGptAccount] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [createdInstanceId, setCreatedInstanceId] = useState<ProviderInstanceId | null>(null);
  const [createdName, setCreatedName] = useState("");

  const options = PROVIDER_OPTIONS;
  const addedDrivers = new Set<string>(
    Object.values(settings.providerInstances ?? {}).map((instance) => instance.driver),
  );
  const isAcpRegistry = choice.kind !== "provider";
  const driver = choice.kind === "provider" ? choice.driver : ACP_REGISTRY_DRIVER_KIND;
  const driverOption = providerClients.get(driver) ?? DEFAULT_DRIVER_OPTION;
  const key = choiceKey(choice);
  const draft = drafts[key] ?? newDraft(choice);
  const updateDraft = (patch: Partial<Draft>) => {
    setSaveError(null);
    setDrafts((existing) => ({
      ...existing,
      [key]: { ...(existing[key] ?? newDraft(choice)), ...patch },
    }));
  };

  const deletedDefaults = new Set<string>(settings.deletedDefaultProviderInstances ?? []);
  const existingIds = new Set(Object.keys(settings.providerInstances ?? {}));
  const taken = new Set([
    ...["codex", "claudeAgent"].filter((id) => !deletedDefaults.has(id)),
    ...existingIds,
  ]);

  const suggestedLabel =
    choice.kind === "provider"
      ? defaultProviderName(driver, driverOption.label, taken)
      : choice.kind === "agent"
        ? choice.agent.name
        : "";
  const label = draft.label ?? suggestedLabel;
  const fallbackId = isAcpRegistry ? `${driver}_custom` : driver;
  const idLabel = draft.label ?? (choice.kind === "provider" ? driverOption.label : suggestedLabel);
  const instanceId =
    draft.instanceIdOverride ??
    deriveAvailableInstanceId(
      (candidate) =>
        candidate === driverOption.label
          ? fallbackId
          : deriveInstanceId(driver, candidate) || fallbackId,
      idLabel,
      taken,
    );
  const instanceIdProblem = validateInstanceId(instanceId, taken);
  const shownIdProblem = attempted || draft.instanceIdOverride !== null ? instanceIdProblem : null;
  const nameProblem = label.trim().length === 0 ? t("Enter a name.") : null;
  const shownNameProblem = attempted ? nameProblem : null;
  const commandPath =
    typeof draft.config?.commandPath === "string" ? draft.config.commandPath.trim() : "";
  const agentId = typeof draft.config?.agentId === "string" ? draft.config.agentId.trim() : "";
  const requiredProblem =
    choice.kind === "command"
      ? commandPath.length > 0
        ? null
        : t("Enter the command that starts the agent.")
      : choice.kind === "agentId"
        ? /^[a-z0-9][a-z0-9._-]*$/.test(agentId)
          ? null
          : t("Enter the agent's ID as the ACP Registry lists it, such as {example}.", {
              example: "devin",
            })
        : null;

  const registry = useAcpRegistrySearch(environmentId, step === 0 && !addingChatGptAccount);
  const isPreparingRegistryAgent = registry.preparingId !== null;

  const driverSettingsFields = deriveProviderSettingsFields(driverOption);
  const supportsModelService = (MODEL_SERVICE_AGENT_DRIVERS as ReadonlyArray<string>).includes(
    driver,
  );
  const modelServices = settings.modelServices ?? {};
  const modelService = supportsModelService ? draft.modelService : undefined;
  const modelServiceError = modelService
    ? modelServiceTargets(modelServices, modelService).some(isModelServiceTargetAvailable)
      ? null
      : t("Add or discover compatible models before binding an agent.")
    : null;
  const managedConfigFields = modelService
    ? (MODEL_SERVICE_MANAGED_CONFIG_FIELDS[driver] ?? [])
    : [];
  const visibleDriverSettingsFields = driverSettingsFields.filter(
    (field) => !managedConfigFields.includes(field.key),
  );
  const choosesCodexAccount = driver === "codex" && offerChatGptAccount;
  const usesChatGpt = choosesCodexAccount && codexAccount === "chatgpt";

  const close = () => {
    onOpenChange(false);
  };

  const openDetails = (next: Choice) => {
    flushSync(() => {
      setChoice(next);
      if (choiceKey(next) !== key) {
        setAdvancedOpen(false);
        setAttempted(false);
      }
      setSaveError(null);
      setStep(1);
    });
    formRef.current?.scrollIntoView?.({ block: "start" });
    nameRef.current?.focus({ preventScroll: true });
    nameRef.current?.select();
  };

  const goBack = () => {
    if (isSaving) return;
    setStep(0);
  };

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;
    if (usesChatGpt) {
      setAddingChatGptAccount(true);
      return;
    }
    const firstInvalid = () =>
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? null;
    const hasProblem =
      instanceIdProblem !== null ||
      nameProblem !== null ||
      requiredProblem !== null ||
      modelServiceError !== null;
    if (hasProblem || firstInvalid() !== null) {
      flushSync(() => {
        setAttempted(true);
        if (instanceIdProblem !== null || firstInvalid()?.closest("[data-advanced]")) {
          setAdvancedOpen(true);
        }
      });
      const requiredInput = formRef.current?.querySelector<HTMLElement>("[data-required] input");
      const target = nameProblem === null && requiredProblem !== null ? requiredInput : null;
      (target ?? firstInvalid())?.focus();
      return;
    }

    const rawConfig =
      driver === "codex" && !usesChatGpt
        ? { ...draft.config, setupMode: "existing" }
        : (draft.config ?? {});
    const config = Object.fromEntries(
      Object.entries(rawConfig).filter(([fieldKey]) => !managedConfigFields.includes(fieldKey)),
    );
    const hasConfig = Object.keys(config).length > 0;
    const normalizedAccentColor = normalizeProviderAccentColor(draft.accentColor);
    const name = label.trim();
    const nextInstance: ProviderInstanceConfig = {
      driver,
      enabled: true,
      ...(name.length > 0 ? { displayName: name } : {}),
      ...(normalizedAccentColor ? { accentColor: normalizedAccentColor } : {}),
      ...(hasConfig ? { config } : {}),
      ...(modelService ? { modelService } : {}),
      ...(choice.kind === "command" && draft.environment.length > 0
        ? { environment: draft.environment }
        : {}),
    };
    const id = ProviderInstanceId.make(instanceId);
    setIsSaving(true);
    setSaveError(null);
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: id,
      instance: nextInstance,
    });
    setIsSaving(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setSaveError(error instanceof Error ? error.message : t("The settings update failed."));
      return;
    }
    onCreated?.(id, driver);
    if (
      signInAfterAdding &&
      (driver === "codex" || choice.kind === "agent" || choice.kind === "agentId")
    ) {
      setCreatedName(name || driverOption.label);
      setCreatedInstanceId(id);
      return;
    }
    toastManager.add({
      type: "success",
      title: t("{provider} added", { provider: name || driverOption.label }),
    });
    onOpenChange(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSave();
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    const { target } = event;
    if (event.key !== "Enter" || event.repeat) return;
    if (!(target instanceof HTMLInputElement) || !event.currentTarget.contains(target)) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.defaultPrevented) {
      flushSync(() => setSaveError(null));
      event.currentTarget.requestSubmit();
    }
  };

  if (addingChatGptAccount) {
    return (
      <AddManagedCodexAccountDialog
        environmentId={environmentId}
        onClose={() => onOpenChange(false)}
      />
    );
  }

  const choiceName =
    choice.kind === "provider"
      ? driverOption.label
      : choice.kind === "agent"
        ? choice.agent.name
        : choice.kind === "command"
          ? t("Local command")
          : t("Registry ID");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <WizardPopup size="wide">
        {createdInstanceId ? (
          <>
            <WizardHeader title={t("Sign in to {provider}", { provider: createdName })} />
            <ProviderWizardAuthenticationStep
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={createdInstanceId}
              onFinish={() => onOpenChange(false)}
            />
          </>
        ) : (
          <>
            <WizardHeader
              title={t("Add provider")}
              description={
                <>
                  {t("Add an account or configure a provider on")} {environmentLabel}.
                </>
              }
            >
              <WizardSteps
                steps={[t("Provider"), t("Details")]}
                currentStep={step}
                summaries={[choiceName, null]}
                showSummaries
                isStepDisabled={(index) =>
                  isSaving || isPreparingRegistryAgent || (index === 1 && options.length === 0)
                }
                onStepChange={(next) => {
                  if (next === step) return;
                  if (next === 0) goBack();
                  else openDetails({ kind: "provider", driver: selectedDriver });
                }}
              />
            </WizardHeader>

            <WizardPanel>
              {step === 0 ? (
                <div className="grid gap-6">
                  {options.length > 0 ? (
                    <ProviderOptionGrid
                      options={options}
                      added={addedDrivers}
                      value={selectedDriver}
                      disabled={isPreparingRegistryAgent}
                      onValueChange={(value) => setSelectedDriver(ProviderDriverKind.make(value))}
                    />
                  ) : null}
                  <AcpRegistrySearchStep
                    environmentId={environmentId}
                    registry={registry}
                    providerInstances={settings.providerInstances}
                    onPrepared={(agent) => openDetails({ kind: "agent", agent })}
                    onManualConfiguration={() => openDetails({ kind: "agentId" })}
                    onLocalConfiguration={() => openDetails({ kind: "command" })}
                    searchInputRef={searchRef}
                  />
                </div>
              ) : null}

              <form
                key={key}
                id={formId}
                ref={formRef}
                noValidate
                className={cn("grid scroll-mt-5 gap-4", step === 0 && "hidden")}
                onSubmit={handleSubmit}
                onKeyDown={handleFormKeyDown}
              >
                {choice.kind === "agent" ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p dir="auto" className="truncate text-sm font-medium text-foreground">
                        {choice.agent.name}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t("Version {version}", { version: choice.agent.version })}
                      </p>
                    </div>
                    <AgentLinks agent={choice.agent} />
                  </div>
                ) : null}
                {choosesCodexAccount ? (
                  <CodexAccountChoice
                    value={codexAccount}
                    environmentLabel={environmentLabel}
                    onChange={setCodexAccount}
                  />
                ) : null}
                <MultipleAccountsNote environmentId={environmentId} driver={driver} />

                {usesChatGpt ? null : (
                  <>
                    <SettingsGroup>
                      <SettingsRow
                        title={<label htmlFor="add-provider-label">{t("Name")}</label>}
                        status={
                          shownNameProblem ? (
                            <span
                              id="add-provider-label-error"
                              role="alert"
                              className="text-destructive"
                            >
                              {shownNameProblem}
                            </span>
                          ) : undefined
                        }
                        control={
                          <div className="w-full @min-[32rem]/settings-row:w-56">
                            <Input
                              ref={nameRef}
                              id="add-provider-label"
                              aria-describedby={
                                shownNameProblem ? "add-provider-label-error" : undefined
                              }
                              aria-invalid={shownNameProblem !== null}
                              size="sm"
                              placeholder={t("e.g. Work")}
                              value={label}
                              onChange={(event) => updateDraft({ label: event.target.value })}
                            />
                          </div>
                        }
                      />
                      {choice.kind === "command" || choice.kind === "agentId" ? (
                        <div
                          data-required
                          className="flex flex-col [&>[data-slot=settings-row]:nth-child(2)]:order-2 [&>[data-slot=settings-row]:nth-child(2)]:border-t [&>[data-slot=settings-row]:nth-child(2)]:border-border/50"
                        >
                          <ProviderSettingsForm
                            definition={driverOption}
                            fieldKeys={choice.kind === "command" ? ["commandPath"] : ["agentId"]}
                            value={draft.config}
                            idPrefix={`add-provider-${key}`}
                            variant="settings"
                            onChange={(config) => updateDraft({ config })}
                            environmentId={environmentId}
                          />
                          {attempted && requiredProblem ? (
                            <p
                              role="alert"
                              className="order-1 px-3 pb-3 text-xs text-destructive sm:px-4"
                            >
                              {requiredProblem}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {choice.kind === "provider" ? (
                        <SettingsRow
                          title={t("Model service")}
                          description={
                            supportsModelService
                              ? t(
                                  "Share a centrally managed API connection and model catalog with this agent.",
                                )
                              : t(
                                  "This agent uses its native account and model configuration instead of a centrally managed model service.",
                                )
                          }
                        >
                          {supportsModelService ? (
                            <ModelServiceBindingFields
                              driver={driver}
                              services={modelServices}
                              binding={modelService}
                              onChange={(binding) => updateDraft({ modelService: binding })}
                            />
                          ) : null}
                        </SettingsRow>
                      ) : null}
                      <SettingsRow
                        title={t("Accent color")}
                        description={t("Optional marker shown in the picker.")}
                        control={
                          <ProviderAccentColorPicker
                            displayName={label || driverOption.label}
                            value={draft.accentColor || undefined}
                            onCommit={(accentColor) => updateDraft({ accentColor })}
                            layout="inline"
                          />
                        }
                      />
                    </SettingsGroup>

                    <Collapsible
                      data-advanced
                      open={advancedOpen}
                      onOpenChange={(next) => setAdvancedOpen(next)}
                    >
                      <div className="w-fit">
                        <CollapsibleTrigger
                          render={<Button type="button" size="sm" variant="ghost" />}
                        >
                          <ChevronRightIcon
                            aria-hidden
                            className={cn("transition-transform", advancedOpen && "rotate-90")}
                          />
                          {t("Advanced")}
                        </CollapsibleTrigger>
                      </div>
                      {/* WizardPanel already animates its height, so the fold opens without its own. */}
                      <CollapsiblePanel animate={false} keepMounted>
                        <SettingsGroup className="mt-2">
                          <SettingsRow
                            title={
                              <label htmlFor="add-provider-instance-id">{t("Instance ID")}</label>
                            }
                            description={
                              <span id="add-provider-instance-id-description">
                                {t(
                                  "How settings files refer to this provider. It can't be changed later.",
                                )}
                              </span>
                            }
                            status={
                              shownIdProblem ? (
                                <span
                                  id="add-provider-instance-id-error"
                                  role="alert"
                                  className="text-destructive"
                                >
                                  {shownIdProblem}
                                </span>
                              ) : undefined
                            }
                            control={
                              <div className="w-full @min-[32rem]/settings-row:w-56">
                                <Input
                                  dir="ltr"
                                  id="add-provider-instance-id"
                                  aria-describedby={
                                    shownIdProblem
                                      ? "add-provider-instance-id-description add-provider-instance-id-error"
                                      : "add-provider-instance-id-description"
                                  }
                                  aria-invalid={shownIdProblem !== null}
                                  size="sm"
                                  spellCheck={false}
                                  value={instanceId}
                                  onChange={(event) =>
                                    updateDraft({ instanceIdOverride: event.target.value })
                                  }
                                />
                              </div>
                            }
                          />
                          {choice.kind === "provider" && visibleDriverSettingsFields.length > 0 ? (
                            <ProviderSettingsForm
                              definition={driverOption}
                              fieldKeys={visibleDriverSettingsFields.map((field) => field.key)}
                              value={draft.config}
                              idPrefix={`add-provider-${key}`}
                              variant="settings"
                              onChange={(config) => updateDraft({ config })}
                              environmentId={environmentId}
                            />
                          ) : null}
                          {choice.kind === "agentId" ? (
                            <ProviderSettingsForm
                              definition={driverOption}
                              fieldKeys={["commandPath", "authMethodId"]}
                              value={draft.config}
                              idPrefix={`add-provider-${key}`}
                              variant="settings"
                              onChange={(config) => updateDraft({ config })}
                              environmentId={environmentId}
                            />
                          ) : null}
                          {choice.kind === "command" ? (
                            <ProviderEnvironmentSection
                              environment={draft.environment}
                              onChange={(environment) => updateDraft({ environment })}
                              secretSources={secretSources}
                            />
                          ) : null}
                        </SettingsGroup>
                      </CollapsiblePanel>
                    </Collapsible>
                  </>
                )}
              </form>
            </WizardPanel>

            {saveError !== null || !canManageProviders ? (
              <div className="px-6 pt-4">
                {saveError !== null ? (
                  <Alert variant="error">
                    <AlertDescription>{saveError}</AlertDescription>
                  </Alert>
                ) : (
                  <Alert variant="info" role="note">
                    <AlertDescription>
                      {t("This session can view providers but can't change their settings.")}
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            ) : null}

            <WizardFooter>
              <Button
                size="sm"
                variant="ghost"
                disabled={isSaving}
                onClick={step === 0 ? close : goBack}
              >
                {step === 0 ? t("Cancel") : t("Back")}
              </Button>
              {step === 1 ? (
                <Button
                  key="add"
                  type="submit"
                  form={formId}
                  size="sm"
                  disabled={isSaving || !canManageProviders || modelServiceError !== null}
                >
                  {isSaving ? (
                    <>
                      <Spinner aria-hidden />
                      {t("Adding...")}
                    </>
                  ) : usesChatGpt ? (
                    t("Continue")
                  ) : (
                    t("Add provider")
                  )}
                </Button>
              ) : options.length > 0 ? (
                <Button
                  key="next"
                  size="sm"
                  disabled={isPreparingRegistryAgent}
                  onClick={() => openDetails({ kind: "provider", driver: selectedDriver })}
                >
                  {t("Next")}
                </Button>
              ) : null}
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
