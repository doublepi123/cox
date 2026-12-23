import { isSubagentAssignmentTemplate, subagentTaskObjective } from "@t3tools/shared/subagentTask";
import { useId, useState } from "react";

import { textDirection } from "../../textDirection";
import { useTranslation } from "../../i18n";
import { observeResize } from "../../lib/observeResize";
import { InlineButton } from "../ui/button";

export function AgentTaskPrompt({
  prompt,
  objective,
}: {
  prompt: string | null | undefined;
  objective?: string | null | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const parsed = objective === undefined ? subagentTaskObjective(prompt) : objective;
  const text = parsed?.trim() || null;
  const raw = typeof prompt === "string" && prompt.trim().length > 0 ? prompt : null;
  const source = raw === null ? null : raw.replace(/^\uFEFF/u, "");
  const rawPrompt =
    raw !== null &&
    source !== null &&
    isSubagentAssignmentTemplate(source) &&
    (text === null || raw !== text)
      ? raw
      : null;
  const watch = (box: HTMLDivElement | null) => {
    if (!box) return;
    const update = () => setClipped(box.scrollHeight > box.clientHeight + 1);
    update();
    return observeResize(box, update);
  };
  if (text === null && rawPrompt === null) return null;
  return (
    <div
      dir={textDirection(text ?? rawPrompt ?? "")}
      className="min-w-0 w-full text-xs leading-5 text-foreground"
    >
      {text !== null ? (
        <>
          <div
            id={id}
            ref={watch}
            dir={textDirection(text)}
            className={`min-w-0 max-w-full whitespace-pre-wrap wrap-anywhere ${expanded ? "" : "line-clamp-4"}`}
          >
            {text}
          </div>
          {clipped || expanded ? (
            <div className="mt-0.5">
              <InlineButton
                tone="muted"
                aria-expanded={expanded}
                aria-controls={id}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? t("Show less") : t("Show more")}
              </InlineButton>
            </div>
          ) : null}
        </>
      ) : null}
      {rawPrompt !== null ? (
        <details className="mt-1 min-w-0 max-w-full">
          <summary className="min-h-6 cursor-pointer rounded text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t("Show full prompt")}
          </summary>
          <pre
            dir={textDirection(rawPrompt)}
            className="mt-1 min-w-0 max-w-full whitespace-pre-wrap font-sans wrap-anywhere"
          >
            {rawPrompt}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
