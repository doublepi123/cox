import {
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ProjectId,
  type TeamWorkflowStart,
  type WorkflowStudioEntry,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { OrderInputs } from "./TeamWorkflowInputs";

type Context = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly teamId: string;
  readonly title: string;
  readonly brief: string;
  readonly target: string;
};

export function useTeamWorkflowChoice(context: Context | null, disabled: boolean) {
  const [selection, setSelection] = useState<{
    scope: string;
    order: TeamWorkflowStart | null;
  } | null>(null);
  const scope = JSON.stringify(context);
  const current = selection?.scope === scope ? selection : null;
  const canWrite = useEnvironmentScope(context?.environmentId ?? null, AuthSourceControlWriteScope);
  if (selection && (!current || !canWrite)) setSelection(null);
  if (!context || !canWrite) return { control: null, order: undefined, incomplete: false };
  return {
    control: (
      <Choice
        key={scope}
        context={context}
        disabled={disabled}
        selected={current?.order}
        choose={(order) => setSelection(order === undefined ? null : { scope, order })}
      />
    ),
    order: current?.order ?? undefined,
    incomplete: current?.order === null,
  };
}

type PickOrder = (order: TeamWorkflowStart | null | undefined) => void;
function Choice({
  context,
  disabled,
  selected,
  choose,
}: {
  context: Context;
  disabled: boolean;
  selected: TeamWorkflowStart | null | undefined;
  choose: PickOrder;
}) {
  const { language, t } = useTranslation();
  const zh = language === "zh";
  const { allowed, call } = useWorkflowStudio(context.environmentId);
  const [entries, setEntries] = useState<readonly WorkflowStudioEntry[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const [target, setTarget] = useState<WorkflowStudioEntry | null>(null);
  if (!allowed) return null;
  const load = async () => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    choose(null);
    await call({ action: "catalog" })
      .then((catalog) => {
        setEntries(
          (catalog.entries ?? []).filter((e) => e.projectId === context.projectId && e.fingerprint),
        );
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : t("Could not start the workflow."));
      })
      .finally(() => {
        lock.current = false;
        setPending(false);
      });
  };
  if (selected === undefined)
    return (
      <div>
        <Button
          type="button"
          size="sm-touch"
          variant="outline"
          disabled={disabled}
          onClick={() => void load()}
        >
          {zh ? "指定项目工作流" : "Choose project workflow"}
        </Button>
      </div>
    );
  return (
    <fieldset
      disabled={disabled || pending}
      className="grid min-w-0 gap-2 border-s-2 ps-3 text-sm text-foreground wrap-anywhere"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span>{zh ? "本次工作流" : "Workflow for this task"}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm-touch"
          onClick={() => {
            setTarget(null);
            choose(undefined);
          }}
        >
          {t("Remove")}
        </Button>
      </div>
      {pending ? (
        <p role="status">{t("Loading…")}</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : selected ? (
        <p>
          {selected.name} v{selected.version} ·{" "}
          {selected.mode === "publish"
            ? zh
              ? "合入、推送并发布源码和 npm 包"
              : "Merge, push and publish source and npm"
            : selected.mode === "validate"
              ? zh
                ? "仅验证，不合入或发布"
                : "Validate only, no merge or release"
              : zh
                ? "按已确认参数执行一次"
                : "Run once with the approved inputs"}
        </p>
      ) : !entries.length ? (
        <p>
          {zh
            ? "没有已信任的项目工作流。移除此选项可按普通任务派发。"
            : "No trusted project workflows. Remove this option to dispatch a regular task."}
        </p>
      ) : (
        <>
          <select
            aria-label={zh ? "项目工作流" : "Project workflow"}
            className="h-11 min-w-0 max-w-full truncate rounded-md border bg-background px-2 sm:h-9"
            value={target?.fingerprint ? entries.indexOf(target) : ""}
            onChange={(e) =>
              setTarget(e.target.value ? (entries[Number(e.target.value)] ?? null) : null)
            }
          >
            <option value="">{zh ? "选择要执行的流程" : "Select a workflow"}</option>
            {entries.map((item, index) => (
              <option key={`${item.name}:${item.version}`} value={index}>
                {item.name} v{item.version}
              </option>
            ))}
          </select>
          {target && (
            <OrderInputs
              key={`${target.name}:${target.version}`}
              entry={target}
              context={context}
              choose={choose}
            />
          )}
        </>
      )}
      {!pending && !error && (target || selected) && (
        <p className="text-xs text-muted-foreground">
          {zh
            ? "确认派单后，负责人将启动一次该流程。流程独立计费，不占团队调用次数。"
            : "On dispatch, the lead will start this workflow once. Its calls and costs are separate."}
        </p>
      )}
    </fieldset>
  );
}
