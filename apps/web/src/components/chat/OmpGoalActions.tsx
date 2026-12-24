import type {
  EnvironmentId,
  OmpControlAction,
  OrchestrationV2OmpControlResult,
  ThreadId,
} from "@t3tools/contracts";
import { useState, type FormEvent } from "react";

import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { useThreadActionTurn } from "./useThreadActionTurn";

type ControlResult = OrchestrationV2OmpControlResult;
type ControlGoal = NonNullable<ControlResult["goal"]>;

export type OmpControlMutate = (
  key: string,
  action: OmpControlAction,
  onSuccess?: () => void,
) => Promise<void>;

function parseExactTokenBudget(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

function goalBlocksManagedStart(goal: ControlGoal | null): boolean {
  if (goal === null) return false;
  return goal.status === "active" || goal.status === "paused" || goal.status === "budget-limited";
}

function budgetEditable(goal: ControlGoal | null): goal is ControlGoal {
  return goal !== null && (goal.status === "active" || goal.status === "budget-limited");
}

function GuidedGoalControls({
  environmentId,
  threadId,
  snapshot,
  busy,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly snapshot: ControlResult;
  readonly busy: boolean;
  readonly refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const turn = useThreadActionTurn(environmentId, threadId);
  const [objective, setObjective] = useState("");
  const [starting, setStarting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  const inLoop = snapshot.loop !== undefined && snapshot.loop !== null;
  const blockingGoal = goalBlocksManagedStart(snapshot.goal);
  const turnsUnavailable = !turn.canStart;
  const controlsBusy = busy || turn.busy || starting;
  const unavailable = inLoop || blockingGoal || turnsUnavailable || controlsBusy;
  const blockedReason = inLoop
    ? t("Stop the active loop before starting a Guided Goal.")
    : blockingGoal
      ? t("Drop or complete the current goal before starting a Guided Goal.")
      : turnsUnavailable
        ? t("A new turn cannot start in this thread right now.")
        : null;

  const startGuidedGoal = async (event: FormEvent) => {
    event.preventDefault();
    if (unavailable) return;
    const trimmed = objective.trim();
    const text = trimmed.length === 0 ? "/guided-goal" : `/guided-goal ${trimmed}`;
    setStarting(true);
    setFeedback(null);
    setStartError(null);
    await turn
      .start(text)
      .then(async (started) => {
        if (!started) return;
        setObjective("");
        setFeedback(t("Guided Goal started."));
        await refresh();
      })
      .catch(() => {
        setStartError(t("Could not start Guided Goal."));
      })
      .finally(() => {
        setStarting(false);
      });
  };

  const error = startError ?? turn.error;

  return (
    <div
      className="min-w-0 space-y-1 rounded border border-border/60 bg-muted/20 p-1.5"
      data-omp-guided-goal
    >
      <h5 className="text-2xs font-medium text-muted-foreground">{t("Guided Goal")}</h5>
      <p className="text-2xs text-muted-foreground">
        {t(
          "Guided Goal starts a managed goal mode that may continue automatically and spend tokens until its success criteria and stop conditions are met.",
        )}
      </p>
      <form className="flex min-w-0 flex-col gap-1.5" noValidate onSubmit={startGuidedGoal}>
        <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
          <span>{t("Guided goal objective")}</span>
          <Input
            size="compact"
            aria-label={t("Guided goal objective")}
            placeholder={t("Optional")}
            value={objective}
            disabled={controlsBusy}
            onChange={(event) => {
              setObjective(event.target.value);
              setStartError(null);
            }}
          />
        </label>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="submit" size="xs" disabled={unavailable}>
            {starting || turn.busy ? t("Starting Guided Goal…") : t("Start guided goal")}
          </Button>
        </div>
        {blockedReason !== null ? (
          <p className="text-2xs text-muted-foreground">{blockedReason}</p>
        ) : null}
      </form>
      {feedback !== null ? (
        <p role="status" className="text-2xs text-muted-foreground">
          {feedback}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="min-w-0 text-xs text-destructive break-words">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function GoalBudgetEditor({
  goal,
  busy,
  mutate,
}: {
  readonly goal: ControlGoal;
  readonly busy: boolean;
  readonly mutate: OmpControlMutate;
}) {
  const { t } = useTranslation();
  const [budget, setBudget] = useState(() =>
    goal.tokenBudget === undefined ? "" : String(goal.tokenBudget),
  );
  const [inputError, setInputError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pending, setPending] = useState<"update" | "clear" | null>(null);
  const disabled = busy || pending !== null;

  const updateBudget = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const text = budget.trim();
    const parsed = parseExactTokenBudget(text);
    if (parsed === null) {
      setFeedback(null);
      setInputError(
        text.length === 0
          ? t("Enter a token budget.")
          : t("Token budget must be a positive whole number."),
      );
      return;
    }
    setInputError(null);
    setFeedback(null);
    setPending("update");
    await mutate(
      "goalBudget:update",
      { type: "goalBudget", expectedId: goal.id, tokenBudget: parsed },
      () => {
        setBudget(String(parsed));
        setFeedback(t("Token budget updated."));
      },
    ).finally(() => {
      setPending(null);
    });
  };

  const clearBudget = async () => {
    if (disabled) return;
    setInputError(null);
    setFeedback(null);
    setPending("clear");
    await mutate(
      "goalBudget:clear",
      { type: "goalBudget", expectedId: goal.id, tokenBudget: null },
      () => {
        setBudget("");
        setFeedback(t("Token budget cleared."));
      },
    ).finally(() => {
      setPending(null);
    });
  };

  return (
    <div
      className="min-w-0 space-y-1 rounded border border-border/60 bg-muted/20 p-1.5"
      data-omp-goal-budget
    >
      <h5 className="text-2xs font-medium text-muted-foreground">{t("Goal budget")}</h5>
      <form className="flex min-w-0 flex-col gap-1.5" noValidate onSubmit={updateBudget}>
        <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
          <span>{t("Goal token budget")}</span>
          <Input
            size="compact"
            type="text"
            inputMode="numeric"
            aria-label={t("Goal token budget")}
            placeholder={t("Exact positive whole number")}
            value={budget}
            disabled={disabled}
            onChange={(event) => {
              setBudget(event.target.value);
              setInputError(null);
              setFeedback(null);
            }}
          />
        </label>
        {inputError !== null ? (
          <p role="alert" className="min-w-0 text-xs text-destructive break-words">
            {inputError}
          </p>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="submit" size="xs" disabled={disabled}>
            {pending === "update" ? t("Updating budget…") : t("Update budget")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || goal.tokenBudget === undefined}
            onClick={() => void clearBudget()}
          >
            {pending === "clear" ? t("Clearing budget…") : t("Clear budget")}
          </Button>
        </div>
        {feedback !== null ? (
          <p role="status" className="text-2xs text-muted-foreground">
            {feedback}
          </p>
        ) : null}
      </form>
    </div>
  );
}

export function OmpGoalActions({
  environmentId,
  threadId,
  snapshot,
  busy,
  mutate,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly snapshot: ControlResult;
  readonly busy: boolean;
  readonly mutate: OmpControlMutate;
  readonly refresh: () => Promise<void>;
}) {
  const guidedSupported = snapshot.goalSupported && snapshot.loop !== undefined;
  const goal = snapshot.goalSupported ? snapshot.goal : null;
  if (!guidedSupported && !budgetEditable(goal)) return null;
  return (
    <div className="min-w-0 space-y-1.5" data-omp-goal-actions>
      {budgetEditable(goal) ? (
        <GoalBudgetEditor key={goal.id} goal={goal} busy={busy} mutate={mutate} />
      ) : null}
      {guidedSupported ? (
        <GuidedGoalControls
          environmentId={environmentId}
          threadId={threadId}
          snapshot={snapshot}
          busy={busy}
          refresh={refresh}
        />
      ) : null}
    </div>
  );
}
