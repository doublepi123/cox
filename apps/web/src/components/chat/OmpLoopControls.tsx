import type {
  EnvironmentId,
  OmpControlAction,
  OrchestrationV2OmpControlResult,
  ThreadId,
} from "@t3tools/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { useThreadActionTurn } from "./useThreadActionTurn";

type ControlResult = OrchestrationV2OmpControlResult;
type LoopState = NonNullable<ControlResult["loop"]>;
type LoopLimit = NonNullable<LoopState["limit"]>;
type LoopCondition = NonNullable<LoopState["condition"]>;
type LimitKind = LoopLimit["kind"];
type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

type LoopLimitAction =
  | { readonly kind: "iterations"; readonly iterations: number }
  | { readonly kind: "duration"; readonly seconds: number };

const MAX_BOUNDED_LENGTH = 32_000;
const MAX_DURATION_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

const LOOP_STATE_LABELS = {
  waiting: "Waiting for a prompt",
  running: "Running",
  paused: "Paused",
} as const satisfies Record<LoopState["state"], string>;

function formatLoopDuration(totalSeconds: number, t: Translate): string {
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

function parsePositiveInteger(text: string, maximum = Number.MAX_SAFE_INTEGER): number | null {
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maximum) return null;
  return parsed;
}

export function OmpLoopControls(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly snapshot: ControlResult;
  readonly busy: boolean;
  readonly mutate: (key: string, action: OmpControlAction, onSuccess?: () => void) => Promise<void>;
  readonly refresh: () => Promise<void>;
}) {
  const { environmentId, threadId, snapshot, busy, mutate, refresh } = props;
  const { t } = useTranslation();
  const turn = useThreadActionTurn(environmentId, threadId);
  const mountedRef = useRef(false);
  const pendingRef = useRef<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limitKind, setLimitKind] = useState<LimitKind>("iterations");
  const [iterationsText, setIterationsText] = useState("");
  const [durationText, setDurationText] = useState("");
  const [conditionCommand, setConditionCommand] = useState("");
  const [conditionUntil, setConditionUntil] = useState(true);
  const [conditionConfirmed, setConditionConfirmed] = useState(false);
  const [armPrompt, setArmPrompt] = useState("");
  const [waitingPrompt, setWaitingPrompt] = useState("");
  const [resumePrompt, setResumePrompt] = useState<string | null>(null);

  const loop = snapshot.loop;
  const deadlineMs =
    loop !== null && loop !== undefined && loop.limit?.kind === "duration"
      ? loop.limit.deadlineMs
      : null;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (deadlineMs === null) return;
    const sync = () => setNowMs(Date.now());
    sync();
    const timer = window.setInterval(sync, 1_000);
    return () => window.clearInterval(timer);
  }, [deadlineMs]);

  const runMutation = useStableCallback(
    async (key: string, action: OmpControlAction, onSuccess?: () => void) => {
      if (pendingRef.current !== null) return;
      pendingRef.current = key;
      setPendingKey(key);
      setError(null);
      await (async () => {
        await mutate(key, action, onSuccess);
      })()
        .catch(() => {
          if (mountedRef.current) setError(t("Could not update Oh My Pi loop controls."));
        })
        .finally(() => {
          if (mountedRef.current) {
            pendingRef.current = null;
            setPendingKey(null);
          }
        });
    },
  );

  const startTurn = useStableCallback(async (text: string, failureMessage: string) => {
    if (turn.busy || !turn.canStart) {
      setError(failureMessage);
      void refresh().catch(() => undefined);
      return;
    }
    setError(null);
    const started = await turn.start(text).catch(() => false);
    if (!mountedRef.current) return;
    if (!started) {
      setError(failureMessage);
    } else {
      setWaitingPrompt("");
    }
    void refresh().catch(() => undefined);
  });

  const promptProblem = (text: string): string | null => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return t("Enter a loop prompt.");
    if (trimmed.startsWith("/")) return t("A loop prompt cannot start with a slash command.");
    if (trimmed.length > MAX_BOUNDED_LENGTH) return t("Loop prompt is too long.");
    return null;
  };

  if (loop === undefined) return null;

  const actionsDisabled = busy || pendingKey !== null;
  const startDisabled = turn.busy || !turn.canStart;
  const shownError = error ?? turn.error;
  const loopLimit = loop === null ? null : (loop.limit ?? null);
  const loopCondition = loop === null ? null : (loop.condition ?? null);
  const loopNotice = snapshot.loopNotice;

  const remainingMs = deadlineMs === null ? null : Math.max(0, deadlineMs - nowMs);
  const remainingSeconds =
    remainingMs === null ? null : Math.max(0, Math.ceil(remainingMs / 1_000));

  const submitArm = (event: FormEvent) => {
    event.preventDefault();
    if (actionsDisabled || loop !== null) return;
    setError(null);
    let limit: LoopLimitAction;
    if (limitKind === "iterations") {
      const parsed = parsePositiveInteger(iterationsText.trim());
      if (parsed === null) {
        setError(t("Repeat count must be a positive whole number."));
        return;
      }
      limit = { kind: "iterations", iterations: parsed };
    } else {
      const parsed = parsePositiveInteger(durationText.trim(), MAX_DURATION_SECONDS);
      if (parsed === null) {
        setError(t("Duration must be a positive whole number of seconds."));
        return;
      }
      limit = { kind: "duration", seconds: parsed };
    }
    const command = conditionCommand.trim();
    let condition: LoopCondition | undefined;
    if (command.length > 0) {
      if (!turn.fullAccess) {
        setError(t("Shell conditions require full access in Default mode."));
        return;
      }
      if (command.includes("\n") || command.includes("\r")) {
        setError(t("Condition command must be a single line."));
        return;
      }
      if (command.length > MAX_BOUNDED_LENGTH) {
        setError(t("Condition command is too long."));
        return;
      }
      if (!conditionConfirmed) {
        setError(t("Confirm the shell condition before arming the loop."));
        return;
      }
      condition = { command, until: conditionUntil };
    }
    const prompt = armPrompt.trim();
    if (prompt.length > 0) {
      const problem = promptProblem(prompt);
      if (problem !== null) {
        setError(problem);
        return;
      }
    }
    const action: OmpControlAction = {
      type: "loopStart",
      limit,
      ...(condition === undefined ? {} : { condition }),
    };
    void runMutation("loop:arm", action, () => {
      setIterationsText("");
      setDurationText("");
      setConditionCommand("");
      setConditionConfirmed(false);
      setArmPrompt("");
      if (prompt.length > 0) {
        void startTurn(prompt, t("The loop is armed, but the start prompt was not sent."));
      }
    });
  };

  const submitWaiting = (event: FormEvent) => {
    event.preventDefault();
    if (actionsDisabled || startDisabled) return;
    setError(null);
    const problem = promptProblem(waitingPrompt);
    if (problem !== null) {
      setError(problem);
      return;
    }
    void startTurn(waitingPrompt.trim(), t("The loop prompt could not be sent."));
  };

  const resumeText = resumePrompt ?? t("Continue.");

  const submitResume = (event: FormEvent) => {
    event.preventDefault();
    if (actionsDisabled || startDisabled) return;
    setError(null);
    const problem = promptProblem(resumeText);
    if (problem !== null) {
      setError(problem);
      return;
    }
    void startTurn(resumeText.trim(), t("The loop could not be resumed."));
  };

  const pauseLoop = () => {
    if (actionsDisabled) return;
    void runMutation("loop:pause", { type: "loopPause" }, () => setError(null));
  };

  const turnOffLoop = () => {
    if (actionsDisabled) return;
    void runMutation("loop:off", { type: "loopOff" }, () => setError(null));
  };

  return (
    <section
      aria-label={t("Loop")}
      aria-busy={actionsDisabled || turn.busy}
      className="min-w-0 space-y-1.5 rounded-md border border-border/60 p-2"
      data-omp-loop
      data-omp-loop-state={loop === null ? "off" : loop.state}
    >
      <h4 className="text-2xs font-medium text-muted-foreground">{t("Loop")}</h4>
      {loopNotice !== undefined && loopNotice.trim().length > 0 ? (
        <p
          role="status"
          className="min-w-0 whitespace-pre-wrap break-words text-2xs text-muted-foreground"
          data-omp-loop-notice
        >
          {loopNotice}
        </p>
      ) : null}
      {shownError !== null ? (
        <p role="alert" className="min-w-0 text-xs text-destructive break-words">
          {shownError}
        </p>
      ) : null}
      {loop === null ? (
        <form className="flex min-w-0 flex-col gap-1.5" noValidate onSubmit={submitArm}>
          <p className="min-w-0 text-2xs text-muted-foreground">
            {t(
              "Loop mode repeats one prompt until a limit is reached. Each repeat runs another full turn and may use extra tokens.",
            )}
          </p>
          <p className="text-2xs text-muted-foreground">
            {t("Arming waits for a prompt; no turns run until you start the loop.")}
          </p>
          <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
            <span>{t("Limit type")}</span>
            <select
              aria-label={t("Limit type")}
              className="h-7 min-w-0 max-w-full rounded-md border border-border/70 bg-card px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              value={limitKind}
              disabled={actionsDisabled}
              onChange={(event) => {
                setLimitKind(event.target.value === "duration" ? "duration" : "iterations");
                setError(null);
              }}
            >
              <option value="iterations">{t("Additional repeats")}</option>
              <option value="duration">{t("Time limit")}</option>
            </select>
          </label>
          {limitKind === "iterations" ? (
            <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
              <span>{t("Repeat count")}</span>
              <Input
                size="compact"
                type="text"
                inputMode="numeric"
                aria-label={t("Repeat count")}
                placeholder={t("Positive whole number")}
                value={iterationsText}
                disabled={actionsDisabled}
                onChange={(event) => {
                  setIterationsText(event.target.value);
                  setError(null);
                }}
              />
              <span className="text-2xs text-muted-foreground">
                {t("Repeats run after the first prompt; the count excludes it.")}
              </span>
            </label>
          ) : (
            <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
              <span>{t("Duration (seconds)")}</span>
              <Input
                size="compact"
                type="text"
                inputMode="numeric"
                aria-label={t("Duration (seconds)")}
                placeholder={t("Positive whole number of seconds")}
                value={durationText}
                disabled={actionsDisabled}
                onChange={(event) => {
                  setDurationText(event.target.value);
                  setError(null);
                }}
              />
            </label>
          )}
          <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
            <span>{t("Shell condition command")}</span>
            <Input
              size="compact"
              font="mono"
              aria-label={t("Shell condition command")}
              placeholder={t("Optional, for example bun test")}
              value={conditionCommand}
              disabled={actionsDisabled || !turn.fullAccess}
              onChange={(event) => {
                setConditionCommand(event.target.value);
                setConditionConfirmed(false);
                setError(null);
              }}
            />
          </label>
          {turn.fullAccess ? (
            conditionCommand.trim().length > 0 ? (
              <>
                <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                  <span>{t("Condition mode")}</span>
                  <select
                    aria-label={t("Condition mode")}
                    className="h-7 min-w-0 max-w-full rounded-md border border-border/70 bg-card px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                    value={conditionUntil ? "until" : "while"}
                    disabled={actionsDisabled}
                    onChange={(event) => {
                      setConditionUntil(event.target.value !== "while");
                      setError(null);
                    }}
                  >
                    <option value="until">{t("Repeat until the command succeeds")}</option>
                    <option value="while">{t("Repeat while the command succeeds")}</option>
                  </select>
                </label>
                <label className="flex min-w-0 items-start gap-1.5 text-2xs text-muted-foreground">
                  <input
                    type="checkbox"
                    className="mt-0.5 shrink-0"
                    aria-label={t("Confirm shell condition")}
                    checked={conditionConfirmed}
                    disabled={actionsDisabled}
                    onChange={(event) => {
                      setConditionConfirmed(event.target.checked);
                      setError(null);
                    }}
                  />
                  <span>{t("I understand this shell command runs between loop repeats.")}</span>
                </label>
              </>
            ) : null
          ) : (
            <p className="min-w-0 text-2xs text-muted-foreground" data-omp-loop-condition-locked>
              {t("Shell conditions require full access in Default mode.")}
            </p>
          )}
          <p className="min-w-0 text-2xs text-muted-foreground">
            {t("Conditions are checked after the first prompt and before each repeat.")}
          </p>
          <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
            <span>{t("Start prompt (optional)")}</span>
            <Textarea
              size="sm"
              aria-label={t("Start prompt (optional)")}
              placeholder={t("Leave empty to arm the loop and wait for a prompt")}
              value={armPrompt}
              disabled={actionsDisabled}
              onChange={(event) => {
                setArmPrompt(event.target.value);
                setError(null);
              }}
            />
            <span className="text-2xs text-muted-foreground">
              {t("Slash commands are not sent as loop prompts.")}
            </span>
          </label>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button type="submit" size="xs" disabled={actionsDisabled}>
              {pendingKey === "loop:arm" ? t("Arming loop…") : t("Arm loop")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex min-w-0 flex-col gap-1.5" data-omp-loop-active>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span
              className="text-xs font-medium text-foreground"
              data-omp-loop-state-label={loop.state}
            >
              {t(LOOP_STATE_LABELS[loop.state])}
            </span>
            {loopLimit !== null ? (
              <span
                role="status"
                className="min-w-0 text-2xs text-muted-foreground"
                data-omp-loop-limit
              >
                {loopLimit.kind === "iterations"
                  ? t("{remaining} of {initial} repeats remaining after the first prompt", {
                      remaining: loopLimit.remaining,
                      initial: loopLimit.initial,
                    })
                  : remainingSeconds !== null && remainingSeconds > 0
                    ? t("{remaining} remaining", {
                        remaining: formatLoopDuration(remainingSeconds, t),
                      })
                    : t("Time limit reached")}
              </span>
            ) : null}
          </div>
          {loopCondition !== null ? (
            <p
              className="min-w-0 break-words text-2xs text-muted-foreground"
              data-omp-loop-condition
            >
              {loopCondition.until
                ? t("Repeat until `{command}` succeeds", { command: loopCondition.command })
                : t("Repeat while `{command}` succeeds", { command: loopCondition.command })}
            </p>
          ) : null}
          {loop.state === "running" ? (
            <div className="flex min-w-0 flex-col gap-1.5" data-omp-loop-running>
              <p className="min-w-0 text-2xs text-muted-foreground">
                {t("Pausing aborts the current turn; the next prompt resumes the loop.")}
              </p>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={actionsDisabled}
                  onClick={pauseLoop}
                >
                  {pendingKey === "loop:pause" ? t("Pausing loop…") : t("Pause loop")}
                </Button>
              </div>
            </div>
          ) : null}
          {loop.state === "waiting" ? (
            <form
              className="flex min-w-0 flex-col gap-1.5"
              data-omp-loop-waiting
              noValidate
              onSubmit={submitWaiting}
            >
              <p className="min-w-0 text-2xs text-muted-foreground">
                {t(
                  "The loop is armed. Send a prompt from the composer or start it here; the loop repeats that prompt.",
                )}
              </p>
              <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                <span>{t("Start prompt")}</span>
                <Textarea
                  size="sm"
                  aria-label={t("Start prompt")}
                  value={waitingPrompt}
                  disabled={actionsDisabled}
                  onChange={(event) => {
                    setWaitingPrompt(event.target.value);
                    setError(null);
                  }}
                />
              </label>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Button
                  type="submit"
                  size="xs"
                  disabled={actionsDisabled || startDisabled || waitingPrompt.trim().length === 0}
                >
                  {turn.busy ? t("Starting loop…") : t("Start loop")}
                </Button>
              </div>
            </form>
          ) : null}
          {loop.state === "paused" ? (
            <form
              className="flex min-w-0 flex-col gap-1.5"
              data-omp-loop-paused
              noValidate
              onSubmit={submitResume}
            >
              <p className="min-w-0 text-2xs text-muted-foreground">
                {t("The loop is paused. The next prompt resumes it.")}
              </p>
              <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                <span>{t("Resume prompt")}</span>
                <Textarea
                  size="sm"
                  aria-label={t("Resume prompt")}
                  value={resumeText}
                  disabled={actionsDisabled}
                  onChange={(event) => {
                    setResumePrompt(event.target.value);
                    setError(null);
                  }}
                />
              </label>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Button
                  type="submit"
                  size="xs"
                  disabled={actionsDisabled || startDisabled || resumeText.trim().length === 0}
                >
                  {turn.busy ? t("Resuming loop…") : t("Resume loop")}
                </Button>
              </div>
            </form>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={actionsDisabled}
              onClick={turnOffLoop}
            >
              {pendingKey === "loop:off" ? t("Turning off loop…") : t("Turn off loop")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
