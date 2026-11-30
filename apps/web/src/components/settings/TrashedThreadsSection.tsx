import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { useTranslation } from "../../i18n";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";

function EnvironmentTrash({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label?: string;
}) {
  const { t } = useTranslation();
  const { scope } = useSettingsScope();
  const { restoreThread, permanentlyDeleteThread } = useThreadActions();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const query = orchestrationEnvironment.deletedShellSnapshot({ environmentId, input: {} });
  const result = useAtomValue(query);
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const projects = new Map(snapshot?.projects.map((project) => [project.id, project.title]));
  const threads = (snapshot?.threads ?? [])
    .filter(
      (thread) =>
        projects.has(thread.projectId) &&
        ((scope.kind !== "project" && scope.kind !== "checkout") ||
          scope.members.some(
            (member) => member.environmentId === environmentId && member.id === thread.projectId,
          )),
    )
    .map((thread) => presentThreadShell(environmentId, thread))
    .toSorted((left, right) => (right.deletedAt ?? "").localeCompare(left.deletedAt ?? ""));

  const act = async (ref: ScopedThreadRef, title: string, permanent: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (permanent) {
        const api = readLocalApi();
        if (!api) return;
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              t('Permanently delete "{title}"?', { title }),
              t("This permanently clears conversation history for this thread."),
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure") {
          const error = squashAtomCommandFailure(confirmed);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Failed to delete thread"),
              description: error instanceof Error ? error.message : t("An error occurred."),
            }),
          );
          return;
        }
        if (!confirmed.value) return;
      }
      const outcome = await (permanent ? permanentlyDeleteThread(ref) : restoreThread(ref));
      appAtomRegistry.refresh(query);
      if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
        const error = squashAtomCommandFailure(outcome);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t(permanent ? "Failed to delete thread" : "Failed to restore thread"),
            description: error instanceof Error ? error.message : t("An error occurred."),
          }),
        );
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      title={label ? `${t("Trash")} · ${label}` : t("Trash")}
      icon={<Trash2Icon className="size-3.5" />}
    >
      {threads.length === 0 ? (
        <SettingsRow
          title={t(
            result._tag === "Failure"
              ? "Could not load deleted threads"
              : snapshot === null
                ? "Loading deleted threads"
                : "No deleted threads",
          )}
        />
      ) : (
        threads.map((thread) => {
          const ref = scopeThreadRef(environmentId, thread.id);
          return (
            <SettingsRow
              key={scopedThreadKey(ref)}
              title={<span>{thread.title}</span>}
              description={
                <>
                  {projects.get(thread.projectId)} ·{" "}
                  <RelativeTime timestamp={thread.deletedAt ?? thread.updatedAt} />
                </>
              }
              control={
                canOperate ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void act(ref, thread.title, false)}
                    >
                      <RotateCcwIcon className="size-3.5" />
                      {t("Restore thread")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="sm"
                      disabled={busy}
                      onClick={() => void act(ref, thread.title, true)}
                    >
                      <Trash2Icon className="size-3.5" />
                      {t("Delete permanently")}
                    </Button>
                  </div>
                ) : null
              }
            />
          );
        })
      )}
    </SettingsSection>
  );
}

export function TrashedThreadsSection() {
  const { scope, environments } = useSettingsScope();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const supportedEnvironments = environments.filter(
    (environment) =>
      scope.environmentIds.includes(environment.environmentId) &&
      configs.get(environment.environmentId)?.threadRestore === true,
  );
  return supportedEnvironments.map((environment) => (
    <EnvironmentTrash
      key={environment.environmentId}
      environmentId={environment.environmentId}
      {...(supportedEnvironments.length > 1
        ? { label: settingsScopeEnvironmentLabels(environment, environments).primary }
        : {})}
    />
  ));
}
