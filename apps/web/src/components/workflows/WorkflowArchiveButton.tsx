import { workflowRunOutcome } from "@t3tools/client-runtime/workflows";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type WorkflowRun,
} from "@t3tools/contracts";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useWorkflowStudio } from "./useWorkflowStudio";

export function canArchiveRun(run: WorkflowRun) {
  if (run.resumesAt || run.pauseKind) return false;
  if (run.status === "paused") return run.pauses > 0;
  if (!run.endedAt) return false;
  const kind = workflowRunOutcome(run)?.kind;
  return (
    run.status === "cancelled" ||
    kind === "failed" ||
    kind === "blocked" ||
    Boolean(run.recoverable)
  );
}

export function WorkflowArchiveButton({
  environmentId,
  run,
  undo = false,
}: {
  environmentId: EnvironmentId;
  run: WorkflowRun;
  undo?: boolean;
}) {
  const { t } = useTranslation();
  const { allowed, call } = useWorkflowStudio(environmentId);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!allowed || !operate || (!run.archived && !canArchiveRun(run))) return null;
  const change = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    const perform = async () => {
      await call({
        action: "archive",
        runId: run.runId,
        updatedAt: run.updatedAt,
        archived: !run.archived,
      });
    };
    await perform()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: t("Could not update the archive. Refresh the list."),
          description: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  };
  const Icon = run.archived ? ArchiveRestoreIcon : ArchiveIcon;
  return (
    <Button
      size="sm-touch"
      variant="ghost-muted"
      disabled={busy}
      onClick={() => void change()}
      title={
        run.archived
          ? t("Restore to the list without running again.")
          : t("Remove from pending and keep the run history.")
      }
    >
      <Icon aria-hidden />
      {run.archived ? (undo ? t("Undo") : t("Restore to list")) : t("Archive")}
    </Button>
  );
}
