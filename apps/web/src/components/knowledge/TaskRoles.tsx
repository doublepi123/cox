import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import {
  AuthSourceControlWriteScope,
  type KnowledgeEntry,
  type TaskRole,
  type ModelSelection,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor, isProviderInstancePickerReady } from "~/providerInstances";
import { useProject } from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { resolveCompatibleRuntimeMode, runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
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
import type { KnowledgeSectionProps } from "./KnowledgePanel";

export const taskSelect =
  "h-9 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";
const field = "grid min-w-0 gap-1 text-sm";
const grid = "grid min-w-0 gap-3 sm:grid-cols-2";

export function useTaskRoster({ environmentId, projectId, data }: KnowledgeSectionProps) {
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const agents = providerInstanceEntriesFor(providers, settings, projectId).filter(
    isProviderInstancePickerReady,
  );
  const preferred = scheduledTaskDefaultModel({ settings, providers }, project);
  const git = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const modelsFor = (id: ModelSelection["instanceId"]) =>
    (getCustomModelOptionsByInstance(settings, providers, id, null).get(id) ?? []).filter(
      (m) => !m.isUnavailable,
    );
  const skillsFor = (id: ModelSelection["instanceId"]) => {
    const source = agents.find((a) => a.instanceId === id)?.snapshot;
    return (
      source?.workspaceSnapshots?.find((s) => s.cwd === project?.workspaceRoot)?.skills ??
      source?.skills ??
      []
    ).filter((s) => s.enabled && s.userInvocable !== false && !s.userInvocationOnly);
  };
  const roles = data.taskRoles ?? [];
  const resolve = (role: TaskRole) => {
    const model = role.model ?? preferred;
    const agent = agents.find((a) => a.instanceId === model?.instanceId);
    if (
      !model ||
      !agent ||
      !modelsFor(model.instanceId).some((m) => m.slug === model.model) ||
      (role.worktree && !git) ||
      !resolveCompatibleRuntimeMode(
        role.runtimeMode,
        agent.snapshot.supportedRuntimeModes,
      ).modes.includes(role.runtimeMode) ||
      role.skills.some((name) => !skillsFor(model.instanceId).some((s) => s.name === name))
    )
      return null;
    return model;
  };
  return { agents, preferred, project, roles, resolve, skillsFor, modelsFor, git };
}
export type TaskRoster = ReturnType<typeof useTaskRoster>;

export function TaskRoles({
  section,
  todo,
  roster,
  request,
}: {
  section: KnowledgeSectionProps;
  todo: KnowledgeEntry;
  roster: TaskRoster;
  request: (role: TaskRole, text?: string) => void;
}) {
  const { t } = useTranslation();
  const { roles } = roster;
  const owner = roles.find((r) => r.id === todo.task?.ownerId);
  const [edit, setEdit] = useState<TaskRole | null>(null);
  const [revision, setRevision] = useState("");
  const [error, setError] = useState("");
  const base = { type: "task", id: todo.id } as const;
  const startEdit = (role?: TaskRole) => {
    setRevision(section.data.revision);
    setError("");
    setEdit(
      role ?? {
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
  };
  const change = async (op: "owner" | "role" | "removeRole", id?: string) => {
    if (section.saving || !section.canWrite) return;
    setError("");
    try {
      if (op === "owner")
        await section.mutate({ ...base, action: op, roleId: id || null }, section.data.revision);
      else if (edit) {
        if (op === "removeRole" && !(await requestConfirmDialog(t("Remove this project role?"))))
          return;
        await section.mutate(
          op === "role"
            ? { ...base, action: op, role: { ...edit, name: edit.name.trim() } }
            : { ...base, action: op, roleId: edit.id },
          revision,
        );
        setEdit(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Could not update task."));
    }
  };
  const busy = section.saving || !section.canWrite;
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
          <span className="shrink-0 text-muted-foreground">{t("Task owner")}</span>
          <select
            className={`${taskSelect} max-sm:flex-1`}
            disabled={busy}
            value={owner?.id ?? ""}
            onChange={(e) => void change("owner", e.target.value)}
          >
            <option value="">{t("Unassigned")}</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        {owner && section.canWrite && (
          <Button variant="outline" size="sm-touch" shrink onClick={() => request(owner)}>
            <span className="truncate">@{owner.name}</span>
          </Button>
        )}
        {section.canWrite && (
          <Button size="sm-touch" variant="ghost" onClick={() => startEdit(owner ?? roles[0])}>
            {t("Project roles")}
          </Button>
        )}
      </div>
      {section.canWrite && roles.some((r) => r.shortcuts.length > 0) && (
        <div className="flex flex-wrap gap-1">
          {roles.flatMap((r) =>
            r.shortcuts.map((action) => (
              <Button
                key={JSON.stringify([r.id, action.name])}
                variant="outline"
                size="sm-touch"
                shrink
                title={action.text}
                onClick={() => request(r, action.text)}
              >
                <span className="truncate">
                  {action.name} · {r.name}
                </span>
              </Button>
            )),
          )}
        </div>
      )}
      {error && !edit && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {edit && (
        <RoleForm
          role={edit}
          roster={roster}
          busy={busy}
          error={error}
          close={() => {
            setEdit(null);
            setError("");
          }}
          save={() => void change("role")}
          remove={() => void change("removeRole")}
          set={setEdit}
          startEdit={startEdit}
        />
      )}
    </>
  );
}

function RoleForm({
  role,
  roster,
  busy,
  error,
  close,
  save,
  remove,
  set,
  startEdit,
}: {
  role: TaskRole;
  roster: TaskRoster;
  busy: boolean;
  error: string;
  close: () => void;
  save: () => void;
  remove: () => void;
  set: (r: TaskRole) => void;
  startEdit: (r?: TaskRole) => void;
}) {
  const { t } = useTranslation();
  const { agents, roles, skillsFor, modelsFor, preferred } = roster;
  const patch = (change: Partial<TaskRole>) => set({ ...role, ...change });
  const model = role.model ?? preferred;
  const agent = agents.find((a) => a.instanceId === model?.instanceId);
  const modes = resolveCompatibleRuntimeMode(
    role.runtimeMode,
    agent?.snapshot.supportedRuntimeModes,
  ).modes;
  const skills = model ? skillsFor(model.instanceId) : [];
  const existing = roles.find((r) => r.id === role.id);
  const valid =
    role.name.trim() &&
    role.concurrency >= 1 &&
    role.concurrency <= 8 &&
    Number.isInteger(role.concurrency) &&
    (!role.budget ||
      (Number.isSafeInteger(role.budget) && role.budget > 0 && role.budget <= 1e9)) &&
    role.shortcuts.every((a) => a.name.trim() && a.text.trim()) &&
    new Set(role.shortcuts.map((a) => a.name.trim())).size === role.shortcuts.length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup width="lg" clipped showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t("Project roles")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {roles.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {roles.map((r) => (
                <Button
                  key={r.id}
                  size="sm-touch"
                  variant={r.id === role.id ? "secondary" : "ghost"}
                  disabled={busy}
                  onClick={() => startEdit(r)}
                >
                  {r.name}
                </Button>
              ))}
              <Button
                size="sm-touch"
                variant="outline"
                disabled={busy || roles.length >= 32}
                onClick={() => startEdit()}
              >
                {t("Add role")}
              </Button>
            </div>
          )}
          <fieldset disabled={busy} className="grid min-w-0 gap-3">
            <label className={field}>
              {t("Name")}
              <Input
                value={role.name}
                maxLength={60}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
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
                {t("Agent")}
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
                  <option value="">{t("Project default")}</option>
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
                  disabled={!agent}
                  value={model?.model ?? ""}
                  onChange={(e) =>
                    agent &&
                    patch({ model: createModelSelection(agent.instanceId, e.target.value) })
                  }
                >
                  {!agent ? (
                    <option>{model?.model ?? t("Project default")}</option>
                  ) : (
                    modelsFor(agent.instanceId).map((m) => (
                      <option key={m.slug} value={m.slug}>
                        {m.name}
                      </option>
                    ))
                  )}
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
                  onChange={(e) => patch({ budget: Number(e.target.value) || null })}
                />
              </label>
            </div>
            {skills.length > 0 && (
              <details>
                <summary className="cursor-pointer">
                  {t("Skills")} · {role.skills.length}
                </summary>
                <div className="max-h-36 overflow-auto">
                  {skills.map((s) => (
                    <label key={s.name} className="flex min-h-9 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={role.skills.includes(s.name)}
                        onChange={(e) =>
                          patch({
                            skills: e.target.checked
                              ? [...role.skills, s.name]
                              : role.skills.filter((n) => n !== s.name),
                          })
                        }
                      />
                      {s.name}
                    </label>
                  ))}
                </div>
              </details>
            )}
            {role.shortcuts.map((a) => {
              const update = (next: typeof a) =>
                patch({ shortcuts: role.shortcuts.map((v) => (v === a ? next : v)) });
              return (
                <div key={a.id} className="grid gap-2 border-t pt-3">
                  <label className={field}>
                    {t("Quick action")}
                    <Input
                      maxLength={60}
                      value={a.name}
                      onChange={(e) => update({ ...a, name: e.target.value })}
                    />
                  </label>
                  <label className={field}>
                    {t("Task message")}
                    <Textarea
                      value={a.text}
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
            {!roster.resolve(role) && (
              <p className="text-xs text-muted-foreground">
                {t("This role can be saved but cannot run with the current settings.")}
              </p>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </fieldset>
        </DialogPanel>
        <DialogFooter>
          {existing && (
            <Button variant="ghost-destructive" disabled={busy} onClick={remove}>
              {t("Delete")}
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={close}>
            {t("Cancel")}
          </Button>
          <Button disabled={busy || !valid} onClick={save}>
            {t("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
