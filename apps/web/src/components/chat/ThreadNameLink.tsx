import type { EnvironmentId, OrchestrationV2ThreadReference, ThreadId } from "@t3tools/contracts";
import { useTranslation } from "../../i18n";
import { useQuietThreadShellSelector } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { InlineButton } from "../ui/button";

const selectTitle = (shell: { readonly title: string } | null) => shell?.title.trim();

export function ThreadNameLink(props: {
  environmentId: EnvironmentId;
  reference: OrchestrationV2ThreadReference;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const { t } = useTranslation();
  const { threadId } = props.reference;
  const shellTitle = useQuietThreadShellSelector(
    { environmentId: props.environmentId, threadId },
    selectTitle,
  );
  const title = shellTitle || props.reference.title?.trim();
  return (
    <InlineButton
      tone="muted"
      fit
      aria-label={title ? t("Open thread for {name}", { name: title }) : t("Open thread")}
      onClick={(event) => {
        event.stopPropagation();
        props.onOpenThread(threadId);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <span className="truncate" dir={textDirection(title || t("Open thread"))}>
        {title || t("Open thread")}
      </span>
    </InlineButton>
  );
}
