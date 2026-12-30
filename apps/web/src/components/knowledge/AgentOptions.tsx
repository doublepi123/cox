import type { TaskRole } from "@t3tools/contracts";
import {
  ChevronDownIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import { type resolveRuntimeModeOptions, runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

export const taskSelect =
  "h-9 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm max-sm:h-11";
const field = "grid min-w-0 gap-1.5 text-sm font-medium";
const summary =
  "flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden";

export function AgentOptions({
  role,
  patch,
  git,
  options,
}: {
  role: TaskRole;
  patch: (change: Partial<TaskRole>) => void;
  git: boolean;
  options: ReturnType<typeof resolveRuntimeModeOptions>;
}) {
  const { t } = useTranslation();
  const current = options.find((option) => option.mode === role.runtimeMode);
  return (
    <div className="min-w-0 divide-y border-t">
      <details className="group min-w-0">
        <summary className={summary}>
          <SlidersHorizontalIcon className="size-4 shrink-0 text-muted-foreground" />
          {t("Run settings")}
          <span className="ms-auto min-w-0 truncate text-xs font-normal text-muted-foreground">
            {t(runtimeModeConfig[role.runtimeMode].label)} ·{" "}
            {role.worktree ? t("New worktree") : t("Current checkout")}
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
        </summary>
        <div className="grid min-w-0 gap-3 pt-1 pb-4 sm:grid-cols-2">
          <label className={field}>
            {t("Permissions")}
            <select
              className={taskSelect}
              value={role.runtimeMode}
              onChange={(e) => {
                const option = options.find((o) => o.mode === e.target.value);
                if (option && !option.disabledReason) patch({ runtimeMode: option.mode });
              }}
            >
              {!current && (
                <option disabled value={role.runtimeMode}>
                  {t(runtimeModeConfig[role.runtimeMode].label)}
                </option>
              )}
              {options.map(({ mode, label, disabledReason }) => (
                <option key={mode} value={mode} disabled={Boolean(disabledReason)}>
                  {t(label)}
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
              <option value="worktree" disabled={!git}>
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
      </details>
      <details className="group min-w-0">
        <summary className={summary}>
          <ZapIcon className="size-4 shrink-0 text-muted-foreground" />
          {t("Quick actions")}
          <span className="ms-auto min-w-0 truncate text-xs font-normal text-muted-foreground">
            {role.shortcuts
              .map((action) => action.name.trim())
              .filter(Boolean)
              .join(" · ") || t("Add action")}
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
        </summary>
        <div className="grid min-w-0 gap-4 pt-1 pb-2">
          {role.shortcuts.map((action) => {
            const update = (next: typeof action) =>
              patch({ shortcuts: role.shortcuts.map((v) => (v === action ? next : v)) });
            return (
              <div key={action.id} className="grid min-w-0 gap-2">
                <div className="flex items-end gap-2">
                  <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium">
                    {t("Quick action")}
                    <Input
                      autoFocus={!action.name && !action.text}
                      maxLength={60}
                      value={action.name}
                      required
                      onChange={(e) => update({ ...action, name: e.target.value })}
                    />
                  </label>
                  <Button
                    variant="ghost-destructive"
                    size="icon"
                    aria-label={t("Remove")}
                    title={t("Remove")}
                    onClick={() => patch({ shortcuts: role.shortcuts.filter((v) => v !== action) })}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
                <label className={field}>
                  {t("Task message")}
                  <Textarea
                    value={action.text}
                    rows={2}
                    required
                    maxLength={4000}
                    onChange={(e) => update({ ...action, text: e.target.value })}
                  />
                </label>
              </div>
            );
          })}
          {role.shortcuts.length < 12 && (
            <div>
              <Button
                size="sm-touch"
                variant="outline"
                onClick={() =>
                  patch({
                    shortcuts: [...role.shortcuts, { id: randomUUID(), name: "", text: "" }],
                  })
                }
              >
                <PlusIcon /> {t("Add action")}
              </Button>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
