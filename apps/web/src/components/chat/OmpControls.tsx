import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OmpControlAction,
  OrchestrationV2OmpControlResult,
  ThreadId,
} from "@t3tools/contracts";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { OmpGoalActions } from "./OmpGoalActions";
import { OmpLoopControls } from "./OmpLoopControls";
import { OmpMemoryInspector } from "./OmpMemoryInspector";
import { OmpTextTools } from "./OmpTextTools";
import { useOmpControl } from "./useOmpControl";

type ControlResult = OrchestrationV2OmpControlResult;
type ControlGoal = NonNullable<ControlResult["goal"]>;
type GoalStatus = ControlGoal["status"];
type CacheMode = NonNullable<ControlResult["cacheWarming"]>;
type QueueDeliveryMode = NonNullable<ControlResult["steeringMode"]>;
type InterruptMode = NonNullable<ControlResult["interruptMode"]>;
type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

const SELECT_CLASS =
  "h-7 min-w-0 max-w-full rounded-md border border-border/70 bg-card px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

const LOOP_REFRESH_INTERVAL_MS = 500;
const LOOP_REFRESH_MIN_INTERVAL_MS = 400;

const GOAL_STATUS_LABELS = {
  active: "Active",
  paused: "Paused",
  "budget-limited": "Budget limited",
  complete: "Complete",
  dropped: "Dropped",
} as const satisfies Record<GoalStatus, string>;

function formatCompactTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  const thousands = Math.round(tokens / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

function formatGoalDuration(totalSeconds: number, t: Translate): string {
  if (totalSeconds < 60) return t("{count}s", { count: totalSeconds });
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds === 0
      ? t("{count}m", { count: minutes })
      : `${t("{count}m", { count: minutes })} ${t("{count}s", { count: seconds })}`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0
    ? t("{count}h", { count: hours })
    : `${t("{count}h", { count: hours })} ${t("{count}m", { count: remainingMinutes })}`;
}

function occurrenceCounts(messages: ReadonlyArray<string>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const message of messages) {
    counts.set(message, (counts.get(message) ?? 0) + 1);
  }
  return counts;
}

type QueueEntry = {
  readonly message: string;
  readonly index: number;
  readonly key: string;
  readonly duplicate: boolean;
};

function queueEntries(messages: ReadonlyArray<string>): ReadonlyArray<QueueEntry> {
  const counts = occurrenceCounts(messages);
  return messages.map((message, index) => ({
    message,
    index,
    key: `${index}:${message}`,
    duplicate: (counts.get(message) ?? 0) > 1,
  }));
}

export function OmpControls(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  return (
    <OmpControlsSession
      key={`${props.environmentId}:${props.threadId}`}
      environmentId={props.environmentId}
      threadId={props.threadId}
    />
  );
}

function OmpControlsSession({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { t } = useTranslation();
  const runOmpControl = useOmpControl();
  const [snapshot, setSnapshot] = useState<ControlResult | null>(null);
  const [inspectPending, setInspectPending] = useState(true);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pendingActionRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [goalObjective, setGoalObjective] = useState("");
  const [goalBudget, setGoalBudget] = useState("");
  const [goalInputError, setGoalInputError] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const inspectTokenRef = useRef(0);
  const inspectRequestRef = useRef(0);
  const activeInspectRequestRef = useRef(0);
  const inspectInFlightRef = useRef(false);
  const lastInspectAtRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inspectTokenRef.current++;
    };
  }, []);

  const inspect = useStableCallback(async (silent: boolean) => {
    const token = ++inspectTokenRef.current;
    const requestId = ++inspectRequestRef.current;
    activeInspectRequestRef.current = requestId;
    inspectInFlightRef.current = true;
    lastInspectAtRef.current = Date.now();
    if (!silent) {
      setInspectPending(true);
      setError(null);
    }
    const result = await runOmpControl({
      environmentId,
      input: { threadId, action: { type: "inspect" } },
    }).finally(() => {
      if (activeInspectRequestRef.current === requestId) inspectInFlightRef.current = false;
    });
    if (!mountedRef.current || token !== inspectTokenRef.current) return;
    if (!silent) setInspectPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result) || silent) return;
      setError(atomCommandFailureMessage(result) || t("Could not load Oh My Pi session controls."));
      return;
    }
    setSnapshot(result.value);
  });

  const runInspect = useStableCallback(() => inspect(false));

  const pollInspect = useStableCallback(() => {
    if (!mountedRef.current) return Promise.resolve();
    if (pendingActionRef.current !== null) return Promise.resolve();
    if (inspectInFlightRef.current) return Promise.resolve();
    if (Date.now() - lastInspectAtRef.current < LOOP_REFRESH_MIN_INTERVAL_MS) {
      return Promise.resolve();
    }
    return inspect(true);
  });

  useEffect(() => {
    void runInspect();
  }, [runInspect]);

  const runMutation = useStableCallback(
    async (key: string, action: OmpControlAction, onSuccess?: () => void): Promise<void> => {
      if (pendingActionRef.current !== null) return;
      pendingActionRef.current = key;
      setPendingAction(key);
      setError(null);
      inspectTokenRef.current++;
      setInspectPending(false);
      const result = await runOmpControl({
        environmentId,
        input: { threadId, action },
      });
      if (!mountedRef.current) return;
      pendingActionRef.current = null;
      setPendingAction(null);
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        setError(
          atomCommandFailureMessage(result) || t("Could not update Oh My Pi session controls."),
        );
        return;
      }
      setSnapshot(result.value);
      onSuccess?.();
    },
  );

  const loopActive = snapshot !== null && snapshot.loop !== undefined && snapshot.loop !== null;

  useEffect(() => {
    if (!loopActive) return;
    const timer = window.setInterval(() => {
      void pollInspect();
    }, LOOP_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [loopActive, pollInspect]);

  const submitGoal = (event: FormEvent) => {
    event.preventDefault();
    const existingGoal = snapshot?.goal;
    if (
      existingGoal != null &&
      (existingGoal.status === "active" ||
        existingGoal.status === "paused" ||
        existingGoal.status === "budget-limited")
    ) {
      return;
    }
    const objective = goalObjective.trim();
    if (objective.length === 0) {
      setGoalInputError(t("Enter a goal objective."));
      return;
    }
    const budgetText = goalBudget.trim();
    let tokenBudget: number | undefined;
    if (budgetText.length > 0) {
      const parsed = Number(budgetText);
      if (!/^\d+$/.test(budgetText) || !Number.isSafeInteger(parsed) || parsed <= 0) {
        setGoalInputError(t("Token budget must be a positive whole number."));
        return;
      }
      tokenBudget = parsed;
    }
    setGoalInputError(null);
    void runMutation(
      "goal:create",
      {
        type: "goal",
        op: "create",
        objective,
        ...(tokenBudget === undefined ? {} : { tokenBudget }),
      },
      () => {
        setGoalObjective("");
        setGoalBudget("");
      },
    );
  };

  const goal = snapshot?.goal ?? null;
  const queue = snapshot?.queue ?? null;
  const goalBlocksCreate =
    goal !== null &&
    (goal.status === "active" || goal.status === "paused" || goal.status === "budget-limited");
  const goalUsage =
    goal === null
      ? null
      : [
          goal.tokenBudget === undefined
            ? t("{used} tokens", { used: formatCompactTokens(goal.tokensUsed) })
            : t("{used} / {budget} tokens", {
                used: formatCompactTokens(goal.tokensUsed),
                budget: formatCompactTokens(goal.tokenBudget),
              }),
          t("{duration} elapsed", { duration: formatGoalDuration(goal.timeUsedSeconds, t) }),
        ].join(" · ");
  const liveSteered =
    queue === null ? 0 : Math.min(Math.max(queue.liveSteered, 0), queue.steering.length);
  const steeringEntries = queue === null ? [] : queueEntries(queue.steering);
  const followUpEntries = queue === null ? [] : queueEntries(queue.followUp);

  return (
    <div
      data-omp-controls
      aria-busy={inspectPending || pendingAction !== null}
      className="flex min-w-0 flex-col gap-2.5 px-0.5 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={inspectPending || pendingAction !== null}
          onClick={() => void runInspect()}
        >
          <RefreshCwIcon aria-hidden className="size-3.5" />
          {inspectPending ? t("Refreshing…") : t("Refresh")}
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="min-w-0 text-xs text-destructive break-words">
          {error}
        </p>
      ) : null}
      {snapshot === null ? (
        inspectPending ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("Loading Oh My Pi controls…")}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{t("Oh My Pi controls are unavailable.")}</p>
        )
      ) : (
        <>
          <section
            aria-label={t("Goal")}
            className="min-w-0 space-y-1.5 rounded-md border border-border/60 p-2"
            data-omp-goal
          >
            <h4 className="text-2xs font-medium text-muted-foreground">{t("Goal")}</h4>
            {!snapshot.goalSupported ? (
              <p className="text-xs text-muted-foreground">
                {t("Goals are not available for this Oh My Pi session.")}
              </p>
            ) : (
              <>
                {goal !== null ? (
                  <div className="min-w-0 space-y-1" data-omp-goal-status={goal.status}>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-foreground">
                        {t(GOAL_STATUS_LABELS[goal.status])}
                      </span>
                      <span className="min-w-0 text-2xs text-muted-foreground">{goalUsage}</span>
                    </div>
                    <p className="min-w-0 whitespace-pre-wrap break-words text-xs text-foreground">
                      {goal.objective}
                    </p>
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {goal.status === "active" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={pendingAction !== null}
                          onClick={() =>
                            void runMutation("goal:pause", {
                              type: "goal",
                              op: "pause",
                              expectedId: goal.id,
                            })
                          }
                        >
                          {pendingAction === "goal:pause" ? t("Pausing goal…") : t("Pause goal")}
                        </Button>
                      ) : null}
                      {goal.status === "paused" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={pendingAction !== null}
                          onClick={() =>
                            void runMutation("goal:resume", {
                              type: "goal",
                              op: "resume",
                              expectedId: goal.id,
                            })
                          }
                        >
                          {pendingAction === "goal:resume" ? t("Resuming goal…") : t("Resume goal")}
                        </Button>
                      ) : null}
                      {goal.status !== "dropped" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive-outline"
                          disabled={pendingAction !== null}
                          onClick={() =>
                            void runMutation("goal:drop", {
                              type: "goal",
                              op: "drop",
                              expectedId: goal.id,
                            })
                          }
                        >
                          {pendingAction === "goal:drop" ? t("Dropping goal…") : t("Drop goal")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("No goal is set.")}</p>
                )}
                <p className="text-2xs text-muted-foreground">
                  {t(
                    "Creating or resuming a goal may continue automatically when RPC goal continuation is enabled; otherwise it takes effect on the next prompt.",
                  )}
                </p>
                <form className="flex min-w-0 flex-col gap-1.5" noValidate onSubmit={submitGoal}>
                  <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                    <span>{t("Goal objective")}</span>
                    <Input
                      size="compact"
                      aria-label={t("Goal objective")}
                      value={goalObjective}
                      disabled={pendingAction !== null}
                      onChange={(event) => setGoalObjective(event.target.value)}
                    />
                  </label>
                  <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                    <span>{t("Token budget")}</span>
                    <Input
                      size="compact"
                      type="number"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      aria-label={t("Token budget")}
                      placeholder={t("Optional")}
                      value={goalBudget}
                      disabled={pendingAction !== null}
                      onChange={(event) => setGoalBudget(event.target.value)}
                    />
                  </label>
                  {goalInputError !== null ? (
                    <p role="alert" className="min-w-0 text-xs text-destructive break-words">
                      {goalInputError}
                    </p>
                  ) : null}
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Button
                      type="submit"
                      size="xs"
                      disabled={
                        pendingAction !== null ||
                        goalBlocksCreate ||
                        goalObjective.trim().length === 0
                      }
                    >
                      {pendingAction === "goal:create" ? t("Creating goal…") : t("Create goal")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={pendingAction !== null}
                      onClick={() => void runMutation("goal:get", { type: "goal", op: "get" })}
                    >
                      {pendingAction === "goal:get" ? t("Loading goal…") : t("Get goal")}
                    </Button>
                  </div>
                  {goalBlocksCreate ? (
                    <p className="text-2xs text-muted-foreground">
                      {t("Pause, resume, or drop the current goal before creating another.")}
                    </p>
                  ) : null}
                </form>
              </>
            )}
            <OmpGoalActions
              environmentId={environmentId}
              threadId={threadId}
              snapshot={snapshot}
              busy={pendingAction !== null}
              mutate={runMutation}
              refresh={runInspect}
            />
          </section>

          <OmpLoopControls
            environmentId={environmentId}
            threadId={threadId}
            snapshot={snapshot}
            busy={pendingAction !== null}
            mutate={runMutation}
            refresh={runInspect}
          />

          <section
            aria-label={t("Native Oh My Pi queue")}
            className="min-w-0 space-y-1.5 rounded-md border border-border/60 p-2"
            data-omp-queue
          >
            <h4 className="text-2xs font-medium text-muted-foreground">
              {t("Native Oh My Pi queue")}
            </h4>
            <p className="text-2xs text-muted-foreground">
              {t("Queued inside Oh My Pi; separate from Cox's queued turns.")}
            </p>
            {queue === null ? (
              <p className="text-xs text-muted-foreground">
                {t("Queue information is unavailable.")}
              </p>
            ) : (
              <>
                {queue.steering.length === 0 && queue.followUp.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("No queued messages.")}</p>
                ) : null}
                {steeringEntries.length > 0 ? (
                  <div className="min-w-0 space-y-1">
                    <h5 className="text-2xs font-medium text-muted-foreground">{t("Steering")}</h5>
                    <ul aria-label={t("Steering queue")} className="flex min-w-0 flex-col gap-1">
                      {steeringEntries.map((entry) => {
                        const { message, index, key: entryKey, duplicate } = entry;
                        const live = index < liveSteered;
                        const key = `queue:steering:${entryKey}:remove`;
                        const disabledReason = live
                          ? t("Already taken by the live turn.")
                          : duplicate
                            ? t("This message appears more than once in the queue.")
                            : undefined;
                        return (
                          <li
                            key={`steering:${entryKey}`}
                            className="flex min-w-0 flex-wrap items-start gap-1.5 rounded border border-border/60 bg-muted/20 px-2 py-1"
                          >
                            <span className="min-w-0 flex-1 basis-32 whitespace-pre-wrap break-words">
                              {message}
                            </span>
                            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                              {live ? (
                                <span className="text-2xs text-muted-foreground">{t("Live")}</span>
                              ) : null}
                              <Button
                                type="button"
                                size="micro"
                                variant="ghost-muted"
                                aria-label={t("Remove steering message")}
                                title={disabledReason}
                                disabled={live || duplicate || pendingAction !== null}
                                onClick={() =>
                                  void runMutation(key, {
                                    type: "remove",
                                    queue: "steering",
                                    message,
                                  })
                                }
                              >
                                {pendingAction === key ? t("Removing…") : t("Remove")}
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
                {followUpEntries.length > 0 ? (
                  <div className="min-w-0 space-y-1">
                    <h5 className="text-2xs font-medium text-muted-foreground">{t("Follow-up")}</h5>
                    <ul aria-label={t("Follow-up queue")} className="flex min-w-0 flex-col gap-1">
                      {followUpEntries.map((entry) => {
                        const { message, key: entryKey, duplicate } = entry;
                        const removeKey = `queue:followUp:${entryKey}:remove`;
                        const promoteKey = `queue:followUp:${entryKey}:promote`;
                        const disabledReason = duplicate
                          ? t("This message appears more than once in the queue.")
                          : undefined;
                        return (
                          <li
                            key={`followUp:${entryKey}`}
                            className="flex min-w-0 flex-wrap items-start gap-1.5 rounded border border-border/60 bg-muted/20 px-2 py-1"
                          >
                            <span className="min-w-0 flex-1 basis-32 whitespace-pre-wrap break-words">
                              {message}
                            </span>
                            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                              <Button
                                type="button"
                                size="micro"
                                variant="ghost-muted"
                                aria-label={t("Remove follow-up message")}
                                title={disabledReason}
                                disabled={duplicate || pendingAction !== null}
                                onClick={() =>
                                  void runMutation(removeKey, {
                                    type: "remove",
                                    queue: "followUp",
                                    message,
                                  })
                                }
                              >
                                {pendingAction === removeKey ? t("Removing…") : t("Remove")}
                              </Button>
                              <Button
                                type="button"
                                size="micro"
                                variant="ghost-muted"
                                aria-label={t("Promote follow-up message")}
                                title={disabledReason}
                                disabled={duplicate || pendingAction !== null}
                                onClick={() =>
                                  void runMutation(promoteKey, {
                                    type: "promote",
                                    message,
                                  })
                                }
                              >
                                {pendingAction === promoteKey ? t("Promoting…") : t("Promote")}
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </>
            )}
            {snapshot.steeringMode !== undefined ||
            snapshot.followUpMode !== undefined ||
            snapshot.interruptMode !== undefined ? (
              <div className="min-w-0 space-y-1" data-omp-queue-modes>
                <h5 className="text-2xs font-medium text-muted-foreground">
                  {t("Delivery modes")}
                </h5>
                <div className="flex min-w-0 flex-col gap-1">
                  {snapshot.steeringMode !== undefined ? (
                    <label className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                      <span>{t("Steering delivery")}</span>
                      <select
                        aria-label={t("Steering delivery")}
                        className={SELECT_CLASS}
                        value={snapshot.steeringMode}
                        disabled={pendingAction !== null}
                        onChange={(event) => {
                          const mode: QueueDeliveryMode =
                            event.target.value === "all" ? "all" : "one-at-a-time";
                          void runMutation("steeringMode", { type: "steeringMode", mode });
                        }}
                      >
                        <option value="one-at-a-time">{t("One at a time")}</option>
                        <option value="all">{t("All at once")}</option>
                      </select>
                    </label>
                  ) : null}
                  {snapshot.followUpMode !== undefined ? (
                    <label className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                      <span>{t("Follow-up delivery")}</span>
                      <select
                        aria-label={t("Follow-up delivery")}
                        className={SELECT_CLASS}
                        value={snapshot.followUpMode}
                        disabled={pendingAction !== null}
                        onChange={(event) => {
                          const mode: QueueDeliveryMode =
                            event.target.value === "all" ? "all" : "one-at-a-time";
                          void runMutation("followUpMode", { type: "followUpMode", mode });
                        }}
                      >
                        <option value="one-at-a-time">{t("One at a time")}</option>
                        <option value="all">{t("All at once")}</option>
                      </select>
                    </label>
                  ) : null}
                  {snapshot.interruptMode !== undefined ? (
                    <label className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                      <span>{t("Interrupt delivery")}</span>
                      <select
                        aria-label={t("Interrupt delivery")}
                        className={SELECT_CLASS}
                        value={snapshot.interruptMode}
                        disabled={pendingAction !== null}
                        onChange={(event) => {
                          const mode: InterruptMode =
                            event.target.value === "immediate" ? "immediate" : "wait";
                          void runMutation("interruptMode", { type: "interruptMode", mode });
                        }}
                      >
                        <option value="wait">{t("Wait")}</option>
                        <option value="immediate">{t("Immediate")}</option>
                      </select>
                    </label>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          <section
            aria-label={t("Cache and retries")}
            className="min-w-0 space-y-1.5 rounded-md border border-border/60 p-2"
            data-omp-behavior
          >
            <h4 className="text-2xs font-medium text-muted-foreground">{t("Cache and retries")}</h4>
            <div className="min-w-0 space-y-1">
              <label className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                <span>{t("Cache warming")}</span>
                <select
                  aria-label={t("Cache warming")}
                  className={SELECT_CLASS}
                  value={snapshot.cacheWarming ?? ""}
                  disabled={pendingAction !== null}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value !== "off" && value !== "streaming" && value !== "idle") return;
                    const mode: CacheMode = value;
                    void runMutation("cache", { type: "cache", mode });
                  }}
                >
                  {snapshot.cacheWarming === undefined ? (
                    <option value="" disabled>
                      {t("Not reported")}
                    </option>
                  ) : null}
                  <option value="off">{t("Off")}</option>
                  <option value="streaming">{t("During streaming")}</option>
                  <option value="idle">{t("Idle")}</option>
                </select>
              </label>
              <p className="text-2xs text-muted-foreground">
                {t(
                  "Idle warming keeps the prompt cache warm between turns and may spend extra tokens.",
                )}
              </p>
            </div>
            <div className="min-w-0 space-y-1">
              <label className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                <span>{t("Auto-retry failed turns")}</span>
                <select
                  aria-label={t("Auto-retry failed turns")}
                  className={SELECT_CLASS}
                  value={snapshot.autoRetry === undefined ? "" : snapshot.autoRetry ? "on" : "off"}
                  disabled={pendingAction !== null}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value !== "on" && value !== "off") return;
                    void runMutation("retry", { type: "retry", enabled: value === "on" });
                  }}
                >
                  {snapshot.autoRetry === undefined ? (
                    <option value="" disabled>
                      {t("Not reported")}
                    </option>
                  ) : null}
                  <option value="off">{t("Off")}</option>
                  <option value="on">{t("On")}</option>
                </select>
              </label>
              <p className="text-2xs text-muted-foreground">
                {t("Retries repeat a failed turn and may use extra tokens.")}
              </p>
              {snapshot.retrying === true ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                  <span role="status" className="text-2xs text-muted-foreground">
                    {t("Retrying the failed turn")}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={pendingAction !== null}
                    onClick={() => void runMutation("abortRetry", { type: "abortRetry" })}
                  >
                    {pendingAction === "abortRetry" ? t("Stopping retry…") : t("Abort retry")}
                  </Button>
                </div>
              ) : null}
            </div>
          </section>

          <OmpTextTools
            environmentId={environmentId}
            threadId={threadId}
            snapshot={snapshot}
            busy={pendingAction !== null}
            mutate={runMutation}
          />

          <OmpMemoryInspector environmentId={environmentId} threadId={threadId} />
        </>
      )}
    </div>
  );
}
