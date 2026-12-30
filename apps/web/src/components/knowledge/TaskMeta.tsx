import type { KnowledgeEntry, KnowledgeSnapshot } from "@t3tools/contracts";
import { PaperclipIcon } from "lucide-react";
import { useTranslation } from "~/i18n";

export function taskOwner(data: KnowledgeSnapshot, item: KnowledgeEntry) {
  if (item.task?.ownerTeamId)
    return [...(data.teams ?? []), ...(data.globalTeams ?? [])].find(
      (team) => team.id === item.task?.ownerTeamId,
    )?.name;
  const id = item.task?.ownerId;
  if (!id) return undefined;
  return (
    data.taskRoles?.find((r) => r.id === id)?.name ??
    data.globalTaskRoles?.find((r) => r.id === id)?.name
  );
}

export function TaskMeta({
  owner,
  count,
}: {
  owner: string | undefined;
  count: number | undefined;
}) {
  const { t } = useTranslation();
  return (
    <>
      {owner && (
        <span className="max-w-full truncate" title={t("Task owner")}>
          @{owner}
        </span>
      )}
      {count ? (
        <span className="inline-flex items-center gap-1 tabular-nums" title={t("Attachments")}>
          <PaperclipIcon className="size-3" aria-hidden />
          <span className="sr-only">{t("Attachments")}</span>
          {count}
        </span>
      ) : null}
    </>
  );
}
