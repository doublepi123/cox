import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { summarizeThreadUsage } from "@t3tools/client-runtime/state/thread-usage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useTranslation } from "../../i18n";
import { useQuietThreadProjection, useThreadHistory } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { hasThreadUsageAmount, ThreadUsageAmountView } from "./ThreadUsageAmount";

export function ThreadSessionUsageSummary({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { t } = useTranslation();
  const ref = scopeThreadRef(environmentId, threadId);
  const thread = useQuietThreadProjection(ref);
  const history = useThreadHistory(ref);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const usage = thread ? summarizeThreadUsage(thread.projection, settings) : null;
  if (!usage || !hasThreadUsageAmount(usage.total)) return null;
  const partialHistory = history.hasMoreHistory || (history.gaps?.length ?? 0) > 0;
  const total = partialHistory ? { ...usage.total, partial: true } : usage.total;
  return (
    <ThreadDetailsSection
      headingId={`thread-session-usage-${threadId}`}
      title={t("Session usage")}
      separated={false}
      data-thread-session-usage
      actions={<ThreadUsageAmountView amount={total} className="text-2xs" showTokenUnit />}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1 px-2.5 text-2xs text-muted-foreground">
        {(["main", "subagents"] as const).map((part) => (
          <span key={part} className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
            <span>{part === "main" ? t("Main session") : t("Subagents")}:</span>
            {hasThreadUsageAmount(usage[part]) ? (
              <ThreadUsageAmountView amount={usage[part]} />
            ) : (
              <span>—</span>
            )}
          </span>
        ))}
      </div>
    </ThreadDetailsSection>
  );
}
