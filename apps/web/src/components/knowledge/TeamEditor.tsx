import type { EnvironmentId, TeamProfile } from "@t3tools/contracts";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { useAgentOptions } from "./AgentDirectory";
import { taskSelect } from "./AgentOptions";
import {
  copy,
  newTeamDraft,
  teamQueueDefaults,
  type TeamGroup,
  type TeamScope,
} from "./TeamManagerData";
import { TeamReadiness } from "./TeamReadiness";

const field = "grid min-w-0 gap-1.5 text-sm font-medium";

type EditorProps = {
  readonly environmentId?: EnvironmentId | undefined;
  readonly initial: TeamProfile | null;
  readonly initialScope: TeamScope;
  readonly groups: readonly TeamGroup[];
  readonly roster?: ReturnType<typeof useAgentOptions> | undefined;
  readonly workflowsEnabled?: boolean | undefined;
  readonly recheck?: (() => void) | undefined;
  readonly saving: boolean;
  readonly close: () => void;
  readonly save: (team: TeamProfile, scope: TeamScope) => Promise<void>;
};

export function TeamEditor({
  environmentId,
  initial,
  initialScope,
  groups,
  roster,
  workflowsEnabled = true,
  recheck,
  saving,
  close,
  save,
}: EditorProps) {
  const { t, language } = useTranslation();
  const [scope, setScope] = useState(initialScope);
  const initialGroup = groups.find((group) => group.scope === initialScope) ?? groups[0];
  const [draft, setDraft] = useState<TeamProfile>(() =>
    initialGroup
      ? (initial ?? newTeamDraft(initialGroup))
      : newTeamDraft({
          scope: initialScope,
          label: initialScope,
          roles: [],
          availableRoles: [],
          teams: [],
          canWrite: false,
        }),
  );
  const [costEnabled, setCostEnabled] = useState(initial?.maxCostUsd !== undefined);
  const [cost, setCost] = useState(initial?.maxCostUsd?.toString() ?? "20");
  const [error, setError] = useState("");
  const group = groups.find((item) => item.scope === scope);
  const roles = group?.availableRoles ?? [];
  const say = (zh: string, en: string) => copy(language, zh, en);
  const patch = (change: Partial<TeamProfile>) =>
    setDraft((current) => ({ ...current, ...change }));
  const roleFor = (id: string) => roles.find((role) => role.id === id);
  const minimumSteps = draft.members.length + (draft.leadId ? 2 : 0);
  const duplicateMembers =
    new Set(draft.members.map((member) => member.roleId)).size !== draft.members.length;
  const missingRole =
    draft.members.some((member) => !roleFor(member.roleId)) ||
    (draft.leadId !== null && !roleFor(draft.leadId));
  const numericCost = Number(cost);
  const { maxActiveTasks, workerLimit } = { ...teamQueueDefaults, ...draft };
  const invalid = (() => {
    if (!group?.canWrite || (!initial && group.teams.length >= 32))
      return say(
        "此范围不可写或团队数量已达上限。",
        "This scope is read-only or has reached the team limit.",
      );
    if (draft.strategy === "adaptive" && !draft.leadId)
      return say("智能调度需要指定负责人。", "An adaptive team needs a lead.");
    if (draft.members.length < 1 || draft.members.length > 8)
      return say("团队需要 1 至 8 位成员。", "Use between 1 and 8 members.");
    if (duplicateMembers)
      return say("每位成员只能在团队中出现一次。", "Choose each member only once.");
    if (draft.leadId && draft.members.some((member) => member.roleId === draft.leadId))
      return say("负责人不能重复加入成员列表。", "The lead must stay separate from members.");
    if (missingRole)
      return say(
        "团队包含此范围不可用的成员。",
        "The team includes a member unavailable in this scope.",
      );
    if (!Number.isInteger(draft.parallelism) || draft.parallelism < 1 || draft.parallelism > 8)
      return say("并行数须为 1 至 8 的整数。", "Parallelism must be a whole number from 1 to 8.");
    if (!Number.isInteger(maxActiveTasks) || maxActiveTasks < 1 || maxActiveTasks > 8)
      return say(
        "同时处理的任务数须为 1 至 8 的整数。",
        "Active tasks must be a whole number from 1 to 8.",
      );
    if (!Number.isInteger(workerLimit) || workerLimit < 1 || workerLimit > 16)
      return say(
        "全队并发数须为 1 至 16 的整数。",
        "Team workers must be a whole number from 1 to 16.",
      );
    if (!Number.isInteger(draft.maxSteps) || draft.maxSteps < 1 || draft.maxSteps > 24)
      return say(
        "最大步数须为 1 至 24 的整数。",
        "Maximum steps must be a whole number from 1 to 24.",
      );
    if (draft.maxSteps < minimumSteps)
      return say(
        `至少需要 ${minimumSteps} 步才能完成分工。`,
        `Use at least ${minimumSteps} steps to cover members and lead handoffs.`,
      );
    if (costEnabled && (!Number.isFinite(numericCost) || numericCost < 0.01 || numericCost > 1000))
      return say("费用上限须为 0.01 至 1000 美元。", "Set a cost limit from $0.01 to $1,000.");
    return "";
  })();
  const valid = Boolean(draft.name.trim()) && !invalid;
  const changeScope = (nextScope: TeamScope) => {
    const next = groups.find((item) => item.scope === nextScope);
    if (!next || !next.canWrite || next.teams.length >= 32 || !next.availableRoles.length) return;
    setScope(nextScope);
    setDraft(newTeamDraft(next));
  };
  const changeLead = (leadId: string | null) => {
    let members = draft.members.filter((member) => member.roleId !== leadId);
    if (!members.length) {
      const replacement = roles.find((role) => role.id !== leadId);
      if (replacement) members = [{ roleId: replacement.id, assignment: "", required: true }];
    }
    patch({
      leadId,
      members,
      maxSteps: Math.max(draft.maxSteps, members.length + (leadId ? 2 : 0)),
    });
  };
  const changeStrategy = (strategy: TeamProfile["strategy"]) => {
    if (strategy === "adaptive" && !draft.leadId) {
      const lead =
        roles.find((role) => !draft.members.some((member) => member.roleId === role.id)) ??
        roles[0];
      if (lead) {
        let members = draft.members.filter((member) => member.roleId !== lead.id);
        if (!members.length) {
          const replacement = roles.find((role) => role.id !== lead.id);
          if (replacement) members = [{ roleId: replacement.id, assignment: "", required: true }];
        }
        patch({
          strategy,
          leadId: lead.id,
          members,
          maxSteps: Math.max(draft.maxSteps, 16, members.length + 2),
        });
        return;
      }
    }
    patch({ strategy, ...(strategy === "sequence" ? { parallelism: 1 } : {}) });
  };
  const addMember = () => {
    const role = roles.find(
      (item) =>
        item.id !== draft.leadId && !draft.members.some((member) => member.roleId === item.id),
    );
    if (!role || draft.members.length >= 8) return;
    const members = [...draft.members, { roleId: role.id, assignment: "", required: true }];
    patch({ members, maxSteps: Math.max(draft.maxSteps, members.length + (draft.leadId ? 2 : 0)) });
  };
  const moveMember = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= draft.members.length) return;
    const members = [...draft.members];
    const [member] = members.splice(index, 1);
    if (!member) return;
    members.splice(target, 0, member);
    patch({ members });
  };
  const submit = async () => {
    if (!valid || saving) return;
    setError("");
    const { maxCostUsd: _previousCost, ...base } = draft;
    const team: TeamProfile = {
      ...base,
      name: draft.name.trim(),
      ...(costEnabled ? { maxCostUsd: numericCost } : {}),
    };
    try {
      await save(team, scope);
      close();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : say("无法保存团队。", "Could not save the team."),
      );
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && close()}>
      <DialogPopup width="3xl" clipped showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            {initial ? say("编辑团队", "Edit team") : say("新建团队", "New team")}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={saving} className="grid min-w-0 gap-5">
            <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[1fr_auto]">
              <label className={field}>
                {t("Name")}
                <Input
                  value={draft.name}
                  maxLength={60}
                  required
                  onChange={(event) => patch({ name: event.target.value })}
                />
              </label>
              <div className="grid min-w-0 gap-1.5 text-sm font-medium">
                {t("Scope")}
                <ToggleGroup
                  aria-label={t("Scope")}
                  value={[scope]}
                  disabled={saving || initial !== null || groups.length === 1}
                  onValueChange={([value]) => changeScope(value as TeamScope)}
                >
                  {groups.map((item) => (
                    <Toggle
                      key={item.scope}
                      value={item.scope}
                      disabled={
                        !initial &&
                        (!item.canWrite || item.teams.length >= 32 || !item.availableRoles.length)
                      }
                    >
                      {item.label}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            </div>
            <label className={field}>
              {say("团队说明", "Description")}
              <Textarea
                rows={2}
                value={draft.description}
                maxLength={500}
                onChange={(event) => patch({ description: event.target.value })}
              />
            </label>
            {roster && environmentId && (
              <TeamReadiness
                environmentId={environmentId}
                team={draft}
                roles={roles}
                roster={roster}
                workflowsEnabled={workflowsEnabled}
                canWrite={group?.canWrite ?? false}
                recheck={recheck}
                showSaveNote
              />
            )}
            <div className="grid min-w-0 gap-3 rounded-xl border bg-muted/20 p-3 sm:p-4">
              <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                <label className={field}>
                  {say("协作方式", "Strategy")}
                  <select
                    className={taskSelect}
                    value={draft.strategy}
                    onChange={(event) =>
                      changeStrategy(event.target.value as TeamProfile["strategy"])
                    }
                  >
                    <option value="adaptive">
                      {say("智能调度", "Adaptive · lead coordinates")}
                    </option>
                    <option value="parallel">{say("并行执行", "Parallel · work together")}</option>
                    <option value="sequence">
                      {say("依次交接", "Sequence · ordered handoffs")}
                    </option>
                  </select>
                </label>
                <label className={field}>
                  {say("负责人", "Lead (separate from members)")}
                  <select
                    className={taskSelect}
                    value={draft.leadId ?? ""}
                    onChange={(event) => changeLead(event.target.value || null)}
                  >
                    <option value="">{say("不设负责人", "No lead")}</option>
                    {roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {draft.strategy === "adaptive"
                  ? say(
                      "负责人按需拆分任务，同一岗位可以分头处理。规划和汇总各占一步。",
                      "The lead coordinates and verifies; step limits include two lead handoffs.",
                    )
                  : draft.strategy === "parallel"
                    ? say(
                        "可并行调研和独立工作树上的修改。写入同一目录时依次执行，最终统一验收。",
                        "Research and isolated edits can overlap. Shared edits run one at a time, followed by verification.",
                      )
                    : say(
                        "成员按列表顺序交接，可用箭头调整顺序。",
                        "Members hand off in list order; use the arrows to reorder them.",
                      )}
              </p>
            </div>
            <section
              className="grid min-w-0 gap-3"
              aria-label={say("成员与分工", "Members and assignments")}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">
                  {say("成员与分工", "Members and assignments")}
                </h3>
                <Button
                  size="sm-touch"
                  variant="outline"
                  disabled={
                    draft.members.length >= 8 ||
                    !roles.some(
                      (role) =>
                        role.id !== draft.leadId &&
                        !draft.members.some((member) => member.roleId === role.id),
                    )
                  }
                  onClick={addMember}
                >
                  <PlusIcon /> {say("添加成员", "Add member")}
                </Button>
              </div>
              <ol className="grid min-w-0 gap-3">
                {draft.members.map((member, index) => (
                  <li
                    key={member.roleId}
                    className="grid min-w-0 gap-2 rounded-xl border bg-card p-3"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="w-5 text-xs text-muted-foreground tabular-nums">
                        {index + 1}.
                      </span>
                      <select
                        aria-label={say(`第 ${index + 1} 位成员`, `Member ${index + 1}`)}
                        className={`${taskSelect} min-w-40 flex-1`}
                        value={member.roleId}
                        onChange={(event) => {
                          const members = draft.members.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, roleId: event.target.value } : item,
                          );
                          patch({ members });
                        }}
                      >
                        {!roleFor(member.roleId) && (
                          <option value={member.roleId}>
                            {say("不可用成员", "Unavailable member")}
                          </option>
                        )}
                        {roles.map((role) => (
                          <option
                            key={role.id}
                            value={role.id}
                            disabled={
                              role.id === draft.leadId ||
                              draft.members.some(
                                (other, otherIndex) =>
                                  otherIndex !== index && other.roleId === role.id,
                              )
                            }
                          >
                            {role.name}
                          </option>
                        ))}
                      </select>
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Checkbox
                          aria-label={say(
                            `第 ${index + 1} 位成员必需`,
                            `Required member ${index + 1}`,
                          )}
                          checked={member.required}
                          onCheckedChange={(required) => {
                            const members = draft.members.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, required } : item,
                            );
                            patch({ members });
                          }}
                        />
                        {say("必需", "Required")}
                      </label>
                      <div className="flex items-center gap-0.5">
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={say(
                            `上移第 ${index + 1} 位成员`,
                            `Move member ${index + 1} up`,
                          )}
                          disabled={index === 0}
                          onClick={() => moveMember(index, -1)}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={say(
                            `下移第 ${index + 1} 位成员`,
                            `Move member ${index + 1} down`,
                          )}
                          disabled={index === draft.members.length - 1}
                          onClick={() => moveMember(index, 1)}
                        >
                          <ArrowDownIcon />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost-destructive"
                          aria-label={say(
                            `移除第 ${index + 1} 位成员`,
                            `Remove member ${index + 1}`,
                          )}
                          disabled={draft.members.length === 1}
                          onClick={() => {
                            const members = draft.members.filter(
                              (_, itemIndex) => itemIndex !== index,
                            );
                            patch({ members });
                          }}
                        >
                          <Trash2Icon />
                        </Button>
                      </div>
                    </div>
                    <Textarea
                      aria-label={say(
                        `第 ${index + 1} 位成员分工`,
                        `Assignment for member ${index + 1}`,
                      )}
                      rows={2}
                      value={member.assignment}
                      maxLength={4000}
                      placeholder={say(
                        "说明这位成员要交付什么",
                        "Describe this member's deliverable",
                      )}
                      onChange={(event) => {
                        const members = draft.members.map((item, itemIndex) =>
                          itemIndex === index ? { ...item, assignment: event.target.value } : item,
                        );
                        patch({ members });
                      }}
                    />
                  </li>
                ))}
              </ol>
            </section>
            <section
              className="grid min-w-0 gap-3 rounded-xl border bg-muted/20 p-3 sm:p-4"
              aria-label={say("高级设置与限制", "Advanced settings & limits")}
            >
              <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                <SlidersHorizontalIcon className="size-4" />
                <h3>{say("高级设置与限制", "Advanced settings & limits")}</h3>
              </div>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {say(
                  "这些限制不会改变成员的模型或权限；日常分工优先使用上面的成员设置。",
                  "These limits do not change role models or permissions. Use the assignments above for day-to-day setup.",
                )}
              </p>
              <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                <label className={field}>
                  {say("同时处理的任务（1–8）", "Active tasks (1–8)")}
                  <Input
                    type="number"
                    min={1}
                    max={8}
                    step={1}
                    value={Number.isFinite(maxActiveTasks) ? maxActiveTasks : ""}
                    onChange={(event) => patch({ maxActiveTasks: event.target.valueAsNumber })}
                  />
                </label>
                <label className={field}>
                  {say("全队并发数（1–16）", "Team workers (1–16)")}
                  <Input
                    type="number"
                    min={1}
                    max={16}
                    step={1}
                    value={Number.isFinite(workerLimit) ? workerLimit : ""}
                    onChange={(event) => patch({ workerLimit: event.target.valueAsNumber })}
                  />
                </label>
                <label className={field}>
                  {say("单任务并行数（1–8）", "Parallelism (1–8)")}
                  <Input
                    type="number"
                    min={1}
                    max={8}
                    step={1}
                    disabled={draft.strategy === "sequence"}
                    value={Number.isFinite(draft.parallelism) ? draft.parallelism : ""}
                    onChange={(event) => patch({ parallelism: event.target.valueAsNumber })}
                  />
                </label>
                <p className="text-xs text-muted-foreground wrap-anywhere sm:col-span-3">
                  {say(
                    "任务和工作流共用全队名额，满员后排队。单任务并行数只限制该任务内同时工作的岗位数。",
                    "Tasks and workflows share team capacity and queue when full. Parallelism limits workers within one task.",
                  )}
                </p>
              </div>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <label className={field}>
                  {say(`最大步数（至少 ${minimumSteps}）`, `Max steps (minimum ${minimumSteps})`)}
                  <Input
                    type="number"
                    min={minimumSteps}
                    max={24}
                    step={1}
                    value={Number.isFinite(draft.maxSteps) ? draft.maxSteps : ""}
                    onChange={(event) => patch({ maxSteps: event.target.valueAsNumber })}
                  />
                </label>
                <div className={field}>
                  <label className="flex items-center gap-2">
                    <Checkbox
                      aria-label={say("启用费用上限", "Limit cost")}
                      checked={costEnabled}
                      onCheckedChange={setCostEnabled}
                    />
                    {say("费用上限（美元）", "Cost limit (USD)")}
                  </label>
                  <Input
                    aria-label={say("费用上限金额", "Cost limit amount")}
                    type="number"
                    min={0.01}
                    max={1000}
                    step={0.01}
                    disabled={!costEnabled}
                    value={cost}
                    onChange={(event) => setCost(event.target.value)}
                  />
                </div>
              </div>
              <div className="grid min-w-0 gap-3 rounded-xl border bg-muted/20 p-3 sm:p-4">
                <label className="flex min-w-0 items-start gap-3 text-sm font-medium">
                  <Switch
                    aria-label={say("允许原生并行", "Allow native parallel")}
                    checked={draft.nativeParallel}
                    onCheckedChange={(nativeParallel) => patch({ nativeParallel })}
                  />
                  <span className="grid min-w-0 gap-1">
                    {say("允许原生并行", "Allow native parallel")}
                    <span className="text-xs font-normal text-muted-foreground wrap-anywhere">
                      {say(
                        "允许只读步骤请求执行器的子代理。团队并行数只约束 Cox 直接派发的工作，不限制执行器内部调用。设置费用上限后不再请求子代理。",
                        "Read-only steps may request native helpers. The concurrency limit covers Cox workers, not provider internals. Cost limits disable these requests.",
                      )}
                    </span>
                  </span>
                </label>
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Switch
                    aria-label={say("设为默认团队", "Default team")}
                    checked={draft.isDefault}
                    onCheckedChange={(isDefault) => patch({ isDefault })}
                  />
                  {say("设为当前范围的默认团队", "Make this the default team in its scope")}
                </label>
              </div>
            </section>
          </fieldset>
        </DialogPanel>
        {(invalid || error) && (
          <p
            role="alert"
            className="max-h-24 overflow-auto px-6 pb-3 text-sm text-destructive-foreground wrap-anywhere"
          >
            {invalid || error}
          </p>
        )}
        <DialogFooter>
          <div className="grid grid-cols-2 gap-2">
            <Button size="touch" variant="outline" disabled={saving} onClick={close}>
              {t("Cancel")}
            </Button>
            <Button size="touch" disabled={saving || !valid} onClick={() => void submit()}>
              {saving ? t("Saving…") : t("Save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
