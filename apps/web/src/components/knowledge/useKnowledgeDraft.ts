import { type KnowledgeEntry, KnowledgeComment } from "@t3tools/contracts";
import { useDebouncer } from "@tanstack/react-pacer";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import type { KnowledgeSectionProps } from "./KnowledgePanel";

const Draft = Schema.NullOr(
  Schema.Struct({
    revision: Schema.String,
    version: Schema.Number,
    title: Schema.String,
    body: Schema.String,
    category: Schema.String,
    comments: Schema.Array(KnowledgeComment),
  }),
);
type Draft = NonNullable<typeof Draft.Type>;

export function useKnowledgeDraft(
  { data, mutate, canWrite, saving }: KnowledgeSectionProps,
  entry: KnowledgeEntry,
  key: string,
) {
  const { t } = useTranslation();
  const [draft, setDraft] = useLocalStorage(key, null, Draft);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const stale = draft !== null && draft.revision !== data.revision && !pending;
  const invalid = draft !== null && !draft.title.trim();
  const autosave = useDebouncer(onAutosave, { wait: 600 });

  function onAutosave(): void {
    if (pending || saving) {
      autosave.maybeExecute();
    } else if (!stale) {
      void save();
    }
  }

  async function save(replaceLatest = false) {
    if (!draft || !canWrite || pending || saving || invalid || (stale && !replaceLatest)) return;
    autosave.cancel();
    setPending(true);
    setFailure(null);
    try {
      const snapshot = await mutate(
        {
          type: "update",
          id: entry.id,
          fields: {
            kind: entry.kind,
            title: draft.title.trim(),
            body: draft.body,
            category: draft.category.trim(),
            ...(entry.kind === "plan" ? { comments: draft.comments } : {}),
          },
        },
        replaceLatest ? data.revision : draft.revision,
      );
      setDraft((latest) => {
        if (!latest || latest.revision !== draft.revision) return latest;
        return latest.version === draft.version ? null : { ...latest, revision: snapshot.revision };
      });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : t("Could not save changes."));
    } finally {
      setPending(false);
    }
  }

  function change(fields: Partial<Pick<Draft, "title" | "body" | "category" | "comments">>) {
    const previous = draft ?? entry;
    const next: Draft = {
      version: (draft?.version ?? 0) + 1,
      revision: draft?.revision ?? data.revision,
      title: previous.title,
      body: previous.body,
      category: previous.category,
      comments: previous.comments,
      ...fields,
    };
    setFailure(null);
    writeLocalStorageValue(key, next, null, Draft, { keepRejected: true });
    autosave.maybeExecute();
  }

  function discard() {
    autosave.cancel();
    setDraft(null);
    setFailure(null);
  }

  return { draft, pending, failure, invalid, stale, change, save, discard };
}
