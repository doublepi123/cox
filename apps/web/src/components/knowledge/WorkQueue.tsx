import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, KnowledgeEntry, ProjectId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  ListFilterIcon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { TaskStatus } from "./taskFilters";
import type { TaskDelivery as Delivery } from "./useTaskDelivery";
import type { TodoBoardColumnId } from "./todoBoard.logic";

const order = ["attention", "active", "waiting", "finished"] as const;
const groups = {
  actionRequired: "attention",
  review: "attention",
  running: "active",
  queued: "active",
  blocked: "waiting",
  ready: "waiting",
  completed: "finished",
} as const satisfies Record<TaskStatus, (typeof order)[number]>;

export function deliveryColumn(status: TaskStatus): TodoBoardColumnId {
  return ({ attention: "needsYou", active: "running", waiting: "todo", finished: "done" } as const)[
    groups[status]
  ];
}

export function WorkQueue<T>({
  rows,
  render,
  expanded,
  recap,
}: {
  readonly rows: readonly (T & { readonly delivery: Delivery })[];
  readonly render: (row: T & { readonly delivery: Delivery }) => ReactNode;
  readonly expanded: boolean;
  readonly recap?: ReactNode;
}) {
  const { t, language } = useTranslation();
  const [history, setHistory] = useState(false);
  const zh = language === "zh";
  const labels = {
    attention: zh ? "等我处理" : "Needs my attention",
    active: zh ? "团队在做" : "In progress & queued",
    waiting: zh ? "待安排" : "To schedule",
    finished: zh ? "最近结束" : "Recently finished",
  };
  const sections = order
    .map((group) => ({ group, items: rows.filter((row) => groups[row.delivery.status] === group) }))
    .filter(({ items }) => items.length);
  return (
    <div aria-label={t("Tasks")} role="region" className="space-y-3 pb-3">
      {sections.map(({ group, items }, index) => {
        const collapsible = group === "finished" && !expanded;
        const heading = (
          <>
            {labels[group]}
            <span className="text-xs font-normal tabular-nums">{items.length}</span>
          </>
        );
        return (
          <section key={group}>
            <div className="flex min-w-0 items-center justify-between">
              {collapsible ? (
                <Button
                  size="sm-touch"
                  variant="ghost-muted"
                  aria-expanded={history}
                  onClick={() => setHistory(!history)}
                >
                  <ChevronRightIcon className={cn(history && "rotate-90")} />
                  {heading}
                </Button>
              ) : (
                <h2 className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-sm font-semibold text-muted-foreground">
                  {heading}
                </h2>
              )}
              {index === 0 && recap}
            </div>
            {(!collapsible || history) && <ul className="space-y-1">{items.map(render)}</ul>}
          </section>
        );
      })}
    </div>
  );
}

export function QueueIcon({ status }: { readonly status: TaskStatus }) {
  const Icon = {
    attention: CircleAlertIcon,
    active: CircleDotIcon,
    waiting: CircleDashedIcon,
    finished: CircleCheckIcon,
  }[groups[status]];
  return (
    <Icon
      aria-hidden
      className={cn(
        "mt-1 size-4 shrink-0 text-muted-foreground",
        groups[status] === "attention" && "text-warning-foreground",
        groups[status] === "active" && "text-info-foreground",
        status === "completed" && "text-success-foreground",
      )}
    />
  );
}

export function QueueTools({
  search,
  primary,
  filters,
  filtered,
  onClear,
}: {
  readonly search: ReactNode;
  readonly primary: ReactNode;
  readonly filters: ReactNode;
  readonly filtered: boolean;
  readonly onClear: () => void;
}) {
  const zh = useTranslation().language === "zh";
  const [expanded, setExpanded] = useState(false);
  const label = zh ? "筛选与视图" : "Filters and view";
  return (
    <div className="max-h-[55%] shrink-0 overflow-y-auto py-1">
      <div className="flex min-w-0 items-center gap-1">
        <div className="flex min-w-0 flex-1 items-center gap-1">{search}</div>
        <Button
          size="icon-xl"
          variant={expanded || filtered ? "secondary" : "ghost-muted"}
          aria-label={label}
          aria-expanded={expanded}
          title={label}
          onClick={() => setExpanded(!expanded)}
        >
          <ListFilterIcon />
        </Button>
        {primary}
      </div>
      {filtered && (
        <Button variant="ghost" size="sm-touch" onClick={onClear}>
          {zh ? "已筛选 · 清除条件" : "Filtered · Clear filters"}
        </Button>
      )}
      {expanded && <div className="flex flex-wrap items-center gap-2 px-1 py-2">{filters}</div>}
    </div>
  );
}

export function FirstTeam({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId;
}) {
  const navigate = useNavigate();
  const zh = useTranslation().language === "zh";
  const open = (template: boolean) =>
    void navigate({
      to: "/tasks",
      search: { env: environmentId, project: projectId, tab: "teams", template },
    });
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-10 text-center">
      <UsersRoundIcon className="size-6 text-muted-foreground" />
      <h2 className="text-lg font-semibold">{zh ? "组建第一支团队" : "Set up your first team"}</h2>
      <p className="text-sm text-muted-foreground">
        {zh
          ? "负责人安排开发、测试与复核。先检查岗位和权限，确认交办后才开始工作。"
          : "A lead coordinates development, testing and review. Check roles and permissions first. Nothing runs until you confirm."}
      </p>
      <Button size="touch" onClick={() => open(true)}>
        {zh ? "用研发模板开始" : "Use the development template"}
      </Button>
      <Button variant="ghost-muted" size="sm-touch" onClick={() => open(false)}>
        {zh ? "自行组建" : "Build your own"}
      </Button>
    </div>
  );
}

export function QueueRecap({
  scope,
  rows,
}: {
  readonly scope: string;
  readonly rows: readonly { readonly todo: KnowledgeEntry; readonly delivery: Delivery }[];
}) {
  const zh = useTranslation().language === "zh";
  const key = `cox.tasks.seen.${scope}`;
  const [previous] = useState(() => readLocalStorageValue(key, 0, Schema.Number));
  const [dismissed, setDismissed] = useState(false);
  let last = previous;
  let deliveries = 0;
  let decisions = 0;
  let updates = 0;
  for (const { todo, delivery } of rows) {
    const { task } = todo;
    const timestamps = [
      todo.updatedAt,
      task?.submittedAt,
      task?.notes?.at(-1)?.at,
      task?.history?.at(-1)?.at,
      task?.runs?.at(-1)?.at,
      task?.executions?.at(-1)?.at,
      delivery.changedAt,
    ];
    const at = Math.max(0, ...timestamps.map((time) => (time && Date.parse(time)) || 0));
    if (at <= previous) continue;
    last = Math.max(last, at);
    if (delivery.status === "review") deliveries++;
    else if (delivery.status === "actionRequired") decisions++;
    else updates++;
  }
  useEffect(() => {
    if (last > previous)
      writeLocalStorageValue(key, (seen) => Math.max(seen, last), 0, Schema.Number);
  }, [key, last, previous]);
  if (!previous || last <= previous || dismissed) return null;
  const changes = [
    deliveries && (zh ? `${deliveries} 项待验收` : `${deliveries} to review`),
    decisions && (zh ? `${decisions} 项待处理` : `${decisions} need attention`),
    updates && (zh ? `${updates} 项更新` : `${updates} updated`),
  ].filter(Boolean);
  return (
    <div className="flex min-w-0 items-center gap-1 text-end text-xs text-muted-foreground wrap-anywhere">
      <span>
        {zh ? "上次查看后：" : "Since your last visit: "}
        {changes.join(" · ")}
      </span>
      <Button
        size="icon-xl"
        variant="ghost-muted"
        aria-label={zh ? "知道了" : "Dismiss"}
        onClick={() => setDismissed(true)}
      >
        <XIcon />
      </Button>
    </div>
  );
}
