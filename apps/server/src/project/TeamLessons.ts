import {
  isUnsafeKnowledgeMemory,
  TASK_TEAM_WORKFLOW,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type TaskTeamInput,
  type WorkflowRun,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { textDigest } from "@t3tools/shared/textDigest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const readReport = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      projectId: Schema.String,
      taskId: Schema.String,
      recipe: Schema.Literals(["standard", "ui", "complex", "team"]),
      accepted: Schema.Literal(true),
      lesson: Schema.String,
      evidence: Schema.String,
    }),
  ),
);

const marker = "COX_TEAM_RESULT:";
const verified = Schema.is(
  Schema.Struct({
    verdict: Schema.Literal("pass"),
    evidence: Schema.String,
    lesson: Schema.String,
  }),
);

export function reviewedTeamRun({ run, steps }: WorkflowRunDetail): WorkflowRun | undefined {
  if (run.workflow !== TASK_TEAM_WORKFLOW || run.status !== "completed") return;
  const redo = steps.some((step) => step.name.startsWith("redo-work-"));
  const prefix = redo ? "redo-work-" : "work-";
  if (
    steps.some(
      (step) =>
        step.kind === "agent" &&
        step.status === "completed" &&
        step.name.startsWith(prefix) &&
        verified(step.result),
    )
  )
    return run;
  return;
}
const credential =
  /(?:-----BEGIN [^-]*PRIVATE KEY|(?:password|secret|token|api[_-]?key|密码|密钥)\s*[:=]|bearer\s+\S+|https?:\/\/[^/\s]+@|(?:sk-|gh[pousr]_)[\w-]{12,})/i;

function safe(entry: KnowledgeEntry) {
  return !isUnsafeKnowledgeMemory(entry) && !credential.test(`${entry.title}\n${entry.body}`);
}

function signature(entry: KnowledgeEntry) {
  return Buffer.from(textDigest(JSON.stringify([entry.id, entry.title, entry.body]))).toString(
    "hex",
  );
}

export function captureTeamLesson(
  snapshot: KnowledgeSnapshot,
  source: { projectId: string; taskId: string; run: WorkflowRun },
  document: KnowledgeEntry,
): KnowledgeSnapshot {
  const { run, taskId, projectId } = source;
  const target = snapshot.entries.find((entry) => entry.id === taskId);
  if (
    !target?.done ||
    target.kind !== "todo" ||
    !target.task ||
    target.task.runs?.at(-1)?.id !== run.runId ||
    target.task.teamLesson?.runId === run.runId ||
    run.workflow !== TASK_TEAM_WORKFLOW ||
    run.status !== "completed" ||
    typeof run.result !== "string" ||
    snapshot.entries.length >= 2000 ||
    (target.task.documentIds?.length ?? 0) >= 2000
  )
    return snapshot;
  const line = run.result.trimEnd().split("\n").at(-1);
  if (!line?.startsWith(marker)) return snapshot;
  const decoded = readReport(line.slice(marker.length));
  if (Option.isNone(decoded)) return snapshot;
  const report = decoded.value;
  const lesson = report.lesson.trim();
  const evidence = report.evidence.trim();
  if (
    report.projectId !== projectId ||
    report.taskId !== taskId ||
    lesson.length < 12 ||
    !evidence ||
    lesson === evidence
  )
    return snapshot;
  const decision = {
    ...document,
    title: target.title,
    category: "Team · " + report.recipe,
    body: `${lesson.slice(0, 1800)}\n\n${evidence.slice(0, 1000)}`,
  };
  if (!safe(decision)) return snapshot;
  const task = {
    ...target.task,
    documentIds: [...(target.task.documentIds ?? []), decision.id],
    teamLesson: { documentId: decision.id, runId: run.runId, digest: signature(decision) },
  };
  return {
    ...snapshot,
    entries: [
      ...snapshot.entries.map((entry) => (entry === target ? { ...target, task } : entry)),
      decision,
    ],
  };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
function terms(text: string) {
  const words = new Set<string>();
  for (const part of segmenter.segment(text.slice(0, 2000).toLowerCase())) {
    if (part.isWordLike && part.segment.length >= 2) words.add(part.segment);
  }
  return words;
}

export function teamExperience(snapshot: KnowledgeSnapshot, team: TaskTeamInput) {
  if (!team.recipe && !team.team) return "";
  const query = terms(`${team.title} ${team.brief}`);
  const index = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
  return snapshot.entries
    .flatMap((entry) => {
      const link = entry.task?.teamLesson;
      if (
        !link ||
        !entry.done ||
        entry.id === team.taskId ||
        entry.task?.runs?.at(-1)?.id !== link.runId ||
        !entry.task?.documentIds?.includes(link.documentId)
      )
        return [];
      const doc = index.get(link.documentId);
      if (!doc || doc.kind !== "decision" || signature(doc) !== link.digest || !safe(doc))
        return [];
      let score = 0;
      for (const word of terms(`${doc.title} ${doc.body}`)) {
        if (query.has(word)) score += word.length;
      }
      return score >= 5 ? [{ score, doc }] : [];
    })
    .sort((a, b) => b.score - a.score || b.doc.createdAt.localeCompare(a.doc.createdAt))
    .slice(0, 3)
    .map(({ doc }) => `${doc.title}: ${doc.body.slice(0, 950)}`)
    .join("\n\n");
}
