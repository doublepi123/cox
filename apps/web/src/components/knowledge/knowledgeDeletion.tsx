import type { KnowledgeEntry } from "@t3tools/contracts";
import { create } from "zustand";
import { type translateCurrent, useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { KnowledgeSectionProps } from "./KnowledgePanel";

type PendingDeletion = {
  scope: string;
  ids: ReadonlySet<string>;
  summary: string;
  committing: boolean;
  mount: () => () => void;
  undo: () => void;
  commit: () => void;
};

const useDeletions = create<{ pending: readonly PendingDeletion[] }>(() => ({ pending: [] }));
const collecting = new Map<string, Set<string>>();

export function scheduleDeletion(
  scope: string,
  entry: KnowledgeEntry,
  revision: string,
  mutate: KnowledgeSectionProps["mutate"],
  t: typeof translateCurrent,
) {
  const batch = collecting.get(scope);
  if (batch) {
    batch.add(entry.id);
    return;
  }
  const ids = new Set([entry.id]);
  collecting.set(scope, ids);
  queueMicrotask(() => {
    collecting.delete(scope);
    const summary =
      ids.size === 1
        ? t("Deleted {title}", { title: entry.title })
        : t("Deleted {count} tasks", { count: ids.size });
    let toastId: string | undefined;
    let settled = false;
    const dismiss = () => {
      if (toastId !== undefined) toastManager.close(toastId);
      toastId = undefined;
    };
    const settle = () => {
      settled = true;
      clearTimeout(timer);
      dismiss();
    };
    const finish = () => {
      useDeletions.setState(({ pending }) => ({
        pending: pending.filter((item) => item.ids !== ids),
      }));
    };
    const undo = () => {
      if (settled) return;
      settle();
      finish();
    };
    const mount = () => {
      dismiss();
      return () => {
        if (!settled) {
          toastId = toastManager.add({
            title: summary,
            timeout: 0,
            actionProps: { children: t("Undo"), onClick: undo },
          });
        }
      };
    };
    const commit = async () => {
      if (settled) return;
      settle();
      useDeletions.setState(({ pending }) => ({
        pending: pending.map((item) => (item.ids === ids ? { ...item, committing: true } : item)),
      }));
      try {
        let next = revision;
        for (const id of ids) {
          next = (await mutate({ type: "delete", id }, next)).revision;
        }
      } catch (error) {
        toastManager.add({
          type: "error",
          title:
            entry.kind === "todo"
              ? t("Could not delete task")
              : t("Could not delete project knowledge"),
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        finish();
      }
    };
    const timer = setTimeout(() => void commit(), 5_000);
    useDeletions.setState(({ pending }) => ({
      pending: [...pending, { scope, ids, summary, mount, undo, commit, committing: false }],
    }));
  });
}

export function usePendingDeletion(scope: string) {
  return useDeletions(({ pending }) => pending.find((item) => item.scope === scope));
}

export function DeletionNotice({ pending }: { pending: PendingDeletion | undefined }) {
  const { t } = useTranslation();
  if (!pending || pending.committing) return null;
  const { mount, summary, commit, undo } = pending;
  return (
    <div
      ref={mount}
      className="flex shrink-0 items-center gap-2 border-t bg-muted/60 px-3 py-2 text-xs"
    >
      <span role="status" className="min-w-0 flex-1 truncate">
        {summary}
      </span>
      <Button size="sm" variant="ghost-muted" onClick={commit}>
        {t("Delete now")}
      </Button>
      <Button size="sm" variant="outline" onClick={undo}>
        {t("Undo")}
      </Button>
    </div>
  );
}
