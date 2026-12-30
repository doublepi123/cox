import type { ModelSelection, TaskRole } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  InfoIcon,
  ListOrderedIcon,
  Trash2Icon,
} from "lucide-react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import type { useAgentOptions } from "./AgentDirectory";
import { taskSelect } from "./AgentOptions";
import { agentModels, reasoningFor, sameModel } from "./AgentRouting";

type Roster = ReturnType<typeof useAgentOptions>;
const field = "grid min-w-0 gap-1.5 text-sm font-medium";
const key = (selection: ModelSelection) => JSON.stringify([selection.instanceId, selection.model]);

function Reasoning({
  roster,
  selection,
  change,
}: {
  readonly roster: Roster;
  readonly selection: ModelSelection;
  readonly change: (model: ModelSelection) => void;
}) {
  const { t } = useTranslation();
  const descriptor = reasoningFor(roster, selection);
  if (!descriptor) return null;
  const options = selection.options ?? [];
  const value = options.find((option) => option.id === descriptor.id)?.value;
  return (
    <label className={field}>
      {t("Reasoning effort")}
      <select
        className={taskSelect}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => {
          const next = options.filter((option) => option.id !== descriptor.id);
          if (event.target.value) next.push({ id: descriptor.id, value: event.target.value });
          change(createModelSelection(selection.instanceId, selection.model, next));
        }}
      >
        <option value="">{t("Default")}</option>
        {typeof value === "string" && !descriptor.options.some((option) => option.id === value) && (
          <option value={value} disabled>
            {value} · {t("Unavailable")}
          </option>
        )}
        {descriptor.options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AgentModels({
  role,
  roster,
  patch,
}: {
  readonly role: TaskRole;
  readonly roster: Roster;
  readonly patch: (change: Partial<TaskRole>) => void;
}) {
  const { t } = useTranslation();
  const { agents, preferred, defaultLabel } = roster;
  const model = role.model ?? preferred;
  const agent = agents.find((a) => a.instanceId === model?.instanceId);
  const models = agent ? roster.modelsFor(agent.instanceId) : [];
  const fallbacks = role.fallbacks ?? [];
  const choices = agentModels(roster).filter(
    ({ selection, modes }) =>
      modes.includes(role.runtimeMode) &&
      !sameModel(selection, model) &&
      !fallbacks.some((item) => sameModel(item, selection)),
  );
  const choiceOptions = choices.map(({ selection, name }) => (
    <option key={key(selection)} value={key(selection)}>
      {name}
    </option>
  ));
  const candidate = (id: string) =>
    choices.find(({ selection }) => key(selection) === id)?.selection;
  const move = (from: number, to: number) => {
    const next = [...fallbacks];
    next.splice(to, 0, ...next.splice(from, 1));
    patch({ fallbacks: next });
  };
  return (
    <>
      {!agents.length && !role.model ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <InfoIcon className="mt-0.5 size-4 shrink-0" />
          {t("You can save now. Connect a provider in Settings before running this agent.")}
        </p>
      ) : (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          <label className={field}>
            {t("Provider")}
            <select
              className={taskSelect}
              value={role.model?.instanceId ?? ""}
              onChange={(e) => {
                const next = agents.find((a) => a.instanceId === e.target.value);
                patch({ model: next ? roster.defaultFor(next.instanceId) : null });
              }}
            >
              <option value="">{defaultLabel}</option>
              {role.model && !agent && (
                <option disabled value={role.model.instanceId}>
                  {roster.providerLabel(role.model.instanceId)}
                </option>
              )}
              {agents.map((a) => (
                <option
                  disabled={!roster.defaultFor(a.instanceId)}
                  key={a.instanceId}
                  value={a.instanceId}
                >
                  {a.displayName}
                </option>
              ))}
            </select>
          </label>
          <label className={field}>
            {t("Model")}
            <select
              className={taskSelect}
              disabled={!agent || !models.length}
              value={model?.model ?? ""}
              onChange={(e) =>
                agent && patch({ model: createModelSelection(agent.instanceId, e.target.value) })
              }
            >
              {(!model || !models.some((m) => m.slug === model.model)) && (
                <option disabled value={model?.model ?? ""}>
                  {model?.model ?? defaultLabel}
                </option>
              )}
              {models.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          {role.model && (
            <Reasoning
              roster={roster}
              selection={role.model}
              change={(model) => patch({ model })}
            />
          )}
        </div>
      )}
      {(choices.length > 0 || fallbacks.length > 0) && (
        <details className="group min-w-0">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ListOrderedIcon className="size-4 shrink-0 text-muted-foreground" />
            {t("Fallback models")}
            <span className="ms-auto text-muted-foreground tabular-nums">{fallbacks.length}/3</span>
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
          </summary>
          <div className="grid min-w-0 gap-3 pt-1 pb-2">
            <p className="text-sm text-muted-foreground">
              {t("Team workflows try these models in order when the primary model is unavailable.")}
            </p>
            {fallbacks.map((selection, index) => {
              const change = (next: ModelSelection) =>
                patch({ fallbacks: fallbacks.map((item, i) => (i === index ? next : item)) });
              const label = roster.modelLabel({ ...role, model: selection });
              const issue = roster.issueFor({ ...role, model: selection });
              return (
                <div key={key(selection)} className="grid min-w-0 gap-2 border-b pb-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-sm tabular-nums max-sm:basis-full">
                      {index + 1}
                      <select
                        className={`${taskSelect} flex-1`}
                        value={key(selection)}
                        aria-label={t("Fallback model {position} for {role}", {
                          position: index + 1,
                          role: role.name,
                        })}
                        onChange={(event) => {
                          const next = candidate(event.target.value);
                          if (next) change(next);
                        }}
                      >
                        <option value={key(selection)}>{label}</option>
                        {choiceOptions}
                      </select>
                    </label>
                    {[
                      { title: t("Move up"), to: index - 1, Icon: ArrowUpIcon },
                      { title: t("Move down"), to: index + 1, Icon: ArrowDownIcon },
                    ].map(({ title, to, Icon }) => (
                      <Button
                        key={title}
                        size="icon-xl"
                        variant="ghost-muted"
                        aria-label={title}
                        title={title}
                        disabled={to < 0 || to >= fallbacks.length}
                        onClick={() => move(index, to)}
                      >
                        <Icon />
                      </Button>
                    ))}
                    <Button
                      size="icon-xl"
                      variant="ghost-destructive"
                      aria-label={t("Remove fallback model {model}", { model: label })}
                      title={t("Remove")}
                      onClick={() =>
                        patch({ fallbacks: fallbacks.filter((item) => item !== selection) })
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                  {issue && (
                    <p className="text-sm text-warning-foreground wrap-anywhere">{issue}</p>
                  )}
                  <Reasoning roster={roster} selection={selection} change={change} />
                </div>
              );
            })}
            {fallbacks.length < 3 && choices.length > 0 && (
              <select
                className={taskSelect}
                aria-label={t("Add fallback model")}
                value=""
                onChange={(event) => {
                  const next = candidate(event.target.value);
                  if (next) patch({ fallbacks: [...fallbacks, next] });
                }}
              >
                <option disabled value="">
                  {t("Add fallback model")}
                </option>
                {choiceOptions}
              </select>
            )}
          </div>
        </details>
      )}
    </>
  );
}
