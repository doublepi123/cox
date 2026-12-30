import { useAtomValue } from "@effect/atom-react";
import {
  buildPendingUserInputAnswers,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  derivePendingThreadRequests,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useTranslation } from "~/i18n";
import { readThreadStructure } from "~/state/entities";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSummaries } from "~/state/presentation";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ApprovalText } from "../chat/ApprovalText";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { Button } from "../ui/button";

type Props = { threadRef: ScopedThreadRef; onResolved: () => void };

export function ThreadAttentionActions({ threadRef, onResolved }: Props) {
  const { t } = useTranslation();
  const { environmentId, threadId } = threadRef;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef)) ?? {
    approvals: [],
    userInputs: [],
  };
  const approve = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = pending.approvals.length + pending.userInputs.length;
  const submit = async (
    valid: (state: typeof pending) => boolean,
    send: () => Promise<{ _tag: string }>,
    confirm?: string,
  ) => {
    if (locked.current || !canOperate) return;
    locked.current = true;
    setBusy(true);
    setError("");
    const perform = async () => {
      if (confirm && !(await requestConfirmDialog(confirm))) return;
      const current = readThreadStructure(threadRef);
      if (
        !current ||
        !appAtomRegistry
          .get(environmentSummaries.connectedEnvironmentIdsAtom)
          .includes(environmentId) ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
        !valid(derivePendingThreadRequests(current))
      ) {
        setError(t("Request closed or already handled."));
        return;
      }
      const result = await send();
      if (result._tag !== "Success") {
        setError(t("Could not submit. Check the original conversation."));
        return;
      }
      if (count === 1) onResolved();
    };
    await perform().finally(() => {
      locked.current = false;
      setBusy(false);
    });
  };
  return (
    <div className="grid gap-3">
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {pending.approvals.map((item) => {
        const options = item.options?.filter(
          (o) => o.decision === "accept" || o.decision === "decline",
        ) ?? [
          { decision: "decline" as const, label: "Decline" },
          { decision: "accept" as const, label: "Allow once" },
        ];
        return (
          <section className="grid min-w-0 gap-2 border-t pt-3" key={item.requestId}>
            <ApprovalText text={item.detail || item.requestKind} />
            {item.reason && <ApprovalText text={item.reason} />}
            {item.appName && <p>{item.appName}</p>}
            {item.detail &&
            item.responseCapability === "live" &&
            !item.fullAccessOverride &&
            options.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                <ComposerPendingApprovalActions
                  environmentId={environmentId}
                  requestId={item.requestId}
                  presentation="touch"
                  canRespond={canOperate}
                  disabled={!canOperate || busy}
                  isResponding={busy}
                  options={options}
                  onRespondToApproval={(requestId, decision) =>
                    submit(
                      (live) =>
                        live.approvals.some(
                          (a) =>
                            a.requestId === requestId && JSON.stringify(a) === JSON.stringify(item),
                        ),
                      () => approve({ environmentId, input: { threadId, requestId, decision } }),
                      decision === "accept"
                        ? t("Approve this action once?")
                        : t("Decline this action?"),
                    )
                  }
                />
              </div>
            ) : (
              <p>{t("Continue in the original conversation.")}</p>
            )}
          </section>
        );
      })}
      {pending.userInputs.map((item) => (
        <InlineChoices
          key={JSON.stringify(item)}
          item={item}
          disabled={!canOperate || busy}
          onSubmit={(answers) =>
            void submit(
              (live) =>
                live.userInputs.some(
                  (input) =>
                    input.requestId === item.requestId &&
                    JSON.stringify(input) === JSON.stringify(item),
                ),
              () =>
                respond({ environmentId, input: { threadId, requestId: item.requestId, answers } }),
            )
          }
        />
      ))}
      {count === 0 && (
        <p className="text-muted-foreground">{t("Continue in the original conversation.")}</p>
      )}
    </div>
  );
}

function InlineChoices({
  item,
  disabled,
  onSubmit,
}: {
  item: ThreadPendingUserInput;
  disabled: boolean;
  onSubmit: (answers: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  if (
    item.responseCapability !== "live" ||
    item.responseMode === "message" ||
    !item.questions.length ||
    item.questions.some(
      (q) =>
        q.kind ||
        !q.options.length ||
        q.initialAnswer !== undefined ||
        q.initialSelections !== undefined ||
        q.options.some((o) => o.preview),
    )
  ) {
    return <p>{t("Continue in the original conversation.")}</p>;
  }
  const answers = buildPendingUserInputAnswers(item.questions, draft);
  return (
    <div className="grid gap-3">
      {item.questions.map((q) => (
        <fieldset className="min-w-0 border-t pt-2" key={q.id} disabled={disabled}>
          <legend className="wrap-anywhere font-medium">{q.question}</legend>
          {q.options.map((option) => {
            const value = option.value ?? option.label;
            return (
              <label key={value} className="flex min-h-11 items-center gap-2">
                <input
                  type={q.multiSelect ? "checkbox" : "radio"}
                  name={`${item.requestId}:${q.id}`}
                  checked={draft[q.id]?.selectedOptionValues?.includes(value) ?? false}
                  onChange={() =>
                    setDraft((prev) => ({
                      ...prev,
                      [q.id]: togglePendingUserInputOptionSelection(q, prev[q.id], value),
                    }))
                  }
                />
                <span className="wrap-anywhere">
                  {option.label}
                  <span className="block text-xs text-muted-foreground">{option.description}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
      <Button
        size="sm-touch"
        disabled={disabled || !answers}
        onClick={() => answers && onSubmit(answers)}
      >
        {t("Submit answers")}
      </Button>
    </div>
  );
}
