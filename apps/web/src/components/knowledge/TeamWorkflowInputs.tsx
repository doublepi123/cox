import type { TeamWorkflowStart, WorkflowStudioEntry } from "@t3tools/contracts";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import {
  createWorkflowDraft,
  WorkflowFields,
  workflowDraftPayload,
  workflowFieldsOf,
} from "../workflows/WorkflowFields";

type RequestFields = {
  readonly title: string;
  readonly brief: string;
  readonly teamId: string;
};

export function workflowDefaults(entry: WorkflowStudioEntry, context: RequestFields) {
  if (entry.name === "upstream-port") return { validateOnly: true };
  const values: Record<string, string> = {};
  for (const field of workflowFieldsOf(entry.schema)?.fields ?? []) {
    if (field.kind !== "text") continue;
    switch (field.key) {
      case "brief":
      case "prompt":
      case "request":
      case "description":
        values[field.key] = context.brief;
        break;
      case "title":
        values.title = context.title;
        break;
      case "teamId":
        if (context.teamId) values.teamId = context.teamId;
        break;
    }
  }
  return values;
}

export function OrderInputs({
  entry,
  context,
  choose,
}: {
  readonly entry: WorkflowStudioEntry;
  readonly context: RequestFields;
  readonly choose: (order: TeamWorkflowStart) => void;
}) {
  const { language, t } = useTranslation();
  const zh = language === "zh";
  const [draft, setDraft] = useState(() =>
    createWorkflowDraft(entry.schema, workflowDefaults(entry, context)),
  );
  const { name, version, fingerprint } = entry;
  const port = name === "upstream-port";
  const [publish, setPublish] = useState(false);
  const { value, problems } = workflowDraftPayload(entry.schema, draft, t);
  const missingText = workflowFieldsOf(entry.schema)?.fields.some((field) => {
    if (!field.required || field.kind !== "text") return false;
    const text =
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.entries(value).find(([name]) => name === field.key)?.[1]
        : undefined;
    return typeof text !== "string" || !text.trim();
  });
  return (
    <>
      {entry.description && (
        <p className="max-h-32 overflow-y-auto text-xs text-muted-foreground">
          {entry.description}
        </p>
      )}
      {port ? (
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
          {zh
            ? "授权通过审核后合入、推送并发布源码和 npm 包"
            : "Authorize merge, push and publication of source and npm after review"}
        </label>
      ) : (
        <WorkflowFields
          schema={entry.schema}
          draft={draft}
          onChange={setDraft}
          problems={problems}
        />
      )}
      {!port && missingText && (
        <p role="status" className="text-xs text-muted-foreground">
          {zh ? "请补全必填参数。" : "Complete the required inputs."}
        </p>
      )}
      <div>
        <Button
          type="button"
          size="sm-touch"
          variant="outline"
          disabled={!port && (missingText || problems.length > 0)}
          onClick={() =>
            choose({
              name,
              version,
              fingerprint,
              mode: port ? (publish ? "publish" : "validate") : "run",
              input: port ? { validateOnly: !publish } : value,
            })
          }
        >
          {port
            ? publish
              ? zh
                ? "确认本次发版授权"
                : "Confirm release authorization"
              : zh
                ? "仅验证，不发布"
                : "Validate only"
            : zh
              ? "确认本次参数"
              : "Confirm inputs"}
        </Button>
      </div>
    </>
  );
}
