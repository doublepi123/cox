import { ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { taskSelect } from "./AgentOptions";
import { proposeDeliveries, type Delivery } from "./teamConversation";
import { StoreReference } from "./HandoffControls";
import type { Proposal } from "./teamConversationDispatch";

export function TeamConversationProposal({
  proposal,
  update,
  disabled,
}: {
  proposal: Proposal;
  update: (proposal: Proposal) => void;
  disabled: boolean;
}) {
  const zh = useTranslation().language === "zh";
  const { items, kind, sequential, acceptance } = proposal;
  const delivery = kind === "deliver";
  const first = items[0];
  const split =
    delivery && items.length === 1 && first ? proposeDeliveries(first.body, true) : null;
  const patch = (id: string, change: Partial<Delivery>) =>
    update({
      ...proposal,
      items: items.map((item) => (item.id === id ? { ...item, ...change } : item)),
    });
  return (
    <fieldset className="grid min-w-0 gap-3" disabled={disabled}>
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          {delivery
            ? zh
              ? `确认 ${items.length} 项任务`
              : `Review tasks (${items.length})`
            : kind === "consult"
              ? zh
                ? "仅咨询，不创建任务"
                : "Advice only · No task"
              : zh
                ? "继续已有任务"
                : "Continue existing task"}
        </strong>
        {delivery && items.length > 1 && (
          <select
            className={taskSelect}
            aria-label={zh ? "任务顺序" : "Task order"}
            value={sequential ? "ordered" : "independent"}
            onChange={(e) => update({ ...proposal, sequential: e.target.value === "ordered" })}
          >
            <option value="independent">{zh ? "相互独立" : "Independent"}</option>
            <option value="ordered">{zh ? "按顺序" : "In order"}</option>
          </select>
        )}
        {delivery && items.length > 1 && first && (
          <Button
            variant="outline"
            size="sm-touch"
            onClick={() =>
              update({
                ...proposal,
                sequential: false,
                items: [{ ...first, body: items.map((item) => item.body).join("\n") }],
              })
            }
          >
            {zh ? "合为一件" : "Merge into one"}
          </Button>
        )}
        {split && split.items.length > 1 && (
          <Button
            variant="outline"
            size="sm-touch"
            onClick={() =>
              update({
                ...proposal,
                sequential: split.sequential,
                items: split.items.map((item) => ({ ...item, id: randomUUID() })),
              })
            }
          >
            {zh ? `拆成 ${split.items.length} 件` : `Split into ${split.items.length}`}
          </Button>
        )}
      </div>
      {items.length > 1 && (
        <p className="text-xs text-muted-foreground">
          {sequential
            ? zh
              ? "创建一份计划并设置依赖。只启动第一项，其余等前项完成后手动启动。"
              : "Creates a plan with dependencies. Only the first task starts; start each next task manually after its predecessor is done."
            : zh
              ? "每项单独交付，可同时运行。属于同一交付的步骤请合并。"
              : "Tasks can run concurrently. Keep steps for a single delivery together."}
        </p>
      )}
      {items.map((item, index) => (
        <div key={item.id} className="grid min-w-0 gap-2">
          {delivery && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="me-1 text-xs tabular-nums">{index + 1}.</span>
              <div className="min-w-32 flex-1">
                <Input
                  value={item.title}
                  maxLength={240}
                  aria-label={`${zh ? "任务标题" : "Task title"} ${index + 1}`}
                  onChange={(e) => patch(item.id, { title: e.target.value })}
                />
              </div>
              <select
                className={taskSelect}
                aria-label={`${zh ? "优先级" : "Priority"} ${index + 1}`}
                value={item.priority}
                onChange={(e) => {
                  const priority = e.target.value;
                  if (priority === "high" || priority === "normal" || priority === "low")
                    patch(item.id, { priority });
                }}
              >
                <option value="high">{zh ? "高" : "High"}</option>
                <option value="normal">{zh ? "普通" : "Normal"}</option>
                <option value="low">{zh ? "低" : "Low"}</option>
              </select>
              {index > 0 && (
                <Button
                  size="sm-touch"
                  variant="ghost"
                  aria-label={zh ? "上移" : "Move up"}
                  onClick={() => {
                    const reordered = items.filter((row) => row.id !== item.id);
                    reordered.splice(index - 1, 0, item);
                    update({ ...proposal, items: reordered });
                  }}
                >
                  <ArrowUpIcon className="size-4" />
                </Button>
              )}
              {items.length > 1 && (
                <Button
                  size="sm-touch"
                  variant="ghost"
                  aria-label={zh ? "移除" : "Remove"}
                  onClick={() =>
                    update({ ...proposal, items: items.filter((row) => row.id !== item.id) })
                  }
                >
                  <Trash2Icon className="size-4" />
                </Button>
              )}
            </div>
          )}
          {kind === "follow" && <strong className="wrap-anywhere">{item.title}</strong>}
          <Textarea
            scrollable
            rows={2}
            value={item.body}
            maxLength={16000}
            aria-label={`${zh ? "发送内容" : "Message"} ${index + 1}`}
            placeholder={
              zh ? "说明具体要求与验收标准" : "Describe the request and acceptance criteria"
            }
            onChange={(e) => patch(item.id, { body: e.target.value })}
          />
        </div>
      ))}
      {delivery && (
        <div className="flex flex-wrap items-center gap-x-4">
          <Button
            size="sm-touch"
            variant="outline"
            onClick={() =>
              update({
                ...proposal,
                items: [...items, { id: randomUUID(), title: "", body: "", priority: "normal" }],
              })
            }
          >
            <PlusIcon className="size-4" />
            {zh ? "添加任务" : "Add task"}
          </Button>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={acceptance}
              onChange={(e) => update({ ...proposal, acceptance: e.target.checked })}
            />
            {zh ? "需要我验收" : "Require my review"}
          </label>
        </div>
      )}
      {proposal.reference && (
        <label className="grid min-w-0 gap-1">
          {proposal.storeReference
            ? zh
              ? "写入每项任务的引用"
              : "Reference saved in each task"
            : zh
              ? "仅供运行参考的历史（不会保存到任务正文）"
              : "Run context only · Not saved in task descriptions"}
          <Textarea
            scrollable
            rows={3}
            value={proposal.reference}
            onChange={(e) => update({ ...proposal, reference: e.target.value })}
          />
        </label>
      )}
      {delivery && proposal.reference && (
        <StoreReference
          checked={!!proposal.storeReference}
          onChange={(storeReference) => update({ ...proposal, storeReference })}
        />
      )}
    </fieldset>
  );
}
