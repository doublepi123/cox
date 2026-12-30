import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "~/i18n";
import { useHistoryBackDismiss } from "~/lib/historyBackDismiss";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { useAgentOptions } from "./AgentDirectory";
import { specialists } from "./AgentSpecialists";
import { defaultTeamPlan } from "./AgentTeamPlan";
import type { useAgentDirectory } from "./useAgentDirectory";

export function AgentTeamPreview({
  environmentId,
  directory,
  close,
}: {
  readonly environmentId: EnvironmentId;
  readonly directory: ReturnType<typeof useAgentDirectory>;
  readonly close: () => void;
}) {
  const translation = useTranslation();
  const { t } = translation;
  const { globals, saving, canWriteGlobal } = directory;
  const roster = useAgentOptions(environmentId, null, globals);
  const [{ rows, revision }] = useState(() => ({
    rows: defaultTeamPlan(roster, translation),
    revision: directory.revision,
  }));
  const [upgrade, setUpgrade] = useState(false);
  const upgradeLabel = useId();
  const upgradeDescription = useId();
  const [error, setError] = useState("");
  useHistoryBackDismiss(true, () => {
    if (!saving) close();
  });
  const additions = rows.filter((row) => row.action === "add").length;
  const upgrades = rows.filter((row) => row.action === "upgrade").length;
  const changes = rows.flatMap((row) =>
    row.action === "add" || (upgrade && row.action === "upgrade") ? [row.role] : [],
  );
  const stale = revision !== directory.revision;
  const full = globals.length + additions > 32;
  const blocked = !canWriteGlobal || !changes.length || saving || full || stale || Boolean(error);
  const submit = async () => {
    if (blocked) return;
    try {
      await directory.install(changes, revision);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not save agent."));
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
          <DialogTitle>{t("Preview default team")}</DialogTitle>
          <DialogDescription>
            {t(
              "Add missing agents to all projects. Existing agents stay unchanged unless you select an upgrade.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {upgrades > 0 && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm">
              <Checkbox
                aria-labelledby={upgradeLabel}
                aria-describedby={upgradeDescription}
                checked={upgrade}
                disabled={saving || stale || Boolean(error)}
                onCheckedChange={setUpgrade}
              />
              <span className="grid gap-1">
                <span id={upgradeLabel} className="font-medium">
                  {t("Upgrade original presets")}
                </span>
                <span id={upgradeDescription} className="text-muted-foreground">
                  {t(
                    "Upgrades refresh original presets. A supervised OMO Orchestrator with the original instructions and actions switches to Codex with full access. Assignments are kept.",
                  )}
                </span>
              </span>
            </label>
          )}
          <ul className="min-w-0 divide-y">
            {rows.map((row) => {
              const { role, action, specialty } = row;
              const { icon: Icon, title } = specialists[specialty];
              const issue = roster.issueFor(role);
              const adding = action === "add";
              const updating = action === "upgrade" && upgrade;
              const status = adding
                ? t("Add")
                : updating
                  ? t("Upgrade")
                  : action === "modified"
                    ? t("Modified preset · kept")
                    : action === "keep"
                      ? t("Already installed")
                      : t("Keep");
              return (
                <li key={specialty}>
                  <details className="group min-w-0">
                    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-md py-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="grid min-w-0 flex-1 gap-1 text-sm wrap-anywhere">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">
                            {action === "upgrade" && row.previous.name !== role.name
                              ? `${row.previous.name} → ${role.name}`
                              : role.name}
                            {action === "keep" && role.name !== t(title) ? ` · ${t(title)}` : null}
                          </span>
                          <Badge variant={adding || updating ? "secondary" : "outline"}>
                            {status}
                          </Badge>
                        </span>
                        <span className="text-muted-foreground">
                          {roster.modelLabel(role)} · {t(runtimeModeConfig[role.runtimeMode].label)}
                        </span>
                        {issue && <span className="text-warning-foreground">{issue}</span>}
                      </span>
                      <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
                    </summary>
                    <div className="grid min-w-0 gap-2 pb-4 text-sm wrap-anywhere sm:ps-7">
                      <p className="whitespace-pre-line">{role.instructions}</p>
                      {role.shortcuts.length > 0 && (
                        <p>
                          {t("Quick actions")}:{" "}
                          {role.shortcuts.map((action) => action.name).join(" · ")}
                        </p>
                      )}
                      {!!role.fallbacks?.length && (
                        <div>
                          {t("Fallback models")}
                          <ol className="list-inside list-decimal text-muted-foreground">
                            {role.fallbacks.map((model) => (
                              <li key={JSON.stringify(model)}>
                                {roster.modelLabel({ ...role, model })}
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        </DialogPanel>
        <DialogFooter layout="centered-between">
          {error || stale || full ? (
            <p
              role="alert"
              className="min-w-0 flex-1 text-sm text-destructive-foreground wrap-anywhere"
            >
              {error ||
                (stale
                  ? t("The team changed. Refresh before saving.")
                  : t(
                      "Not enough room for the default team. Remove a global agent or add roles individually.",
                    ))}
            </p>
          ) : (
            <p role="status" className="text-sm text-muted-foreground tabular-nums">
              {changes.length
                ? t("{count} new · {upgrades} upgrades", {
                    count: additions,
                    upgrades: upgrade ? upgrades : 0,
                  })
                : t("No changes to install.")}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button size="touch" variant="outline" disabled={saving} onClick={close}>
              {t("Cancel")}
            </Button>
            {error || stale ? (
              <Button
                size="touch"
                onClick={() => {
                  directory.refresh();
                  close();
                }}
              >
                {t("Refresh")}
              </Button>
            ) : (
              <Button size="touch" disabled={blocked} onClick={() => void submit()}>
                {saving ? t("Installing…") : t("Install team")}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
