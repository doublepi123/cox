import { secretForUrl } from "@t3tools/client-runtime/secret-request";
import {
  type UsageSourceKind,
  usageSourceId,
  usageSourceKeyNote,
  usageSourceKeyProblem,
  usageSourceName,
  usageSourceUrlProblem,
  usageSourceUrlTaken,
  usageSourceWithUrl,
} from "@t3tools/client-runtime/usage-sources";
import {
  type EnvironmentId,
  type UnifiedSettings,
  type UsageLimitSourceConfig,
  type UsageLimitSourceId,
} from "@t3tools/contracts";
import { useId, useState } from "react";

import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SecretInput } from "./SecretInput";
import { FieldProblem, useSaveEnvironmentSettings } from "./SettingsItemRow";

/** What the dialog is open for: a new source of a kind, or a saved one. */
export interface UsageSourceTarget {
  readonly kind: UsageSourceKind;
  readonly saved: {
    readonly id: UsageLimitSourceId;
    readonly source: UsageLimitSourceConfig;
  } | null;
}

/**
 * Adds or edits a usage source. The key goes once to the environment's secret storage; settings
 * keep only a redaction marker.
 */
export function UsageLimitSourceDialog({
  target: { kind, saved },
  environmentId,
  environmentLabel,
  sources,
  onClose,
}: {
  readonly target: UsageSourceTarget;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const saveSettings = useSaveEnvironmentSettings(environmentId);
  const [label, setLabel] = useState(saved?.source.label ?? "");
  const [urlDraft, setUrlDraft] = useState(saved?.source.url ?? "");
  const [keyDraft, setKeyDraft] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);

  const http = kind === "http";
  const url = urlDraft.trim();
  // The live entry: another client can change or remove it while this is open.
  const current =
    saved !== null && Object.hasOwn(sources, saved.id) ? sources[saved.id] : undefined;
  const removed = saved !== null && !saving && current === undefined;
  const key = secretForUrl(
    current === undefined ? null : { url: current.url, secret: current.managementKey },
    url,
    keyDraft.trim(),
  );
  const duplicate = usageSourceWithUrl(sources, { kind, url }, saved?.id);
  const urlProblem =
    usageSourceUrlProblem(url, t) ?? (duplicate ? usageSourceUrlTaken(duplicate, t) : null);
  const keyProblem = usageSourceKeyProblem(kind, key, t);

  const save = async () => {
    setAttempted(true);
    if (saving || removed || urlProblem !== null || keyProblem !== null) return;
    const source: UsageLimitSourceConfig = {
      kind,
      ...(label.trim() ? { label: label.trim() } : {}),
      url,
      managementKey: keyDraft.trim() || (key.stored ? (current?.managementKey ?? "") : ""),
      enabled: current?.enabled ?? true,
    };
    setSaving(true);
    const done = await saveSettings({
      usageLimitSources: { [saved?.id ?? usageSourceId(url, sources, kind)]: source },
    });
    setSaving(false);
    if (!done) return;
    onClose();
    const name = usageSourceName(source);
    toastManager.add({
      type: "success",
      title: saved === null ? t("Added {name}", { name }) : t("Saved {name}", { name }),
      ...(saved === null ? { description: t("Its limits show in Usage → Limits.") } : {}),
    });
  };

  const keyLabel = http ? t("Bearer token (optional)") : t("Management key");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup width="md">
        <DialogHeader>
          <DialogTitle>
            {saved !== null
              ? t("Edit {name}", { name: usageSourceName(saved.source) })
              : http
                ? t("Add an HTTP quota source")
                : t("Add a CLIProxyAPI hub")}
          </DialogTitle>
          <DialogDescription>
            {http
              ? t(
                  "Shows the limits an endpoint reports. {environmentLabel} reads it and stores the token.",
                  { environmentLabel },
                )
              : t(
                  "Shows the limits of every Codex, Claude, and Grok account the hub pools. {environmentLabel} reads it and stores the key.",
                  { environmentLabel },
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving} className="contents">
              <div className="grid gap-1.5">
                <Label htmlFor="usage-source-url">{http ? t("Endpoint URL") : t("Hub URL")}</Label>
                <Input
                  id="usage-source-url"
                  dir="ltr"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    http ? "https://example.com/quota.json" : "https://hub.example.ts.net:8318"
                  }
                  value={urlDraft}
                  aria-invalid={attempted && urlProblem !== null}
                  onChange={(event) => setUrlDraft(event.target.value)}
                  autoFocus
                />
                <FieldProblem>{attempted ? urlProblem : null}</FieldProblem>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="usage-source-key">{keyLabel}</Label>
                <SecretInput
                  id="usage-source-key"
                  aria-label={keyLabel}
                  aria-invalid={attempted && keyProblem !== null}
                  value={keyDraft}
                  configured={key.stored}
                  onChange={(event) => setKeyDraft(event.target.value)}
                />
                {attempted && keyProblem !== null ? (
                  <FieldProblem>{keyProblem}</FieldProblem>
                ) : key.leftBehind && keyDraft === "" ? (
                  <p className="text-xs text-muted-foreground">{usageSourceKeyNote(kind, t)}</p>
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="usage-source-label">{t("Name (optional)")}</Label>
                <Input
                  id="usage-source-label"
                  placeholder={
                    usageSourceUrlProblem(url) === null
                      ? usageSourceName({ url })
                      : t("If empty, uses the host name")
                  }
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
              <FieldProblem>
                {removed ? t("This usage source no longer exists.") : null}
              </FieldProblem>
            </fieldset>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button type="submit" form={formId} aria-busy={saving} disabled={saving || removed}>
            {saving ? <Spinner /> : null}
            {saved === null
              ? saving
                ? t("Adding")
                : t("Add source")
              : saving
                ? t("Saving")
                : t("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
