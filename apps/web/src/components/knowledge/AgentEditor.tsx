import { DEFAULT_RUNTIME_MODE, type RuntimeMode, type TaskRole } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { FolderIcon, GlobeIcon, InfoIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { runtimeModeLimitsTarget, useProviderRuntimeModeLimits } from "~/state/runtimeModeLimits";
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";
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
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { AgentGroup, useAgentOptions } from "./AgentDirectory";
import { AgentOptions, taskSelect } from "./AgentOptions";
import { AgentPresets, presetProfile, type AgentPreset, type AgentProfile } from "./AgentPresets";
import { AgentSkills } from "./AgentSkills";

export { taskSelect };
const field = "grid min-w-0 gap-1.5 text-sm font-medium";
type AgentDraft = Omit<TaskRole, "runtimeMode"> & { runtimeMode: RuntimeMode | null };
const defaultModes = [
  DEFAULT_RUNTIME_MODE,
  "auto",
  "auto-accept-edits",
  "approval-required",
] as const;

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
  const [scope, setScope] = useState(initialScope);
  const group = groups.find((g) => g.scope === scope);
  const [preset, setPreset] = useState<AgentPreset>("Develop");
  const [drafts, setDrafts] = useState(new Map<AgentPreset, AgentProfile>());
  const [draft, set] = useState<AgentDraft>(
    () =>
      initial ?? {
        id: randomUUID(),
        ...presetProfile(preset, group?.roles ?? [], t),
        model: roster.newAgentModel(),
        skills: "all",
        worktree: false,
        runtimeMode: null,
        concurrency: 1,
        budget: null,
      },
  );
  const [error, setError] = useState("");
  const { agents, skillsFor, modelsFor, preferred, defaultLabel } = roster;
  const patch = (change: Partial<AgentDraft>) => set({ ...draft, ...change });
  const choose = (next: AgentPreset) => {
    if (next === preset) return;
    const { name, instructions, shortcuts } = draft;
    setDrafts(new Map(drafts).set(preset, { name, instructions, shortcuts }));
    patch(drafts.get(next) ?? presetProfile(next, group?.roles ?? [], t));
    setPreset(next);
  };
  const model = draft.model ?? preferred;
  const agent = agents.find((a) => a.instanceId === model?.instanceId);
  const project = scope === "project" ? roster.project : null;
  const limits = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(
      project?.environmentId ?? null,
      agent?.instanceId,
      project?.workspaceRoot ?? null,
    ),
    "picker",
  );
  const { modes } = resolveCompatibleRuntimeMode(
    DEFAULT_RUNTIME_MODE,
    agent?.snapshot.supportedRuntimeModes,
  );
  const options = resolveRuntimeModeOptions(modes, limits);
  const available = options.filter((option) => !option.disabledReason).map((option) => option.mode);
  const runtimeMode = draft.runtimeMode ?? defaultModes.find((mode) => available.includes(mode));
  const role: TaskRole = { ...draft, runtimeMode: runtimeMode ?? "approval-required" };
  const models = agent ? modelsFor(agent.instanceId) : [];
  const skills = model ? skillsFor(model.instanceId) : [];
  const blocked = options.find((option) => option.mode === role.runtimeMode)?.disabledReason;
  const issue = blocked ? t(blocked) : roster.issueFor(role);
  const name = role.name.trim();
  const duplicate = group?.roles.some(
    (r) => r.id !== role.id && r.name.trim().toLowerCase() === name.toLowerCase(),
  );
  const duplicateAction =
    new Set(role.shortcuts.map((a) => a.name.trim())).size !== role.shortcuts.length;
  const incompleteAction = role.shortcuts.some((a) => !a.name.trim() || !a.text.trim());
  const validationError = () => {
    if (!runtimeMode || (!initial && !available.includes(runtimeMode)))
      return blocked
        ? t(blocked)
        : t("This provider does not support the selected permission mode.");
    if (duplicate) return t("An Agent with this name already exists in this scope.");
    if (!Number.isInteger(role.concurrency) || role.concurrency < 1 || role.concurrency > 8)
      return t("Use a whole number from 1 to 8 for concurrent requests.");
    if (
      role.budget !== null &&
      (!Number.isSafeInteger(role.budget) || role.budget < 1 || role.budget > 1e9)
    )
      return t("Set a token reminder from 1 to 1,000,000,000 or leave it blank.");
    if (duplicateAction) return t("Quick action names must be unique.");
    if (incompleteAction) return t("Give each quick action a name and a message.");
    return "";
  };
  const invalid = validationError();
  const valid = group?.canWrite && (initial || canAddAgent(group)) && name && !invalid;
  const noProvider = !agents.length && !role.model;
  const submit = async () => {
    if (!valid || saving) return;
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
      <DialogPopup width="2xl" clipped showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{initial ? t("Edit Agent") : t("Add Agent")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={saving} className="grid min-w-0 gap-4">
            {!initial && <AgentPresets selected={preset} choose={choose} />}
            <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[1fr_auto]">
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
              <div className="flex items-center justify-between gap-1.5 text-sm font-medium sm:grid">
                {t("Scope")}
                <ToggleGroup
                  size="default"
                  aria-label={t("Scope")}
                  value={[scope]}
                  disabled={saving || initial !== null || groups.length === 1}
                  onValueChange={([value]) => {
                    const next = groups.find((g) => g.scope === value);
                    if (next && canAddAgent(next)) setScope(next.scope);
                  }}
                >
                  {groups.map((g) => (
                    <Toggle key={g.scope} value={g.scope} disabled={!initial && !canAddAgent(g)}>
                      {g.scope === "project" ? <FolderIcon /> : <GlobeIcon />}
                      {g.label}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            </div>
            <label className={field}>
              {t("Role instructions")}
              <Textarea
                rows={3}
                value={role.instructions}
                maxLength={4000}
                onChange={(e) => patch({ instructions: e.target.value })}
              />
            </label>
            {noProvider ? (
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
                        {role.model.instanceId}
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
              </div>
            )}

            <AgentSkills
              available={skills}
              value={role.skills}
              disabled={saving}
              change={(skills) => patch({ skills })}
            />
            <AgentOptions role={role} patch={patch} git={roster.git} options={options} />
            {issue && !invalid && !noProvider && (
              <p className="text-sm text-warning-foreground wrap-anywhere">
                {issue} · {t("You can save this Agent, but it can't run yet.")}
              </p>
            )}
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
