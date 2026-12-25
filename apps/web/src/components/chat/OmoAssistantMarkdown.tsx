import { ChevronDownIcon, ListChecksIcon } from "lucide-react";
import { use, useState, type ComponentProps } from "react";
import { useTranslation } from "../../i18n";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { findRevealRef } from "./markdownFindContext";
import { TimelineRowCtx } from "./timelineRowContext";

const fields = ["ask", "task", "wanted", "for you", "now", "next"] as const;
type Field = (typeof fields)[number];

interface Handoff {
  ask: string | undefined;
  task: string | undefined;
  goal: string | undefined;
  progress: string;
  now: string;
  next: string;
  body: string;
}

function parseHandoff(text: string): Handoff | null {
  const source = text.trimStart();
  if (!/^(?:[-*] +)?(?:\*\*)?(?:ask|task)\b/i.test(source)) return null;
  const labels =
    /(?:^|\s)(?:[-*–—•|][ \t]+)?(\*\*)?(ask|task|wanted|for you|now|next)(?:\1[ \t]*[:：]|[ \t]*[:：]\1)/gi;
  const values: Partial<Record<Field, string>> = {};
  let previous: Field | undefined;
  let start = 0;
  for (const label of source.matchAll(labels)) {
    const field = label[2]!.toLowerCase() as Field;
    if (previous === undefined) {
      if (label.index !== 0) return null;
    } else {
      if (fields.indexOf(field) <= fields.indexOf(previous)) return null;
      const value = source.slice(start, label.index).trim();
      if (!value || /^(?:```|~~~|#{1,6} )/m.test(value)) return null;
      values[previous] = value;
    }
    start = label.index + label[0].length;
    if (field === "next") {
      const newline = source.indexOf("\n", start);
      const next = source.slice(start, newline === -1 ? undefined : newline).trim();
      const progress = values["for you"] ?? values.task;
      if (!progress || !values.now || !next) return null;
      return {
        ask: values.ask,
        task: values["for you"] ? values.task : undefined,
        goal: values.wanted,
        progress,
        now: values.now,
        next,
        body: newline === -1 ? "" : source.slice(newline + 1),
      };
    }
    previous = field;
  }
  return null;
}

type MarkdownProps = ComponentProps<typeof ChatMarkdown>;

export function OmoAssistantMarkdown(props: MarkdownProps) {
  const handoff = props.isStreaming ? null : parseHandoff(props.text);
  return handoff ? (
    <TaskProgress handoff={handoff} markdown={props} />
  ) : (
    <ChatMarkdown {...props} />
  );
}

function TaskProgress({ handoff, markdown }: { handoff: Handoff; markdown: MarkdownProps }) {
  const { t } = useTranslation();
  const { findActive, citationRequest } = use(TimelineRowCtx);
  const [expanded, setExpanded] = useState(false);
  const { ask, task, goal, progress, now, next, body } = handoff;
  const hasDetails = ask || task || goal;
  const cited = citationRequest?.citation.messageId === markdown.streamingId;
  const row = (label: string, text: string) => (
    <>
      <dt className="text-muted-foreground" data-thread-find-ignore>
        {label}
      </dt>
      <dd className="min-w-0">
        <ChatMarkdown {...markdown} text={text} className="text-xs leading-5" />
      </dd>
    </>
  );
  return (
    <>
      <section
        className="min-w-0 rounded-xl border border-border/70 bg-muted/20 px-3 py-2"
        aria-label={t("Task progress")}
      >
        <Collapsible open={expanded || cited} onOpenChange={setExpanded}>
          <div
            className="mb-1 flex min-h-6 items-center justify-between gap-2 text-xs font-medium"
            data-thread-find-ignore
          >
            <span className="flex items-center gap-1.5">
              <ListChecksIcon className="size-4 text-muted-foreground" aria-hidden />
              {t("Task progress")}
            </span>
            {hasDetails && (
              <CollapsibleTrigger render={<Button variant="ghost-muted" size="compact" />}>
                {t("Task details")}
                <ChevronDownIcon
                  className={expanded || cited ? "size-3 rotate-180" : "size-3"}
                  aria-hidden
                />
              </CollapsibleTrigger>
            )}
          </div>
          {hasDetails && (
            <CollapsiblePanel
              ref={findRevealRef(() => setExpanded(true))}
              hiddenUntilFound={findActive}
            >
              <dl className="mb-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-b border-border/60 pb-2 text-xs leading-5">
                {ask && row(t("Original request"), ask)}
                {task && row(t("Task"), task)}
                {goal && row(t("Goal"), goal)}
              </dl>
            </CollapsiblePanel>
          )}
        </Collapsible>
        <ChatMarkdown {...markdown} text={progress} />
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-xs leading-5">
          {row(t("Current"), now)}
          {next !== now && row(t("Next"), next)}
        </dl>
      </section>
      {body && <ChatMarkdown {...markdown} text={body} className="mt-3" />}
    </>
  );
}
