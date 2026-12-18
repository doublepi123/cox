import { useAtomValue } from "@effect/atom-react";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import {
  AuthProvidersManageScope,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type ProviderInstallState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Equal from "effect/Equal";
import { Atom } from "effect/reactivity";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n";

import { useEnvironmentProvidersIgnoringCheckedAt, useEnvironments } from "~/state/environments";
import { environmentQueryDataAtom } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  canOneClickManagedUpdateProviderCandidate,
  canOneClickUpdateProviderCandidate,
  collectProviderUpdateCandidates,
  getProviderUpdateRunToastView,
  isProviderUpdateCandidate,
  type ProviderUpdateRun,
} from "./ProviderUpdateLaunchNotification.logic";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";

export function useProviderUpdates() {
  const { environments } = useEnvironments();
  const manageableIds = useEnvironmentsWithScope(environments, AuthProvidersManageScope);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const startProviderInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
  });
  const installQueries = useMemo(
    () =>
      environments.flatMap((environment) => {
        const providers = providersByEnvironment.get(environment.environmentId) ?? [];
        if (
          environment.connection.phase !== "connected" ||
          !manageableIds.has(environment.environmentId)
        ) {
          return [];
        }
        return providers.flatMap((provider) =>
          isProviderUpdateCandidate(provider) &&
          provider.installed &&
          provider.setup?.canInstall === true
            ? [{ environmentId: environment.environmentId, instanceId: provider.instanceId }]
            : [],
        );
      }),
    [environments, manageableIds, providersByEnvironment],
  );
  const installationsAtom = useMemo(
    () =>
      Atom.make((get) =>
        installQueries.map(({ environmentId, instanceId }) => ({
          environmentId,
          instanceId,
          installation: serverEnvironment.providerInstallState
            ? get(
                environmentQueryDataAtom(
                  serverEnvironment.providerInstallState({
                    environmentId,
                    input: { instanceId },
                  }),
                ),
              )
            : null,
        })),
      ).pipe(Atom.withEquality(Equal.equals)),
    [installQueries],
  );
  const installationEntries = useAtomValue(installationsAtom);
  const installationsByEnvironment = new Map<
    EnvironmentId,
    Map<ProviderInstanceId, ProviderInstallState | null>
  >();
  for (const entry of installationEntries) {
    let byInstance = installationsByEnvironment.get(entry.environmentId);
    if (!byInstance) {
      byInstance = new Map();
      installationsByEnvironment.set(entry.environmentId, byInstance);
    }
    byInstance.set(entry.instanceId, entry.installation);
  }
  const machines = environments.flatMap((environment) => {
    const providers = providersByEnvironment.get(environment.environmentId) ?? [];
    if (
      environment.connection.phase !== "connected" ||
      !manageableIds.has(environment.environmentId)
    ) {
      return [];
    }
    const installations =
      installationsByEnvironment.get(environment.environmentId) ??
      new Map<ProviderInstanceId, ProviderInstallState | null>();
    const candidates = collectProviderUpdateCandidates(providers).flatMap((candidate) =>
      canOneClickManagedUpdateProviderCandidate(candidate, providers, installations)
        ? [{ ...candidate, managed: true }]
        : canOneClickUpdateProviderCandidate(candidate, providers)
          ? [{ ...candidate, managed: false }]
          : [],
    );
    return candidates.length > 0
      ? [{ environmentId: environment.environmentId, label: environment.label, candidates }]
      : [];
  });

  const updateAll = async ({ quiet = false }: { readonly quiet?: boolean } = {}) => {
    const runs = await Promise.all(
      machines.flatMap(({ environmentId, label, candidates }) =>
        candidates.map(async (candidate): Promise<ProviderUpdateRun> => {
          if (candidate.managed) {
            const started = await startProviderInstall({
              environmentId,
              input: { instanceId: candidate.instanceId, updateManagedOnly: true },
            });
            return {
              environmentId,
              machineLabel: label,
              driver: candidate.driver,
              instanceId: candidate.instanceId,
              result: started._tag === "Success" ? { _tag: "ManagedStarted" } : started,
            };
          }
          return {
            environmentId,
            machineLabel: label,
            driver: candidate.driver,
            instanceId: candidate.instanceId,
            result: await updateProvider({
              environmentId,
              input: { provider: candidate.driver, instanceId: candidate.instanceId },
            }),
          };
        }),
      ),
    );
    const view = quiet ? null : getProviderUpdateRunToastView(runs);
    if (view) {
      toastManager.add(
        stackedThreadToast({
          ...view,
          description: <span className="whitespace-pre-line">{view.description}</span>,
        }),
      );
    }
    return runs;
  };

  return { machines, updateAll };
}

export function ProviderUpdatesAction() {
  const { t } = useTranslation();
  const { machines, updateAll } = useProviderUpdates();
  const pending = useRef(false);
  const [isPending, setIsPending] = useState(false);
  if (machines.length === 0 && !isPending) {
    return null;
  }

  const handleUpdate = async () => {
    if (pending.current) return;
    pending.current = true;
    setIsPending(true);
    await settlePromise(() => updateAll());
    pending.current = false;
    setIsPending(false);
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={isPending}
          onClick={() => void handleUpdate()}
        >
          {t(isPending ? "Updating…" : "Update all")}
        </Button>
      }
      side="top"
      label={
        <>
          {machines.map((machine) => (
            <div key={machine.environmentId}>
              {machine.label}:{" "}
              {machine.candidates
                .map((candidate) => PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver)
                .join(", ")}
            </div>
          ))}
        </>
      }
    />
  );
}
