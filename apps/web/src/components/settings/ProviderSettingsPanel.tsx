import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import { SettingsGroup } from "./SettingsGroup";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  defaultInstanceIdForDriver,
  isRetiredProviderDriver,
  type EnvironmentId,
  type AcpRegistryUrlAuthAction,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type ProjectId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  resolveEnvironmentMachineKind,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import {
  DEFAULT_UNIFIED_SETTINGS,
  type ServerSettingsPatch,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import { PlusIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { cn } from "../../lib/utils";
import { resolveAppModelSelectionState } from "../../modelSelection";
import { orderProviderInstances } from "../../modelOrdering";
import { readLocalApi } from "../../localApi";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  latestProviderCheckedAt,
  providerLastCheckedAtAtom,
  providerManualRefreshStampAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { useEnvironmentSessionState } from "../../state/session";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import {
  isProviderSettingsUpdateCandidate,
  isProviderUpdateActive,
  type ProviderSettingsUpdateCandidate,
} from "../ProviderUpdateLaunchNotification.logic";
import { ProviderUpdatesAction } from "../ProviderUpdatesAction";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { ScrollArea } from "../ui/scroll-area";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

import { stackedThreadToast, toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { AgentProxySettingsRows } from "./AgentProxySettingsRows";
import { ExpandableText } from "./ExpandableText";
import { ProviderInstanceDetail } from "./ProviderInstanceDetail";
import { ProviderInstanceRow } from "./ProviderInstanceRow";
import { providerInstanceView, rebaseProviderInstance } from "./ProviderInstanceParts";
import { useSecretSources } from "./SecretSourceInput";
import { UsageProviderSettings } from "./UsageProviderSettings";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { CursorCliSetupSection } from "./CursorCliSetupSection";
import { PiSetupSection, OmoSetupSection } from "./PiSetupSection";
import { OpenCodeSetupSection } from "./OpenCodeSetupSection";
import { ClaudeSetupSection } from "./ClaudeSetupSection";
import { ModelServiceBindingSection } from "./ModelServiceBindingSection";
import { CodexSetupSection, CodexManagedRuntimeFields } from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { getProviderReinstallCommand } from "./providerStatus";
import { providerClients } from "./providerDriverMeta";
import { searchableSetting } from "./settingsSearch";
import { CompactIdleThreadsRow } from "./SettingsPanels";
import {
  backgroundActivityOverrideSettings,
  buildProviderInstanceUpdatePatch,
  durationToSeconds,
  normalizeIntervalSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
} from "./SettingsPanels.logic";
import {
  PolicyTooltip,
  SettingResetButton,
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import {
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  canWriteProviderOverride,
  classifyProviderEnvironmentAccess,
  isProviderSettingsEnvironmentAvailable,
  providerInstanceFieldsDropped,
  type ProviderEnvironmentAccess,
  resolveProviderInstanceEnablement,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
  withProviderEnabled,
} from "./ProviderSettingsPanel.logic";

function modelListChanges(current: ReadonlyArray<string>, next: ReadonlyArray<string>) {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}

function providerConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

const PROVIDER_SETTINGS = providerClients.definitions.map((definition) => ({
  provider: definition.driverKind,
}));

function configuredString(config: unknown, key: "binaryPath" | "serverUrl"): string {
  if (config === null || typeof config !== "object" || !(key in config)) return "";
  const value: unknown = Reflect.get(config, key);
  return typeof value === "string" ? value.trim() : "";
}

// Subscribe only in the label so checkedAt updates and manual refreshes do not rerender the panel.
function ProviderLastChecked({ environmentId }: { environmentId: EnvironmentId }) {
  const { t: translateUi, language } = useTranslation();
  const lastCheckedAt = useAtomValue(providerLastCheckedAtAtom(environmentId));
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt, language);

  if (lastCheckedRelative.status === "missing") {
    return null;
  }

  if (lastCheckedRelative.status === "invalid") {
    return <span>{translateUi("Checked unavailable")}</span>;
  }

  return (
    <span>
      {translateUi("Checked {time}", {
        time: lastCheckedRelative.suffix
          ? translateUi("{time} ago", { time: lastCheckedRelative.value })
          : lastCheckedRelative.value,
      })}
    </span>
  );
}

function providerEnvironmentDetail(environment: EnvironmentPresentation): string {
  if (environment.entry.target._tag === "PrimaryConnectionTarget")
    return translateCurrent("Primary device");
  return environment.displayUrl ?? translateCurrent("Remote device");
}

const providerCardHeightClassName =
  "@min-[48rem]/providers:h-[min(40rem,calc(100dvh-11rem))] @min-[48rem]/providers:min-h-[28rem]";

function ProviderSettingsPlaceholder({
  deviceTabs,
  icon,
  title,
  description,
  children,
}: {
  readonly deviceTabs?: ReactNode;
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <SettingsSection {...searchableSetting("providers")} variant="plain">
      {deviceTabs ? (
        <div className="flex min-h-11 min-w-0 items-center px-3 sm:px-4">{deviceTabs}</div>
      ) : null}
      <SettingsGroup
        divided={false}
        className={cn(
          providerCardHeightClassName,
          "scrollbar-gutter-both flex overflow-x-hidden overflow-y-auto",
        )}
      >
        <Empty>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{title}</EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          {children ? (
            <div className="flex w-full min-w-0 max-w-xl flex-col items-center gap-4 text-balance text-sm">
              {children}
            </div>
          ) : null}
        </Empty>
      </SettingsGroup>
    </SettingsSection>
  );
}

function EnvironmentUnavailablePlaceholder({
  environment,
  access,
  deviceTabs,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
  readonly deviceTabs?: ReactNode;
}) {
  const { t } = useTranslation();
  const isLoading = access.kind === "loading";
  const title = isLoading
    ? t("Loading provider settings")
    : access.kind === "error"
      ? t("Could not connect to this device")
      : t("Provider settings are unavailable");
  const description = isLoading
    ? access.reason === "permissions"
      ? t("Checking what this session is allowed to change.")
      : t("Waiting for {name}'s configuration.", { name: environment.label })
    : t(connectionStatusTitle(environment.connection));
  const error = isLoading ? null : environment.connection.error;
  // Wedged devices can remain here indefinitely; a spinner would continuously repaint.
  return (
    <ProviderSettingsPlaceholder
      deviceTabs={deviceTabs}
      icon={
        <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(environment.serverConfig)} />
      }
      title={title}
      description={description}
    >
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </ProviderSettingsPlaceholder>
  );
}

interface ProviderSettingsTarget {
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly scoped?: boolean;
  readonly environmentIds?: readonly EnvironmentId[];
  readonly projectIds?: readonly ProjectId[];
}

export function ProviderSettingsPanel(target: ProviderSettingsTarget) {
  return (
    <SettingsPageContainer className="@container/providers gap-8">
      <ProviderSettingsPanelContent
        key={`${target.environmentId ?? ""}:${target.instanceId ?? ""}`}
        {...target}
      />
    </SettingsPageContainer>
  );
}

function ProviderSettingsPanelContent(target: ProviderSettingsTarget) {
  const { t: translateUi } = useTranslation();
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const searchTargetId = useSettingsSearchTargetId();
  const options = buildProviderEnvironmentOptions(
    environments,
    primaryEnvironmentId,
    target.environmentIds,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    target.environmentId ?? primaryEnvironmentId,
  );
  const targetEnvironmentMissing =
    target.environmentId !== undefined &&
    selectedEnvironmentId === target.environmentId &&
    !options.some((environment) => environment.environmentId === target.environmentId);
  const effectiveEnvironmentId =
    target.scoped || targetEnvironmentMissing
      ? target.environmentId
      : resolveSelectedProviderEnvironmentId(options, selectedEnvironmentId, primaryEnvironmentId);
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const selectedEnvironmentCanRenderSettings =
    selectedEnvironment !== null &&
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: selectedEnvironment.connection.phase,
      hasServerConfig: selectedEnvironment.serverConfig !== null,
    });
  const searchableEnvironmentId = options.find((environment) =>
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: environment.connection.phase,
      hasServerConfig: environment.serverConfig !== null,
    }),
  )?.environmentId;
  let searchRedirectEnvironmentId: EnvironmentId | undefined;
  {
    if (
      !target.scoped &&
      (searchTargetId === searchableSetting("provider-health-check-interval").id ||
        searchTargetId === searchableSetting("provider-auto-update").id ||
        searchTargetId === searchableSetting("agent-proxy").id ||
        searchTargetId === searchableSetting("compact-idle-threads").id ||
        searchTargetId === searchableSetting("usage-providers").id) &&
      !selectedEnvironmentCanRenderSettings &&
      searchableEnvironmentId !== undefined
    ) {
      searchRedirectEnvironmentId = searchableEnvironmentId;
    }
  }
  if (
    searchRedirectEnvironmentId !== undefined &&
    searchRedirectEnvironmentId !== selectedEnvironmentId
  ) {
    setSelectedEnvironmentId(searchRedirectEnvironmentId);
  }
  const onlyPrimaryDevice =
    options.length === 1 && options[0]?.entry.target._tag === "PrimaryConnectionTarget";
  const deviceTabs =
    !target.scoped && !onlyPrimaryDevice && options.length > 0 ? (
      <div className="h-11 min-w-0 flex-1">
        <ScrollArea radius="none" hideScrollbars scrollFade>
          <div className="py-2">
            <ToggleGroup
              aria-label={translateUi("Devices")}
              variant="segmented"
              value={effectiveEnvironmentId ? [effectiveEnvironmentId] : []}
              onValueChange={(next) => {
                const environment = options.find((option) => option.environmentId === next[0]);
                if (environment) setSelectedEnvironmentId(environment.environmentId);
              }}
            >
              {options.map((environment) => {
                const machine = resolveEnvironmentMachineKind(environment.serverConfig);
                const detail = providerEnvironmentDetail(environment);
                const statusText = translateUi(connectionStatusTitle(environment.connection));
                return (
                  <SharedTooltipTrigger
                    key={environment.environmentId}
                    render={
                      <Toggle value={environment.environmentId}>
                        <EnvironmentMachineIcon
                          kind={machine}
                          className="size-3.5 shrink-0"
                          aria-hidden
                        />
                        <span dir="auto" className="min-w-0 max-w-[min(10rem,42cqw)] truncate">
                          {environment.label}
                        </span>
                        {environment.connection.phase !== "connected" ? (
                          <ConnectionStatusDot
                            dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                            pingClassName={connectionPhasePingClassName(
                              environment.connection.phase,
                            )}
                          />
                        ) : null}
                        <span className="sr-only">
                          {detail}, {statusText}
                        </span>
                      </Toggle>
                    }
                    side="top"
                    label={
                      <>
                        {detail} · {statusText}
                      </>
                    }
                  />
                );
              })}
            </ToggleGroup>
          </div>
        </ScrollArea>
      </div>
    ) : null;

  return (
    <>
      {targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          deviceTabs={deviceTabs}
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={translateUi("Device unavailable")}
          description={translateUi(
            "Reconnect this device to set up its provider, or select another device.",
          )}
        />
      ) : null}
      {options.length === 0 && !targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={isReady ? translateUi("No connected devices") : translateUi("Loading devices")}
          description={
            isReady
              ? translateUi("Connect an execution environment before configuring providers.")
              : translateUi("Reading connected execution environments.")
          }
        />
      ) : null}

      {selectedEnvironment ? (
        <RemoteSessionGatedProviderSettings
          key={selectedEnvironment.environmentId}
          environment={selectedEnvironment}
          deviceTabs={deviceTabs}
          targetInstanceId={
            target.environmentId === undefined ||
            selectedEnvironment.environmentId === target.environmentId
              ? target.instanceId
              : undefined
          }
          projectIds={target.projectIds ?? []}
        />
      ) : null}
    </>
  );
}

function RemoteSessionGatedProviderSettings({
  environment,
  deviceTabs,
  targetInstanceId,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const sessionState = useEnvironmentSessionState(environment.environmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess,
  });
  const reconnecting =
    environment.serverConfig !== null &&
    sessionState.data?.authenticated === true &&
    (environment.connection.phase === "connecting" ||
      environment.connection.phase === "reconnecting");
  if (environment.connection.phase === "connecting" && !reconnecting && !deviceTabs) {
    return <SettingsLoadingNotice />;
  }
  if (!reconnecting && access.kind !== "editable" && access.kind !== "read-only") {
    return (
      <EnvironmentUnavailablePlaceholder
        environment={environment}
        access={access}
        deviceTabs={deviceTabs}
      />
    );
  }
  return (
    <EnvironmentProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      readOnly={access.kind !== "editable"}
      reconnecting={reconnecting}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
    />
  );
}

const NO_PROJECT_IDS: readonly ProjectId[] = [];
const NO_FAVORITES: UnifiedSettings["favorites"] = [];

const lastProviderSelection = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ProviderInstanceId | undefined>(undefined).pipe(Atom.keepAlive),
);

export function EnvironmentProviderSettings({
  environmentId,
  environmentLabel,
  readOnly = false,
  reconnecting = false,
  deviceTabs,
  targetInstanceId,
  openInstanceId,
  onOpenInstance,
  projectIds = NO_PROJECT_IDS,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  /** The open provider, or undefined for the first one. */
  readonly openInstanceId?: ProviderInstanceId | undefined;
  readonly onOpenInstance?: ((instanceId: ProviderInstanceId | null) => void) | undefined;
  readonly projectIds?: readonly ProjectId[];
  readonly readOnly?: boolean;
  readonly reconnecting?: boolean;
}) {
  const { t } = useTranslation();
  const registry = useContext(RegistryContext);
  const settings = useEnvironmentSettings(environmentId);
  const sessionState = useEnvironmentSessionState(environmentId);
  const canWriteSettings =
    useEnvironmentScope(environmentId, AuthSettingsWriteScope) && !reconnecting;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  // Hide overrides on older servers that silently ignore providerInstances patches.
  const supportsProjectProviderOverrides = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.projectProviderInstanceOverrides === true,
  );
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const startProviderInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
  });
  const uninstallAcpRegistryManagedBinary = useAtomCommand(
    serverEnvironment.uninstallAcpRegistryManagedBinary,
    { reportFailure: false },
  );
  const acceptAcpRegistryUrlAuth = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, {
    reportFailure: false,
  });
  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isAddInstanceDialogOpen, setIsAddInstanceDialogOpen] = useState(false);
  const [internalOpenInstanceId, setInternalOpenInstanceId] = useState<
    ProviderInstanceId | undefined
  >(openInstanceId ?? targetInstanceId);
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const createdInstanceId = useRef<ProviderInstanceId | null>(null);
  const refreshingRef = useRef(false);
  const updatingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());
  const requestedOpenInstanceId = openInstanceId ?? internalOpenInstanceId;
  const lastSelectedId = useAtomValue(lastProviderSelection(environmentId));
  const requestOpenInstance = useStableCallback((instanceId: ProviderInstanceId | null) => {
    onOpenInstance?.(instanceId);
    if (openInstanceId === undefined) {
      registry.set(lastProviderSelection(environmentId), instanceId ?? undefined);
      setInternalOpenInstanceId(instanceId ?? undefined);
    }
  });
  const readOpenInstance = useStableCallback(() => requestedOpenInstanceId);

  const acceptUrlAuthentication = useStableCallback(
    (instanceId: ProviderInstanceId, action: AcpRegistryUrlAuthAction) => {
      void acceptAcpRegistryUrlAuth({
        environmentId,
        input: { instanceId, elicitationId: action.elicitationId },
      }).then((result) => {
        if (result._tag === "Success" && !result.value.accepted) {
          toastManager.add({
            type: "warning",
            title: t("Authentication request expired"),
            description: t("Refresh the provider and start the authentication flow again."),
          });
          return;
        }
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: t("Could not continue authentication"),
            description:
              error instanceof Error ? error.message : t("The authentication request expired."),
          });
        }
      });
    },
  );

  const visibleProviderSettings = PROVIDER_SETTINGS.filter(
    (providerSettings) =>
      providerSettings.provider !== "cursor" ||
      serverProviders.some(
        (provider) =>
          provider.instanceId === defaultInstanceIdForDriver(ProviderDriverKind.make("cursor")),
      ),
  );
  const resolvedBackgroundActivity = resolveServerBackgroundActivitySettings(settings);
  const providerHealthPreset = getBackgroundActivityPresetSettings(
    resolvedBackgroundActivity.profile,
  ).providerHealthRefreshInterval;
  const providerHealthRefreshIntervalSeconds = durationToSeconds(
    resolvedBackgroundActivity.providerHealthRefreshInterval,
  );
  const defaultProviderHealthRefreshIntervalSeconds = durationToSeconds(providerHealthPreset);

  const refreshProviders = () => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    const refreshedEnvironmentId = environmentId;
    void (async () => {
      const result = await refreshServerProviders({
        environmentId: refreshedEnvironmentId,
        input: { refreshModels: true, reloadSecrets: true },
      });
      refreshingRef.current = false;
      setIsRefreshingProviders(false);
      if (result._tag === "Success") {
        const serverCheckedAt = latestProviderCheckedAt(
          registry.get(serverEnvironment.providersValueAtom(refreshedEnvironmentId)) ??
            EMPTY_SERVER_PROVIDERS,
        );
        registry.set(providerManualRefreshStampAtom(refreshedEnvironmentId), {
          refreshedAt: new Date().toISOString(),
          serverCheckedAt,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        console.warn(t("Failed to refresh providers"), {
          operation: "refresh-providers",
          environmentId: refreshedEnvironmentId,
          ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
        });
      }
    })();
  };

  const runProviderUpdate = useStableCallback(
    async (
      candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
      targetVersion?: string,
      managed = false,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Guard re-entry with a ref; deferred state updates cannot gate dispatch.
      if (updatingInstanceIdsRef.current.has(candidate.instanceId)) {
        return;
      }
      updatingInstanceIdsRef.current.add(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => new Set(previous).add(candidate.instanceId));

      const result = managed
        ? await startProviderInstall({
            environmentId,
            input: { instanceId: candidate.instanceId, updateManagedOnly: true },
          })
        : await updateProvider({
            environmentId,
            input: {
              provider: candidate.driver,
              instanceId: candidate.instanceId,
              ...(targetVersion ? { targetVersion } : {}),
            },
          });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("Could not update {name}", {
              name: PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver,
            }),
            description:
              error instanceof Error
                ? error.message
                : t("The provider update command could not be started."),
          }),
        );
      }
      updatingInstanceIdsRef.current.delete(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => {
        if (!previous.has(candidate.instanceId)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(candidate.instanceId);
        return next;
      });
    },
  );

  interface InstanceRow {
    readonly instanceId: ProviderInstanceId;
    /** Undefined for a default slot the user never configured. */
    readonly explicitInstance: ProviderInstanceConfig | undefined;
    readonly driverKind: ProviderDriverKind;
    readonly isDefault: boolean;
    readonly isDirty?: boolean;
  }

  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    const driver = instance.driver;
    const list = instancesByDriver.get(driver) ?? [];
    list.push([rawId as ProviderInstanceId, instance]);
    instancesByDriver.set(driver, list);
  }

  const unorderedRows: InstanceRow[] = [];
  const visibleDriverKinds = new Set<ProviderDriverKind>(
    visibleProviderSettings.map((providerSettings) => providerSettings.provider),
  );

  for (const providerSettings of visibleProviderSettings) {
    const driver = providerSettings.provider;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    // An instance of another driver can own this id; it is listed under its own driver.
    const slotTakenByOtherDriver =
      explicitInstance !== undefined && explicitInstance.driver !== driver;
    const isDirty = explicitInstance !== undefined;
    if (isDirty && !slotTakenByOtherDriver) {
      unorderedRows.push({
        instanceId: defaultInstanceId,
        explicitInstance,
        driverKind: driver,
        isDefault: true,
        isDirty,
      });
    }
    for (const [id, instance] of instancesByDriver.get(providerSettings.provider) ?? []) {
      if (id === defaultInstanceId) continue;
      unorderedRows.push({
        instanceId: id,
        explicitInstance: instance,
        driverKind: instance.driver,
        isDefault: false,
      });
    }
  }
  for (const [driver, list] of instancesByDriver) {
    if (visibleDriverKinds.has(driver)) continue;
    for (const [id, instance] of list) {
      unorderedRows.push({
        instanceId: id,
        explicitInstance: instance,
        driverKind: instance.driver,
        isDefault: false,
      });
    }
  }
  const deletedDefaultInstanceIds = new Set<string>(settings.deletedDefaultProviderInstances ?? []);
  const rows = orderProviderInstances(
    unorderedRows.filter(
      (row) => !row.isDefault || !deletedDefaultInstanceIds.has(String(row.instanceId)),
    ),
    settings.providerInstanceOrder,
  );

  // A provider that was asked for but is gone is not swapped for another account.
  const openInstanceMissing =
    requestedOpenInstanceId !== undefined &&
    !rows.some((row) => row.instanceId === requestedOpenInstanceId);
  const openRow =
    requestedOpenInstanceId === undefined
      ? (rows.find((row) => row.instanceId === lastSelectedId) ?? rows[0])
      : rows.find((row) => row.instanceId === requestedOpenInstanceId);

  const persistInstance = async (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
    textGenerationModelSelection?: Parameters<
      typeof buildProviderInstanceUpdatePatch
    >[0]["textGenerationModelSelection"],
  ) => {
    if (readOnly) return false;
    const { providerInstances: _providerInstances, ...patch } = buildProviderInstanceUpdatePatch({
      settings,
      instanceId,
      instance: next,
      textGenerationModelSelection,
    });
    const result = await persistProviderInstance(
      { operation: "upsert", instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: t("Could not update provider instance"),
        description: error instanceof Error ? error.message : t("The settings update failed."),
      });
      return false;
    }
    if (
      result._tag === "Success" &&
      providerInstanceFieldsDropped(next, result.value.providerInstances?.[instanceId])
    ) {
      toastManager.add({
        type: "error",
        title: t("Could not update provider instance"),
        description: t("This environment does not support this setting. Update Cox on it."),
      });
      return false;
    }
    return result._tag === "Success";
  };

  const updateInstance = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ) => {
      const isDisabling = next.enabled === false && resolveProviderInstanceEnabled(previous);
      const shouldClearTextGen =
        isDisabling &&
        resolveAppModelSelectionState(settings, serverProviders).instanceId === instanceId &&
        readEnvironmentScope(environmentId, AuthSettingsWriteScope);
      return persistInstance(
        instanceId,
        next,
        shouldClearTextGen ? DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection : undefined,
      );
    },
  );

  const deleteInstance = useStableCallback(
    async (instanceId: ProviderInstanceId, instance: ProviderInstanceConfig, isDefault = false) => {
      const confirmed = await readLocalApi()?.dialogs.confirm(
        t("Delete provider instance '{name}'?", { name: instanceId }),
        { variant: "destructive" },
      );
      if (!confirmed || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      const updateResult = await persistProviderInstance({
        operation: "remove",
        instanceId,
        ...(isDefault ? { driver: instance.driver } : {}),
      });
      if (updateResult._tag === "Failure") {
        const error = squashAtomCommandFailure(updateResult);
        toastManager.add({
          type: "error",
          title: t("Could not delete provider instance"),
          description: error instanceof Error ? error.message : t("The settings update failed."),
        });
        return;
      }
      if (!isDefault && readOpenInstance() === instanceId) requestOpenInstance(null);

      if (instance.driver !== ProviderDriverKind.make("acpRegistry")) return;
      if (providerConfigString(instance.config, "source") === "local") return;
      const agentId = providerConfigString(instance.config, "agentId");
      if (agentId === null) return;

      // Concurrent removals race client snapshots; let the server decide whether the agent remains in use.
      const uninstallResult = await uninstallAcpRegistryManagedBinary({
        environmentId,
        input: { agentId },
      });
      if (uninstallResult._tag === "Failure" && !isAtomCommandInterrupted(uninstallResult)) {
        const error = squashAtomCommandFailure(uninstallResult);
        toastManager.add({
          type: "warning",
          title: t("Provider deleted, but managed files remain"),
          description: error instanceof Error ? error.message : t("Managed binary cleanup failed."),
        });
      }
    },
  );

  const resetDefaultInstance = useStableCallback(async (driverKind: ProviderDriverKind) => {
    const result = await persistProviderInstance({
      operation: "reset",
      instanceId: defaultInstanceIdForDriver(driverKind),
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: t("Could not reset provider instance"),
        description: error instanceof Error ? error.message : t("The settings update failed."),
      });
    }
  });

  const writeProjectOverride = useStableCallback(
    (instanceId: ProviderInstanceId, next: boolean | undefined) => {
      updateSettings({
        projectSettingsOverrides: buildProviderInstanceOverridePatch(
          settings,
          projectIds,
          instanceId,
          next,
        ),
      });
    },
  );

  const moveInstance = useStableCallback((instanceId: ProviderInstanceId, direction: -1 | 1) => {
    const index = rows.findIndex((row) => row.instanceId === instanceId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= rows.length) return;
    const next = rows.map((row) => row.instanceId);
    const current = next[index];
    const displaced = next[nextIndex];
    if (current === undefined || displaced === undefined) return;
    next[index] = displaced;
    next[nextIndex] = current;
    updateSettings({ providerInstanceOrder: next });
  });

  const openAddDialog = () => {
    createdInstanceId.current = null;
    setIsAddInstanceDialogOpen(true);
  };
  const stableUpdateModelPreferences = useStableCallback(async (patch: ServerSettingsPatch) => {
    const result = await updateModelPreferences(patch);
    return result?._tag === "Success";
  });
  const actions: ProviderInstanceRowActions = {
    acceptUrlAuthentication,
    runProviderUpdate,
    updateInstance,
    deleteInstance,
    resetDefaultInstance,
    writeProjectOverride,
    updateModelPreferences: stableUpdateModelPreferences,
  };
  // resolveModelPreferences falls back to a fresh `[]`; keep it stable for the rows.
  const favorites = settings.favorites.length > 0 ? settings.favorites : NO_FAVORITES;

  const renderProviderInstance = (row: InstanceRow, mode: "list" | "editor") => {
    const rowIndex = rows.findIndex((candidate) => candidate.instanceId === row.instanceId);
    const enablement = resolveProviderInstanceEnablement(
      settings,
      {
        instanceId: row.instanceId,
        driver: row.driverKind,
        explicitInstance: row.explicitInstance,
      },
      projectIds.length > 0 ? projectIds : null,
      supportsProjectProviderOverrides,
    );
    const projectOverrideDisabled =
      enablement.projectDenial !== undefined ||
      !canWriteProviderOverride(
        sessionState.hasError ? null : sessionState.data,
        settings,
        projectIds,
        row.instanceId,
      );
    return (
      <ProviderInstanceEntry
        key={`${mode}:${row.instanceId}`}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={row.instanceId}
        driver={row.driverKind}
        explicitInstance={row.explicitInstance}
        isDefault={row.isDefault}
        isDirty={row.isDirty === true}
        mode={mode}
        selected={mode === "list" && openRow?.instanceId === row.instanceId}
        onOpenInstance={requestOpenInstance}
        readOnly={readOnly}
        canWriteSettings={canWriteSettings}
        liveProvider={serverProviders.find((candidate) => candidate.instanceId === row.instanceId)}
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        showProjectOverride={enablement.projectScoped}
        projectOverridden={enablement.overridden}
        projectOverrideMixed={enablement.mixed}
        projectOverrideEffectiveEnabled={enablement.enabled}
        projectOverrideDisabled={projectOverrideDisabled}
        modelPreferences={settings.providerModelPreferences?.[row.instanceId]}
        favorites={favorites}
        actions={actions}
        onMove={mode === "list" && !readOnly ? moveInstance : undefined}
        canMoveUp={rowIndex > 0}
        canMoveDown={rowIndex >= 0 && rowIndex < rows.length - 1}
      />
    );
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("providers")}
        variant="plain"
        headerAction={
          <div className="flex min-w-0 max-w-full items-center gap-2">
            {reconnecting ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t("Reconnecting...")}
              </span>
            ) : (
              <ProviderUpdatesAction />
            )}
            <SharedTooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={reconnecting || isRefreshingProviders || !canRefreshProviders}
                  aria-busy={isRefreshingProviders}
                  onClick={() => void refreshProviders()}
                >
                  <RefreshIcon refreshing={isRefreshingProviders} />
                  <span className="sr-only">{t("Refresh provider status")}</span>
                  <span className="min-w-0 max-w-36 truncate sm:max-w-52">
                    {isRefreshingProviders ? (
                      t("Refreshing providers")
                    ) : (
                      <ProviderLastChecked environmentId={environmentId} />
                    )}
                  </span>
                </Button>
              }
              side="top"
              label={t("Refresh provider status")}
            />
            {!readOnly && !reconnecting ? (
              <Button size="xs" variant="outline" onClick={openAddDialog}>
                <PlusIcon />
                {t("Add provider")}
              </Button>
            ) : null}
          </div>
        }
      >
        {deviceTabs ? (
          <div className="flex min-h-11 min-w-0 items-center gap-2 px-3 sm:px-4">{deviceTabs}</div>
        ) : null}
        {readOnly && !reconnecting ? (
          <SettingsGroup divided={false} className="overflow-hidden">
            <SettingsRow
              title={t("Limited permissions")}
              description={t(
                "This session can view {name}'s providers but can't change their settings.",
                { name: environmentLabel },
              )}
            />
          </SettingsGroup>
        ) : null}
        <SettingsGroup
          divided={false}
          className={cn(
            providerCardHeightClassName,
            "overflow-hidden @min-[48rem]/providers:grid @min-[48rem]/providers:grid-cols-[clamp(14rem,24%,17rem)_minmax(0,1fr)]",
          )}
        >
          {rows.length > 0 ? (
            <div className="min-h-0 border-b border-border/50 bg-muted/10 @min-[48rem]/providers:flex @min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-col @min-[48rem]/providers:border-r @min-[48rem]/providers:border-b-0">
              <div className="@min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-1 [&_[data-slot=scroll-area-viewport]]:max-h-[min(14rem,32dvh)] @min-[48rem]/providers:[&_[data-slot=scroll-area-viewport]]:max-h-none">
                <ScrollArea scrollFade chainVerticalScroll hideScrollbars radius="none">
                  <nav aria-label={t("Providers")} className="flex w-full flex-col gap-0.5 p-1.5">
                    {rows.map((row) => renderProviderInstance(row, "list"))}
                  </nav>
                </ScrollArea>
              </div>
            </div>
          ) : null}

          <div
            data-provider-detail
            className="min-w-0 @min-[48rem]/providers:h-full @min-[48rem]/providers:min-h-0"
          >
            {openRow ? (
              <ScrollArea key={openRow.instanceId} scrollFade chainVerticalScroll>
                {/* Flat sections run dividers edge to edge and inset text like the list beside them. */}
                <div className="space-y-5 py-3 [&_[data-slot=settings-group]]:rounded-none [&_[data-slot=settings-group]]:border-x-0 [&_[data-slot=settings-group]]:border-t [&_[data-slot=settings-group]]:border-b-0 [&_[data-slot=settings-group]]:border-border/50 [&_[data-slot=settings-group]]:bg-transparent @min-[48rem]/providers:space-y-4">
                  {renderProviderInstance(openRow, "editor")}
                </div>
              </ScrollArea>
            ) : (
              <div className="space-y-1 p-6 text-sm text-muted-foreground">
                <p>
                  {openInstanceMissing
                    ? t("This provider is no longer available on this device.")
                    : t("No providers configured.")}
                </p>
                {!openInstanceMissing && (
                  <p>
                    {t(
                      "Providers run your conversations. Model services supply the models and channels they use.",
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        </SettingsGroup>
      </SettingsSection>

      <UsageProviderSettings
        key={environmentId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        sources={settings.usageLimitSources}
        readOnly={readOnly}
      />

      <FoldedSettingsSection
        id="provider-advanced"
        title={t("Advanced")}
        headerPlacement="outside"
        targetIds={[
          searchableSetting("provider-auto-update").id,
          searchableSetting("provider-health-check-interval").id,
          searchableSetting("agent-proxy").id,
          searchableSetting("compact-idle-threads").id,
        ]}
      >
        <SettingsRow
          {...searchableSetting("provider-auto-update")}
          settingKeys={["autoUpdateProviders"]}
          description={t(
            "Install newer provider CLIs when no agent is working. Needs provider update checks; pinned or manually installed CLIs are left alone.",
          )}
          control={
            <Switch
              checked={settings.autoUpdateProviders}
              disabled={readOnly || !canManageProviders}
              onCheckedChange={(checked) =>
                updateSettings({ autoUpdateProviders: Boolean(checked) })
              }
              aria-label={t("Automatically update provider CLIs")}
            />
          }
        />
        <SettingsRow
          id={searchableSetting("provider-health-check-interval").id}
          title={
            <span className="inline-flex items-center gap-1.5">
              {t(searchableSetting("provider-health-check-interval").title)}
              <PolicyTooltip>
                {t(
                  "This interval is configured here, then the shared Background activity policy decides whether provider probes may run when the timer fires. Custom intervals appear as Advanced in Maintenance settings.",
                )}
              </PolicyTooltip>
            </span>
          }
          description={t(
            "Refresh provider status, versions, and models in the background. Set to 0 to disable.",
          )}
          resetAction={
            providerHealthRefreshIntervalSeconds !== defaultProviderHealthRefreshIntervalSeconds ? (
              <span
                inert={!canWriteSettings}
                className={!canWriteSettings ? "opacity-50" : undefined}
              >
                <SettingResetButton
                  label={t("provider health check interval")}
                  onClick={() =>
                    updateSettings(
                      backgroundActivityOverrideSettings(
                        settings.backgroundActivity,
                        resolvedBackgroundActivity,
                        { providerHealthRefreshInterval: undefined },
                      ),
                    )
                  }
                />
              </span>
            ) : null
          }
          control={
            <div
              inert={!canWriteSettings}
              aria-disabled={!canWriteSettings || undefined}
              className={cn(
                "flex shrink-0 items-center gap-2",
                !canWriteSettings && "opacity-50 select-none",
              )}
            >
              <div className="w-32">
                <NumberField
                  value={providerHealthRefreshIntervalSeconds}
                  min={0}
                  step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
                  size="sm"
                  onValueChange={(value) =>
                    updateSettings(
                      backgroundActivityOverrideSettings(
                        settings.backgroundActivity,
                        resolvedBackgroundActivity,
                        {
                          providerHealthRefreshInterval: Duration.seconds(
                            normalizeIntervalSeconds(value),
                          ),
                        },
                      ),
                    )
                  }
                >
                  <NumberFieldGroup>
                    <NumberFieldDecrement
                      aria-label={t("Decrease provider health check interval")}
                    />
                    <NumberFieldInput
                      aria-label={t("Provider health check interval in seconds")}
                      onKeyDown={commitNumberFieldOnEnter}
                    />
                    <NumberFieldIncrement
                      aria-label={t("Increase provider health check interval")}
                    />
                  </NumberFieldGroup>
                </NumberField>
              </div>
              <span className="text-xs text-muted-foreground">{t("seconds")}</span>
            </div>
          }
        />
        <AgentProxySettingsRows
          settings={settings}
          canWriteSettings={canWriteSettings}
          updateSettings={updateSettings}
        />
        <CompactIdleThreadsRow />
      </FoldedSettingsSection>

      {isAddInstanceDialogOpen && !readOnly ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onOpenChange={(open) => {
            setIsAddInstanceDialogOpen(open);
            if (!open && createdInstanceId.current) {
              requestOpenInstance(createdInstanceId.current);
              createdInstanceId.current = null;
            }
          }}
          // Opened once the dialog closes, since it may still be signing the new account in.
          onCreated={(instanceId) => {
            createdInstanceId.current = instanceId;
          }}
        />
      ) : null}
    </>
  );
}

interface ProviderInstanceRowActions {
  readonly acceptUrlAuthentication: (
    instanceId: ProviderInstanceId,
    action: AcpRegistryUrlAuthAction,
  ) => void;
  readonly runProviderUpdate: (
    candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
    targetVersion?: string,
    managed?: boolean,
  ) => Promise<void>;
  readonly updateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly deleteInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
    isDefault?: boolean,
  ) => Promise<void>;
  readonly resetDefaultInstance: (driverKind: ProviderDriverKind) => Promise<void>;
  readonly writeProjectOverride: (
    instanceId: ProviderInstanceId,
    next: boolean | undefined,
  ) => void;
  readonly updateModelPreferences: (patch: ServerSettingsPatch) => Promise<boolean>;
}

const NO_MODELS: ReadonlyArray<string> = [];

/** Stable props let this boundary return cached cards even when settings rebuild parent row elements. */
function ProviderInstanceEntry({
  environmentId,
  environmentLabel,
  instanceId,
  driver,
  explicitInstance,
  isDefault,
  isDirty,
  mode,
  selected,
  onOpenInstance,
  onMove,
  canMoveUp,
  canMoveDown,
  readOnly: scopeReadOnly,
  canWriteSettings,
  liveProvider,
  isUpdateDispatching,
  showProjectOverride,
  projectOverridden,
  projectOverrideMixed,
  projectOverrideEffectiveEnabled,
  projectOverrideDisabled,
  modelPreferences,
  favorites,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly isDefault: boolean;
  readonly isDirty: boolean;
  readonly mode: "list" | "editor";
  readonly selected: boolean;
  readonly onOpenInstance: (instanceId: ProviderInstanceId | null) => void;
  readonly onMove: ((instanceId: ProviderInstanceId, direction: -1 | 1) => void) | undefined;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly isUpdateDispatching: boolean;
  readonly showProjectOverride: boolean;
  readonly projectOverridden: boolean;
  readonly projectOverrideMixed: boolean;
  readonly projectOverrideEffectiveEnabled: boolean;
  readonly projectOverrideDisabled: boolean;
  readonly modelPreferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly favorites: UnifiedSettings["favorites"];
  readonly actions: ProviderInstanceRowActions;
}) {
  const { t: translateUi, language } = useTranslation();
  const allProjects = useProjects();
  const secretSources = useSecretSources(environmentId);
  const acpProjects =
    mode === "editor" &&
    (liveProvider?.driver === "acpRegistry" || liveProvider?.nativeSessions?.canList === true)
      ? allProjects.filter((project) => project.environmentId === environmentId)
      : undefined;
  const [instanceState, setInstanceState] = useState<{
    readonly explicit: ProviderInstanceConfig | undefined;
    /** The last edit waiting for its save, which stands in for the instance until one lands. */
    readonly local: ProviderInstanceConfig | undefined;
    readonly pending: number;
  }>({ explicit: explicitInstance, local: undefined, pending: 0 });
  if (explicitInstance !== instanceState.explicit) {
    // A save that finishes after another instance was chosen leaves that one's edits alone.
    setInstanceState((previous) =>
      previous.pending === 0
        ? { ...previous, explicit: explicitInstance, local: undefined }
        : { ...previous, explicit: explicitInstance },
    );
  }
  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const instance = instanceState.local ?? instanceState.explicit ?? { driver };
  const retired = isRetiredProviderDriver(driver);
  const readOnly = scopeReadOnly || retired;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canUpdate = canManageProviders && !readOnly;
  const driverOption = providerClients.get(driver);
  const mayUpdateManaged =
    canUpdate &&
    liveProvider?.enabled === true &&
    liveProvider.installed &&
    liveProvider.setup?.canInstall === true &&
    liveProvider.versionAdvisory?.status === "behind_latest" &&
    liveProvider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    liveProvider.compatibilityAdvisory?.latestVersionStatus !== "unsupported";
  const managedInstall = useEnvironmentQuery(
    mayUpdateManaged
      ? serverEnvironment.providerInstallState({ environmentId, input: { instanceId } })
      : null,
  );
  const installation = managedInstall.data;
  const hasManagedUpdate =
    installation?.source === "managed" &&
    installation.installedVersion !== null &&
    liveProvider?.version?.replace(/^v/i, "") === installation.installedVersion.replace(/^v/i, "");
  const isManagedUpdating =
    hasManagedUpdate &&
    (installation.phase === "downloading" ||
      installation.phase === "extracting" ||
      installation.phase === "verifying");
  const updateCandidate =
    liveProvider !== undefined &&
    (isProviderSettingsUpdateCandidate(liveProvider) ||
      getProviderReinstallCommand(liveProvider) !== null)
      ? liveProvider
      : undefined;
  const isInstanceUpdateRunning =
    isUpdateDispatching ||
    isManagedUpdating ||
    (liveProvider !== undefined && isProviderUpdateActive(liveProvider));
  const hiddenModels = modelPreferences?.hiddenModels ?? NO_MODELS;
  const modelOrder = modelPreferences?.modelOrder ?? NO_MODELS;
  const favoriteModels = Arr.filterMap(favorites, (favorite) =>
    favorite.provider === instanceId ? Result.succeed(favorite.model) : Result.failVoid,
  );
  const resetLabel = driverOption?.label ?? String(driver);
  const projectOverride =
    showProjectOverride && !retired
      ? {
          overridden: projectOverridden,
          mixed: projectOverrideMixed,
          effectiveEnabled: projectOverrideEffectiveEnabled,
          disabled: projectOverrideDisabled || !canWriteSettings,
          denial: undefined,
          onChange: (next: boolean) => actions.writeProjectOverride(instanceId, next),
          onReset: () => actions.writeProjectOverride(instanceId, undefined),
        }
      : undefined;
  const codexSetupMode = driver === "codex" ? readCodexSetupMode(instance.config) : null;
  const recommendedVersion = liveProvider?.compatibilityAdvisory?.recommendedVersion;
  const canInstallRecommended =
    canUpdate &&
    liveProvider !== undefined &&
    Boolean(liveProvider.compatibilityAdvisory?.message) &&
    Boolean(recommendedVersion) &&
    liveProvider.versionAdvisory?.canInstallVersion === true;
  const managedUpdateProgress = isManagedUpdating ? (installation?.message ?? null) : null;
  const managedUpdateProblem =
    hasManagedUpdate && installation?.phase === "failed" ? installation.message : null;
  // Bridges edits queued in one tick, which the next render has not applied yet.
  const latestInstanceRef = useRef<ProviderInstanceConfig | undefined>(undefined);
  const explicit = instanceState.explicit;
  useEffect(() => {
    // A new explicit instance makes any edit queued for the previous one stale.
    if (explicit === undefined) return;
    latestInstanceRef.current = undefined;
  }, [explicit]);
  const updateInstanceQueued = useStableCallback(
    (next: ProviderInstanceConfig): Promise<boolean> => {
      const base = instance;
      const latest = latestInstanceRef.current ?? base;
      const rebased = rebaseProviderInstance(base, next, latest);
      latestInstanceRef.current = rebased;
      setInstanceState((previous) => ({
        ...previous,
        local: rebased,
        pending: previous.pending + 1,
      }));
      const task = saveQueueRef.current.then(() =>
        actions.updateInstance(instanceId, latest, rebased),
      );
      saveQueueRef.current = task.then(
        () => true,
        () => false,
      );
      return task.then(
        (saved) => {
          setInstanceState((previous) => ({ ...previous, pending: previous.pending - 1 }));
          return saved;
        },
        (error: unknown) => {
          setInstanceState((previous) => ({ ...previous, pending: previous.pending - 1 }));
          throw error;
        },
      );
    },
  );
  const versionView = providerInstanceView(
    {
      instance,
      provider: liveProvider,
      projectOverride,
      driverOption,
      isUpdating: isInstanceUpdateRunning,
      managedUpdateProgress,
      managedUpdateProblem,
    },
    language,
  );
  const targetVersion = versionView.versionAdvisory?.targetVersion ?? null;
  const onRunVersionAction =
    readOnly || liveProvider === undefined || versionView.versionAdvisory === null
      ? undefined
      : targetVersion
        ? canInstallRecommended
          ? () => {
              void actions.runProviderUpdate(liveProvider, targetVersion);
            }
          : undefined
        : canUpdate && (hasManagedUpdate || updateCandidate)
          ? () => {
              if (!isInstanceUpdateRunning) {
                void actions.runProviderUpdate(liveProvider, undefined, hasManagedUpdate);
              }
            }
          : undefined;

  const setupNode = (
    <>
      {mode === "editor" && !retired ? (
        <ModelServiceBindingSection
          key={instanceId}
          environmentId={environmentId}
          instanceId={instanceId}
          instance={instance}
          omoModelRouting={liveProvider?.omoModelRouting}
          omoVersion={liveProvider?.version}
          readOnly={readOnly}
          onUpdate={(next) => {
            void updateInstanceQueued(next);
          }}
        />
      ) : null}
      {mode === "editor" && retired ? (
        <SettingsRow
          title={translateUi("Retired provider")}
          description={translateUi(
            "Configuration and history are kept. To continue in Cox, switch to Grok Build or another provider.",
          )}
        />
      ) : mode === "editor" && driver === "antigravity" ? (
        <ProviderSetupSection
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={instanceId}
          provider={liveProvider}
          displayName={driverOption?.label ?? liveProvider?.displayName ?? String(driver)}
          binaryPath={configuredString(instance.config, "binaryPath")}
          managedRuntime
          authMethod={readAntigravityAuthMethod(instance.config)}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
        />
      ) : mode === "editor" && driver === "cursorCli" ? (
        <CursorCliSetupSection
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={instanceId}
          provider={liveProvider}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
          onEnable={() => {
            void updateInstanceQueued(withProviderEnabled(instance, true));
          }}
        />
      ) : mode === "editor" && driver === "claudeAgent" ? (
        <ClaudeSetupSection
          environmentId={environmentId}
          instanceId={instanceId}
          provider={liveProvider}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
          onEnable={() => {
            void updateInstanceQueued(withProviderEnabled(instance, true));
          }}
        />
      ) : mode === "editor" && driver === "omo" ? (
        <OmoSetupSection
          environmentId={environmentId}
          instanceId={instanceId}
          provider={liveProvider}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
          onEnable={() => {
            void updateInstanceQueued(withProviderEnabled(instance, true));
          }}
        />
      ) : mode === "editor" && (driver === "pi" || driver === "omp" || driver === "dsh") ? (
        <PiSetupSection
          runtime={driver === "omp" ? "omp" : driver === "dsh" ? "dsh" : "pi"}
          environmentId={environmentId}
          instanceId={instanceId}
          provider={liveProvider}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
          onEnable={() => {
            void updateInstanceQueued(withProviderEnabled(instance, true));
          }}
        />
      ) : mode === "editor" && driver === "opencode" ? (
        <OpenCodeSetupSection
          environmentId={environmentId}
          instanceId={instanceId}
          provider={liveProvider}
          serverUrl={configuredString(instance.config, "serverUrl")}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
          onEnable={() => {
            void updateInstanceQueued(withProviderEnabled(instance, true));
          }}
        />
      ) : mode === "editor" && codexSetupMode !== null ? (
        <CodexSetupSection
          environmentId={environmentId}
          instanceId={instanceId}
          provider={liveProvider}
          mode={codexSetupMode}
          showReleaseStatus={codexSetupMode !== "managed"}
          enabled={resolveProviderInstanceEnabled(instance)}
          readOnly={readOnly}
          onModeChange={(setupMode) => {
            void updateInstanceQueued({
              ...instance,
              enabled: true,
              config: {
                ...(instance.config !== null && typeof instance.config === "object"
                  ? instance.config
                  : {}),
                enabled: true,
                setupMode,
              },
            });
          }}
        />
      ) : mode === "editor" &&
        !readOnly &&
        liveProvider &&
        (liveProvider.setup?.canAuthenticate ||
          (liveProvider.driver === "acpRegistry" && liveProvider.installed)) ? (
        <ProviderAuthenticationSection
          key={`${environmentId}:${instanceId}`}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={instanceId}
          provider={liveProvider}
          readOnly={readOnly}
        />
      ) : mode === "editor" &&
        !readOnly &&
        driver === "cursor" &&
        liveProvider?.setup?.canAuthenticate === false ? (
        <SettingsRow
          title={translateUi("Cursor account")}
          description={translateUi(
            "Using CURSOR_API_KEY. Remove it from this provider's environment to use browser sign-in.",
          )}
        />
      ) : null}
    </>
  );

  if (mode === "list") {
    return (
      <ProviderInstanceRow
        instanceId={instanceId}
        instance={instance}
        provider={liveProvider}
        driverOption={driverOption}
        projectOverride={projectOverride}
        isUpdateDispatching={isUpdateDispatching}
        isUpdating={isInstanceUpdateRunning}
        managedUpdateProgress={managedUpdateProgress}
        managedUpdateProblem={managedUpdateProblem}
        selected={selected}
        onSelect={() => onOpenInstance(instanceId)}
        onMove={onMove}
        canMoveUp={canMoveUp}
        canMoveDown={canMoveDown}
        onRunVersionAction={onRunVersionAction}
      />
    );
  }

  const headerActionNode =
    !retired && isDefault && isDirty ? (
      <SettingResetButton
        label={translateUi("{name} provider settings", { name: resetLabel })}
        onClick={() => actions.resetDefaultInstance(driver)}
      />
    ) : null;

  return (
    <ProviderInstanceDetail
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      instanceId={instanceId}
      instance={instance}
      driverOption={driverOption}
      liveProvider={liveProvider}
      readOnly={readOnly}
      canWriteSettings={canWriteSettings}
      projectOverride={projectOverride}
      secretSources={secretSources}
      acpProjects={acpProjects}
      setup={setupNode}
      runtime={
        codexSetupMode === "managed" ? (
          <CodexManagedRuntimeFields
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
          />
        ) : undefined
      }
      headerAction={headerActionNode}
      hiddenModels={hiddenModels}
      favoriteModels={favoriteModels}
      modelOrder={modelOrder}
      onUpdate={updateInstanceQueued}
      onDelete={
        !retired ? () => void actions.deleteInstance(instanceId, instance, isDefault) : undefined
      }
      onRunVersionAction={onRunVersionAction}
      isUpdating={isInstanceUpdateRunning}
      managedUpdateProgress={managedUpdateProgress}
      managedUpdateProblem={managedUpdateProblem}
      onAcceptUrlAuth={
        readOnly ? undefined : (action) => actions.acceptUrlAuthentication(instanceId, action)
      }
      onHiddenModelsChange={(next, affectedModels) => {
        const hidden = new Set(next);
        void actions.updateModelPreferences({
          setModelsHidden: affectedModels.map((model) => ({
            provider: instanceId,
            model,
            hidden: hidden.has(model),
          })),
        });
      }}
      onToggleFavorite={(model) => {
        void actions.updateModelPreferences({
          setModelFavorites: [
            { provider: instanceId, model, favorite: !favoriteModels.includes(model) },
          ],
        });
      }}
      onFavoriteModelsChange={(next) => {
        void actions.updateModelPreferences({
          setModelFavorites: modelListChanges(favoriteModels, next).map(({ model, selected }) => ({
            provider: instanceId,
            model,
            favorite: selected,
          })),
        });
      }}
      onModelOrderChange={(nextOrder) => {
        void actions.updateModelPreferences({
          setProviderModelOrder: { provider: instanceId, modelOrder: nextOrder },
        });
      }}
    />
  );
}
