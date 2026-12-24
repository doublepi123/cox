import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  requiredScopesForServerSettingsPatch,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  sessionGrantsScope,
  type ServerSettings,
  type SessionGrantInput,
} from "@t3tools/contracts";

export interface ProviderEnvironmentOptionLike {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function isProviderSettingsEnvironmentAvailable(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
}): boolean {
  return input.connectionPhase === "connected" && input.hasServerConfig;
}

export function buildProviderEnvironmentOptions<T extends ProviderEnvironmentOptionLike>(
  environments: ReadonlyArray<T>,
  primaryEnvironmentId: EnvironmentId | null,
  environmentIds?: readonly EnvironmentId[],
): ReadonlyArray<T> {
  const allowed = environmentIds ? new Set(environmentIds) : null;
  return environments
    .filter((environment) => !allowed || allowed.has(environment.environmentId))
    .toSorted((left, right) => {
      const leftIsPrimary = left.environmentId === primaryEnvironmentId;
      const rightIsPrimary = right.environmentId === primaryEnvironmentId;
      if (leftIsPrimary !== rightIsPrimary) {
        return leftIsPrimary ? -1 : 1;
      }
      return (
        left.label.localeCompare(right.label) ||
        String(left.environmentId).localeCompare(String(right.environmentId))
      );
    });
}

export function resolveSelectedProviderEnvironmentId(
  environments: ReadonlyArray<ProviderEnvironmentOptionLike>,
  selectedEnvironmentId: EnvironmentId | null,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  if (
    selectedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === selectedEnvironmentId)
  ) {
    return selectedEnvironmentId;
  }
  if (
    primaryEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === primaryEnvironmentId)
  ) {
    return primaryEnvironmentId;
  }
  return environments[0]?.environmentId ?? null;
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

export function resolveRemoteOperateAccess(input: {
  readonly session: SessionGrantInput | null;
  readonly isPending: boolean;
  readonly hasError: boolean;
}): ProviderOperateAccess {
  if (input.hasError) return "denied";
  if (input.session === null) return input.isPending ? "pending" : "denied";
  return sessionGrantsScope(input.session, AuthProvidersManageScope) ? "granted" : "denied";
}

/** Send providerInstances even when empty; omission preserves the stored map for older clients. */

/** Older servers save an instance without the fields their schema lacks (e.g. `usageAccess`). */
export function providerInstanceFieldsDropped(
  sent: ProviderInstanceConfig,
  saved: ProviderInstanceConfig | undefined,
): boolean {
  if (saved === undefined) return false;
  return Object.entries(sent).some(
    ([key, value]) =>
      key !== "config" &&
      value !== undefined &&
      saved[key as keyof ProviderInstanceConfig] === undefined,
  );
}

export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}

export interface ProviderInstanceEnablement {
  /** What the switch shows: whether every checkout has it on, or the device's value. */
  readonly enabled: boolean;
  /** The project's checkouts disagree. */
  readonly mixed: boolean;
  readonly deviceEnabled: boolean;
  readonly projectScoped: boolean;
  /** At least one checkout has its own choice, so there is one to reset. */
  readonly overridden: boolean;
  /** Why the selected project cannot have its own choice here. Never fall back to the device's. */
  readonly projectDenial: "no-checkout" | "unsupported" | undefined;
}

/** Null `projectIds` is the device scope. */
export function resolveProviderInstanceEnablement(
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  row: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly explicitInstance: ProviderInstanceConfig | undefined;
  },
  projectIds: ReadonlyArray<ProjectId> | null,
  supportsProjectOverrides: boolean,
): ProviderInstanceEnablement {
  const deviceEnabled = resolveProviderInstanceEnabled(
    row.explicitInstance ?? { driver: row.driver },
  );
  const device = { enabled: deviceEnabled, mixed: false, deviceEnabled, overridden: false };
  if (projectIds === null) return { ...device, projectScoped: false, projectDenial: undefined };
  if (projectIds.length === 0 || !supportsProjectOverrides) {
    return {
      ...device,
      projectScoped: true,
      projectDenial: projectIds.length === 0 ? "no-checkout" : "unsupported",
    };
  }
  const values = projectIds.map((id) =>
    resolveProjectProviderInstanceEnabled(settings, id, row.instanceId),
  );
  const enabled = values.every(Boolean);
  return {
    enabled,
    mixed: !enabled && values.some(Boolean),
    deviceEnabled,
    projectScoped: true,
    overridden: projectIds.some(
      (id) =>
        settings.projectSettingsOverrides[id]?.providerInstances?.[row.instanceId]?.enabled !==
        undefined,
    ),
    projectDenial: undefined,
  };
}

/**
 * Whether the session may write this override. It is a plain setting, but the write resends each
 * project's whole entry, which takes more when that holds scripts or the project's own MCP servers.
 */
export function canWriteProviderOverride(
  session: SessionGrantInput | null,
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: ReadonlyArray<ProjectId>,
  instanceId: ProviderInstanceId,
): boolean {
  return (
    session !== null &&
    requiredScopesForServerSettingsPatch({
      projectSettingsOverrides: buildProviderInstanceOverridePatch(
        settings,
        projectIds,
        instanceId,
        undefined,
      ),
    }).every((scope) => sessionGrantsScope(session, scope))
  );
}

/** Older settings can also keep `enabled: false` inside `config`, which would still turn it off. */
export function withProviderEnabled(
  instance: ProviderInstanceConfig,
  enabled: boolean,
): ProviderInstanceConfig {
  const { config } = instance;
  const configOff =
    typeof config === "object" &&
    config !== null &&
    "enabled" in config &&
    config.enabled === false;
  return {
    ...instance,
    enabled,
    ...(enabled && configOff ? { config: { ...config, enabled: true } } : {}),
  };
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}
