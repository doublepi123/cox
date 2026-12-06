import type {
  EnvironmentId,
  OmoMemoryCategory,
  OmoMemoryListResult,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { randomUUID } from "../../lib/utils";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

const categories: readonly OmoMemoryCategory[] = [
  "system",
  "notes",
  "reference",
  "people",
  "skills",
  "other",
];

const categoryLabels: Readonly<Record<OmoMemoryCategory, string>> = {
  system: "System",
  notes: "Notes",
  reference: "Reference",
  people: "People",
  skills: "Skills",
  other: "Other",
};

export function OmoMemoryInspectorDialog({
  environmentId,
  instanceId,
  readOnly,
  open,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly readOnly: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const listMemory = useAtomCommand(serverEnvironment.omoMemoryList, {
    reportFailure: false,
    reportDefect: false,
  });
  const readMemory = useAtomCommand(serverEnvironment.omoMemoryRead, {
    reportFailure: false,
    reportDefect: false,
  });
  const writeMemory = useAtomCommand(serverEnvironment.omoMemoryWrite, {
    reportFailure: false,
    reportDefect: false,
  });
  const [memory, setMemory] = useState<OmoMemoryListResult | null>(null);
  const [path, setPath] = useState("");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [category, setCategory] = useState<OmoMemoryCategory | "all">("all");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    const result = await listMemory({ environmentId, input: { instanceId } });
    setBusy(false);
    if (result._tag === "Success") setMemory(result.value);
    else setStatus(t("Could not load OMO memory."));
  };
  const selectFile = async (filePath: string) => {
    setBusy(true);
    const result = await readMemory({ environmentId, input: { instanceId, path: filePath } });
    setBusy(false);
    if (result._tag === "Success") {
      setPath(filePath);
      setContent(result.value.content);
      setSavedContent(result.value.content);
      setStatus("");
    } else setStatus(t("Could not read memory file."));
  };
  const visibleFiles =
    memory?.files.filter((file) => category === "all" || file.category === category) ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (next) void load();
      }}
    >
      <DialogPopup width="4xl">
        <DialogHeader>
          <DialogTitle>{t("OMO memory inspector")}</DialogTitle>
          <DialogDescription>
            {t("Review local memory files for this OMO instance.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel flex>
          <div className="grid min-h-0 gap-4 sm:grid-cols-[240px_1fr]">
            <section className="min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs text-muted-foreground" title={memory?.memoryRoot}>
                  {memory?.memoryRoot ?? t("Memory location unavailable")}
                </span>
                <Button
                  size="compact"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void load()}
                >
                  {t("Refresh")}
                </Button>
              </div>
              <Select
                value={category}
                onValueChange={(value) => {
                  if (value === "all") setCategory("all");
                  else {
                    const selected = categories.find((item) => item === value);
                    if (selected !== undefined) setCategory(selected);
                  }
                }}
              >
                <SelectTrigger aria-label={t("Filter memory category")}>
                  <SelectValue>
                    {(value) =>
                      value === "all" || typeof value !== "string"
                        ? t("All categories")
                        : t(
                            Object.hasOwn(categoryLabels, value)
                              ? categoryLabels[value as OmoMemoryCategory]
                              : value,
                          )
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All categories")}</SelectItem>
                  {categories.map((item) => (
                    <SelectItem key={item} value={item}>
                      {t(categoryLabels[item])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {busy ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {t("Loading OMO memory…")}
                </p>
              ) : null}
              {!memory?.initialized ? (
                <p className="text-sm text-muted-foreground">
                  {t("Memory has not been initialized.")}
                </p>
              ) : null}
              {memory?.initialized && visibleFiles.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("No memory files in this category.")}
                </p>
              ) : null}
              <ul className="max-h-56 space-y-2 overflow-auto sm:max-h-[55vh]">
                {categories.map((group) => {
                  const files = visibleFiles.filter((file) => file.category === group);
                  return files.length === 0 ? null : (
                    <li key={group}>
                      <p className="px-2 py-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t(categoryLabels[group])}
                      </p>
                      <ul className="space-y-1">
                        {files.map((file) => (
                          <li key={file.path}>
                            <button
                              type="button"
                              className="w-full rounded-md p-2 text-left hover:bg-muted"
                              onClick={() => void selectFile(file.path)}
                            >
                              <span className="block truncate text-sm">{file.path}</span>
                              {file.description ? (
                                <span className="block truncate text-xs text-muted-foreground">
                                  {file.description}
                                </span>
                              ) : null}
                              {file.readOnly ? (
                                <span className="text-2xs text-muted-foreground">
                                  {t("Read-only")}
                                </span>
                              ) : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </li>
                  );
                })}
              </ul>
              <Button
                size="sm"
                variant="outline"
                disabled={readOnly}
                onClick={() => {
                  const slug = randomUUID().slice(0, 8);
                  setPath(`notes/${slug}.md`);
                  setContent("# Memory note\n\n");
                  setSavedContent("");
                  setStatus("");
                }}
              >
                {t("New memory note")}
              </Button>
            </section>
            <section className="min-h-48 min-w-0 space-y-2">
              {path ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="min-w-0 truncate text-sm">{path}</strong>
                    {memory?.files.find((file) => file.path === path)?.readOnly ? (
                      <span className="text-xs text-muted-foreground">{t("Read-only")}</span>
                    ) : null}
                  </div>
                  <Textarea
                    aria-label={t("Memory file content")}
                    scrollable
                    rows={14}
                    value={content}
                    disabled={
                      readOnly ||
                      memory?.files.find((file) => file.path === path)?.readOnly === true
                    }
                    onChange={(event) => setContent(event.target.value)}
                  />
                  <Button
                    disabled={
                      busy ||
                      readOnly ||
                      memory?.files.find((file) => file.path === path)?.readOnly === true ||
                      content === savedContent
                    }
                    onClick={async () => {
                      setBusy(true);
                      const result = await writeMemory({
                        environmentId,
                        input: {
                          instanceId,
                          path,
                          content,
                          reason: "Updated through OMO Memory Inspector",
                        },
                      });
                      setBusy(false);
                      if (result._tag === "Success") {
                        setSavedContent(content);
                        setStatus(t("Memory saved and committed."));
                        void load();
                      } else setStatus(t("Could not save memory file."));
                    }}
                  >
                    {t("Save & commit")}
                  </Button>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("Select a memory file to inspect it.")}
                </p>
              )}
              {status ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {status}
                </p>
              ) : null}
            </section>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
