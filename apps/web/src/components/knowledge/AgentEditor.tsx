import type { TaskRole } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { resolveCompatibleRuntimeMode, runtimeModeConfig } from "../chat/runtimeModeConfig";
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
import { Textarea } from "../ui/textarea";
import type { AgentGroup, useAgentOptions } from "./AgentDirectory";

export const taskSelect =
  "h-9 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";
const field = "grid min-w-0 gap-1 text-sm";
const grid = "grid min-w-0 gap-3 sm:grid-cols-2";

export function canAddAgent(group: AgentGroup) {
  return group.canWrite && group.roles.length < 32;
}

export function AgentEditor({
  initial,
  initialScope,
  groups,
  roster,
  saving,
  close,
  save,
}: {
  initial: TaskRole | null;
  initialScope: AgentGroup["scope"];
  groups: readonly AgentGroup[];
  roster: ReturnType<typeof useAgentOptions>;
  saving: boolean;
  close: () => void;
  save: (role: TaskRole, scope: AgentGroup["scope"]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [role, set] = useState<TaskRole>(
    () =>
      initial ?? {
        id: randomUUID(),
        name: "",
        model: null,
        instructions: "",
        skills: [],
        worktree: false,
        runtimeMode: "approval-required",
        concurrency: 1,
        budget: null,
        shortcuts: [],
      },
  );
  const [scope, setScope] = useState(initialScope);
  const [error, setError] = useState("");
  const group = groups.find((g) => g.scope === scope);
  const { agents, skillsFor, modelsFor, preferred, defaultLabel } = roster;
  const patch = (change: Partial<TaskRole>) => set({ ...role, ...change });
  const model = role.model ?? preferred;
  const agent = agents.find((a) => a.instanceId === model?.instanceId);
  const modes = resolveCompatibleRuntimeMode(
    role.runtimeMode,
    agent?.snapshot.supportedRuntimeModes,
  ).modes;
  const models = agent ? modelsFor(agent.instanceId) : [];
  const skills = model ? skillsFor(model.instanceId).map((s) => s.name) : [];
  const skillNames = [...new Set([...role.skills, ...skills])];
  const issue = roster.issueFor(role);
  const name = role.name.trim();
  const duplicate = group?.roles.some(
    (r) => r.id !== role.id && r.name.trim().toLowerCase() === name.toLowerCase(),
  );
  const actionNames = new Set(role.shortcuts.map((a) => a.name.trim()));
  const valid =
    group?.canWrite &&
    (initial || canAddAgent(group)) &&
    name &&
    !duplicate &&
    role.concurrency >= 1 &&
    role.concurrency <= 8 &&
    Number.isInteger(role.concurrency) &&
    (role.budget === null ||
      (Number.isSafeInteger(role.budget) && role.budget > 0 && role.budget <= 1e9)) &&
    role.shortcuts.every((a) => a.name.trim() && a.text.trim()) &&
    actionNames.size === role.shortcuts.length;
  const submit = async () => {
    setError("");
    try {
      await save({ ...role, name }, scope);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not save changes."));
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogPopup width="xl" clipped showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{initial ? t("Edit Agent") : t("Add Agent")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={saving} className="grid min-w-0 gap-3">
            <div className={grid}>
              <label className={field}>
                {t("Name")}
                <Input
                  value={role.name}
                  maxLength={60}
                  required
                  aria-invalid={duplicate}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </label>
              <label className={field}>
                {t("Scope")}
                <select
                  className={taskSelect}
                  value={scope}
                  disabled={initial !== null || groups.length === 1}
                  onChange={(e) => {
                    const next = groups.find((g) => g.scope === e.target.value);
                    if (next && canAddAgent(next)) setScope(next.scope);
                  }}
                >
                  {groups.map((g) => (
                    <option key={g.scope} value={g.scope} disabled={!initial && !canAddAgent(g)}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {duplicate && (
              <p role="alert" className="text-sm text-destructive-foreground">
                {t("An Agent with this name already exists in this scope.")}
              </p>
            )}
            <label className={field}>
              {t("Role instructions")}
              <Textarea
                rows={3}
                value={role.instructions}
                maxLength={4000}
                onChange={(e) => patch({ instructions: e.target.value })}
              />
            </label>
            <div className={grid}>
              <label className={field}>
                {t("Provider")}
                <select
                  className={taskSelect}
                  value={role.model?.instanceId ?? ""}
                  onChange={(e) => {
                    const next = agents.find((a) => a.instanceId === e.target.value);
                    const first = next && modelsFor(next.instanceId)[0];
                    patch({
                      model:
                        next && first ? createModelSelection(next.instanceId, first.slug) : null,
                      skills: [],
                    });
                  }}
                >
                  <option value="">{defaultLabel}</option>
                  {role.model && !agent && (
                    <option disabled value={role.model.instanceId}>
                      {role.model.instanceId}
                    </option>
                  )}
                  {agents.map((a) => (
                    <option
                      disabled={!modelsFor(a.instanceId).length}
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
                    agent &&
                    patch({ model: createModelSelection(agent.instanceId, e.target.value) })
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
              <label className={field}>
                {t("Permissions")}
                <select
                  className={taskSelect}
                  value={role.runtimeMode}
                  onChange={(e) => {
                    const mode = modes.find((m) => m === e.target.value);
                    if (mode) patch({ runtimeMode: mode });
                  }}
                >
                  {!modes.includes(role.runtimeMode) && (
                    <option disabled value={role.runtimeMode}>
                      {role.runtimeMode}
                    </option>
                  )}
                  {modes.map((m) => (
                    <option key={m} value={m}>
                      {t(runtimeModeConfig[m].label)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={field}>
                {t("Workspace")}
                <select
                  className={taskSelect}
                  value={role.worktree ? "worktree" : "local"}
                  onChange={(e) => patch({ worktree: e.target.value === "worktree" })}
                >
                  <option value="local">{t("Current checkout")}</option>
                  <option value="worktree" disabled={!roster.git}>
                    {t("New worktree")}
                  </option>
                </select>
              </label>
              <label className={field}>
                {t("Concurrent requests")}
                <Input
                  type="number"
                  min={1}
                  max={8}
                  value={role.concurrency || ""}
                  onChange={(e) => patch({ concurrency: Number(e.target.value) })}
                />
              </label>
              <label className={field}>
                {t("Token reminder")}
                <Input
                  type="number"
                  placeholder={t("Off")}
                  min={1}
                  max={1e9}
                  value={role.budget ?? ""}
                  onChange={(e) =>
                    patch({ budget: e.target.value === "" ? null : Number(e.target.value) })
                  }
                />
              </label>
            </div>

            {skillNames.length > 0 && (
              <details className="min-w-0 text-sm">
                <summary className="cursor-pointer">
                  {t("Skills")} · {role.skills.length}/12
                </summary>
                <div className="max-h-36 overflow-auto">
                  {skillNames.map((name) => {
                    const selected = role.skills.includes(name);
                    return (
                      <label key={name} className="flex min-h-9 items-center gap-2 wrap-anywhere">
                        <Checkbox
                          checked={selected}
                          disabled={
                            saving || (!selected && (role.skills.length >= 12 || name.length > 512))
                          }
                          onCheckedChange={(checked) =>
                            patch({
                              skills: checked
                                ? [...role.skills, name]
                                : role.skills.filter((n) => n !== name),
                            })
                          }
                        />
                        {name}
                        {!skills.includes(name) && (
                          <span className="text-xs text-warning-foreground">
                            {t("Unavailable")}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </details>
            )}
            {role.shortcuts.map((a) => {
              const update = (next: typeof a) =>
                patch({ shortcuts: role.shortcuts.map((v) => (v === a ? next : v)) });
              return (
                <div key={a.id} className="grid min-w-0 gap-2 border-t pt-3">
                  <label className={field}>
                    {t("Quick action")}
                    <Input
                      maxLength={60}
                      value={a.name}
                      required
                      onChange={(e) => update({ ...a, name: e.target.value })}
                    />
                  </label>
                  <label className={field}>
                    {t("Task message")}
                    <Textarea
                      value={a.text}
                      required
                      maxLength={4000}
                      onChange={(e) => update({ ...a, text: e.target.value })}
                    />
                  </label>
                  <Button
                    variant="ghost"
                    size="sm-touch"
                    onClick={() => patch({ shortcuts: role.shortcuts.filter((v) => v !== a) })}
                  >
                    {t("Remove")}
                  </Button>
                </div>
              );
            })}
            {role.shortcuts.length < 12 && (
              <Button
                size="sm-touch"
                variant="outline"
                onClick={() =>
                  patch({
                    shortcuts: [...role.shortcuts, { id: randomUUID(), name: "", text: "" }],
                  })
                }
              >
                {t("Add action")}
              </Button>
            )}

            {actionNames.size !== role.shortcuts.length && (
              <p className="text-sm text-destructive-foreground" role="alert">
                {t("Quick action names must be unique.")}
              </p>
            )}
            {issue && (
              <p className="text-sm text-warning-foreground wrap-anywhere">
                {issue} · {t("You can save this Agent, but it can't run yet.")}
              </p>
            )}
          </fieldset>
        </DialogPanel>
        {error && (
          <p
            role="alert"
            className="max-h-24 overflow-auto px-6 pb-3 text-sm text-destructive-foreground wrap-anywhere"
          >
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>
            {t("Cancel")}
          </Button>
          <Button disabled={saving || !valid} onClick={() => void submit()}>
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
