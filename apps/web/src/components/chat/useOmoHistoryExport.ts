import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { translateCurrent } from "../../i18n";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false };

function saveHtml(html: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export function useOmoHistoryExport(): (threadRef: ScopedThreadRef) => Promise<void> {
  const runHistory = useOrchestrationCommand(threadEnvironment.omoHistory, COMMAND_OPTIONS);
  return async (threadRef) => {
    const result = await runHistory({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, action: { type: "export" } },
    });
    if (result._tag === "Success" && result.value.type === "export") {
      saveHtml(result.value.html, `omo-session-${threadRef.threadId}.html`);
      toastManager.add({ type: "success", title: translateCurrent("HTML export downloaded") });
      return;
    }
    if (result._tag === "Failure" && isAtomCommandInterrupted(result)) return;
    const failure = result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: translateCurrent("Could not export HTML"),
        ...(failure instanceof Error ? { description: failure.message } : {}),
      }),
    );
  };
}
