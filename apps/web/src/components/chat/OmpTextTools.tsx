import type {
  EnvironmentId,
  OmpControlAction,
  OrchestrationV2OmpControlResult,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";

import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { useThreadActionTurn } from "./useThreadActionTurn";

type TextToolsAction = Extract<OmpControlAction, { type: "textTools" }>;
type TextToolsOp = TextToolsAction["op"];

export function OmpTextTools(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly snapshot: OrchestrationV2OmpControlResult;
  readonly busy: boolean;
  readonly mutate: (key: string, action: OmpControlAction, onSuccess?: () => void) => Promise<void>;
}) {
  const model = props.snapshot.textToolsModel;
  if (model === undefined || model.trim().length === 0) return null;
  return (
    <OmpTextToolsSession
      key={`${props.environmentId}:${props.threadId}:${model}`}
      environmentId={props.environmentId}
      threadId={props.threadId}
      snapshot={props.snapshot}
      busy={props.busy}
      mutate={props.mutate}
      model={model}
    />
  );
}

function OmpTextToolsSession({
  environmentId,
  threadId,
  snapshot,
  busy,
  mutate,
  model,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly snapshot: OrchestrationV2OmpControlResult;
  readonly busy: boolean;
  readonly mutate: (key: string, action: OmpControlAction, onSuccess?: () => void) => Promise<void>;
  readonly model: string;
}) {
  const { t } = useTranslation();
  const turn = useThreadActionTurn(environmentId, threadId);
  const [pending, setPending] = useState<string | null>(null);
  const controlsBusy = busy || pending !== null;
  const capabilityAllowed = turn.fullAccess && turn.canStart && !turn.busy && !busy;
  const mutationAllowed = capabilityAllowed && pending === null;
  const mutationBlockedReason = !turn.fullAccess
    ? t("Changing text tools requires full access in Default mode.")
    : turn.busy
      ? t("Wait for the current turn to finish before changing text tools.")
      : !turn.canStart
        ? (turn.error ?? t("A new turn cannot start in this thread right now."))
        : null;
  const status = snapshot.textToolsStatus;
  const hasStatus = status !== undefined && status.length > 0;

  const run = async (key: string, op: TextToolsOp, onSuccess?: () => void) => {
    if (pending !== null) return;
    setPending(key);
    try {
      const action: TextToolsAction = { type: "textTools", op, expectedModel: model };
      if (onSuccess === undefined) {
        await mutate(key, action);
      } else {
        await mutate(key, action, onSuccess);
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <section
      aria-label={t("Text tools")}
      className="min-w-0 space-y-1.5 rounded-md border border-border/60 p-2"
      data-omp-text-tools
    >
      <h4 className="text-2xs font-medium text-muted-foreground">{t("Text tools")}</h4>
      <p className="min-w-0 truncate text-2xs text-muted-foreground">
        {t("Model: {model}", { model })}
      </p>
      <p className="text-2xs text-muted-foreground">
        {t(
          "Tool calls a model writes as text can run tools. They stay off unless you explicitly allow them for this model.",
        )}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={controlsBusy}
          onClick={() => void run("textTools:status", "status")}
        >
          {pending === "textTools:status"
            ? t("Checking text tools status…")
            : hasStatus
              ? t("Refresh text tools status")
              : t("Check text tools status")}
        </Button>
      </div>
      {hasStatus ? (
        <p
          data-omp-text-tools-status
          className="min-w-0 whitespace-pre-wrap break-words text-2xs text-muted-foreground"
        >
          {status}
        </p>
      ) : (
        <p className="text-2xs text-muted-foreground">
          {t("Text tools status has not been read yet.")}
        </p>
      )}
      {mutationBlockedReason !== null ? (
        <p role="alert" className="min-w-0 text-xs text-destructive break-words">
          {mutationBlockedReason}
        </p>
      ) : null}
      <OmpTextToolsConsent
        key={`${model}:${capabilityAllowed}`}
        model={model}
        mutationAllowed={mutationAllowed}
        pending={pending}
        run={run}
      />
    </section>
  );
}

function OmpTextToolsConsent({
  model,
  mutationAllowed,
  pending,
  run,
}: {
  readonly model: string;
  readonly mutationAllowed: boolean;
  readonly pending: string | null;
  readonly run: (key: string, op: TextToolsOp, onSuccess?: () => void) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState<"enable" | "reset" | null>(null);

  const confirmEnable = () => {
    if (!mutationAllowed) return;
    void run("textTools:on", "on", () => setConfirming(null));
  };

  const turnOff = () => {
    if (!mutationAllowed) return;
    setConfirming(null);
    void run("textTools:off", "off");
  };

  const confirmReset = () => {
    if (!mutationAllowed) return;
    void run("textTools:reset", "reset", () => setConfirming(null));
  };

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="destructive-outline"
          disabled={!mutationAllowed || confirming !== null}
          onClick={() => setConfirming("enable")}
        >
          {t("Turn on text tools…")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!mutationAllowed}
          onClick={turnOff}
        >
          {pending === "textTools:off" ? t("Turning off text tools…") : t("Turn off text tools")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!mutationAllowed || confirming !== null}
          onClick={() => setConfirming("reset")}
        >
          {pending === "textTools:reset" ? t("Resetting saved choice…") : t("Reset saved choice")}
        </Button>
      </div>
      {confirming === "enable" ? (
        <div
          role="alertdialog"
          aria-label={t("Confirm enabling text tools")}
          className="min-w-0 space-y-1.5 rounded border border-destructive/50 bg-destructive/5 p-2"
          data-omp-text-tools-confirm={model}
        >
          <p className="min-w-0 text-xs font-medium text-destructive break-words">
            {t("Enable text tool calls for {model}?", { model })}
          </p>
          <p className="min-w-0 text-2xs text-foreground break-words">
            {t(
              "Danger: content in a file, web page, or image can get the model to write a tool call, and Oh My Pi cannot tell it from one the model meant. Enabling is saved for {model} across sessions until you turn it off or reset it.",
              { model },
            )}
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="destructive"
              disabled={!mutationAllowed}
              onClick={confirmEnable}
            >
              {pending === "textTools:on"
                ? t("Enabling text tools…")
                : t("Confirm enabling for {model}", { model })}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={pending === "textTools:on"}
              onClick={() => setConfirming(null)}
            >
              {t("Cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      {confirming === "reset" ? (
        <div
          role="alertdialog"
          aria-label={t("Confirm resetting text tools")}
          className="min-w-0 space-y-1.5 rounded border border-destructive/50 bg-destructive/5 p-2"
          data-omp-text-tools-reset-confirm={model}
        >
          <p className="min-w-0 text-xs font-medium text-destructive break-words">
            {t("Reset the saved text tool choice for {model}?", { model })}
          </p>
          <p className="min-w-0 text-2xs text-foreground break-words">
            {t(
              "Reset forgets the saved choice for {model}; if the global text tool setting is on, text tool calls can stay on from it.",
              { model },
            )}
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="destructive"
              disabled={!mutationAllowed}
              onClick={confirmReset}
            >
              {pending === "textTools:reset"
                ? t("Resetting saved choice…")
                : t("Confirm resetting for {model}", { model })}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={pending === "textTools:reset"}
              onClick={() => setConfirming(null)}
            >
              {t("Cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      {confirming !== "reset" ? (
        <p className="text-2xs text-muted-foreground">
          {t(
            "Reset forgets the saved choice for {model}; if the global text tool setting is on, text tool calls can stay on from it.",
            { model },
          )}
        </p>
      ) : null}
    </>
  );
}
