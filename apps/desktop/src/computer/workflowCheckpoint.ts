import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DesktopComputerAction } from "@t3tools/contracts";
import { normalizeComputerTitle } from "./workflow.ts";

type Action = Extract<DesktopComputerAction, { kind: "workflow" }>;
type StepKind = Action["steps"][number]["kind"];
type StepState = "pending" | "verified" | "needs_verification" | "recovered";

export interface WorkflowCheckpoint {
  readonly completed: number;
  readonly inFlight: boolean;
  beforeDispatch(index: number): void;
  complete(index: number, outcome: "verified" | "recovered"): void;
}

interface Entry {
  readonly digest: string;
  readonly token: string;
  readonly steps: ReadonlyArray<StepKind>;
  readonly recovered: Set<number>;
  completed: number;
  inFlight: boolean;
  dispatched: boolean;
  status: "running" | "blocked" | "completed";
  expiresAt: number;
}

const checkpointLifetimeMs = 15 * 60_000;
const maxReceipts = 64;

const mismatch = (message: string) =>
  ({
    code: "stale-ref",
    message,
    recovery: "Inspect the selected window and read computer_workflow_status before continuing.",
  }) as const;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return (
      "{" +
      entries.map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") +
      "}"
    );
  }
  return JSON.stringify(value) ?? "null";
}

export function makeWorkflowCheckpoints(now: () => number = () => performance.now()) {
  const key = randomBytes(32);
  const entries = new Map<string, Entry>();
  const read = (threadId: string) => {
    const item = entries.get(threadId);
    if (item && item.status !== "running" && item.expiresAt <= now()) {
      entries.delete(threadId);
      return undefined;
    }
    return item;
  };
  const status = (threadId: string) => {
    const item = read(threadId);
    if (!item) return null;
    return {
      status: item.status,
      completed: item.completed,
      total: item.steps.length,
      steps: item.steps.map((kind, index) => ({
        step: index + 1,
        kind,
        state: (index < item.completed
          ? item.recovered.has(index)
            ? "recovered"
            : "verified"
          : index === item.completed && item.inFlight
            ? "needs_verification"
            : "pending") satisfies StepState,
      })),
      ...(item.status === "blocked" ? { resume_token: item.token } : {}),
    };
  };
  const receipt = (threadId: string) => {
    const item = read(threadId);
    if (!item) return null;
    return {
      status: item.status,
      completed: item.completed,
      total: item.steps.length,
      uncertain: item.inFlight,
      ...(item.status === "blocked" ? { resumeId: item.token } : {}),
    };
  };
  const abandon = (threadId: string) => entries.delete(threadId);
  return {
    status,
    receipt,
    abandon,
    begin(threadId: string, action: Action, resumeToken: string | undefined) {
      const prior = read(threadId);
      const digest = createHmac("sha256", key)
        .update(
          canonical([
            threadId,
            action.windowId,
            { ...action.identity, title: normalizeComputerTitle(action.identity.title) },
            action.delivery ?? "background",
            action.steps,
          ]),
        )
        .digest("hex");
      let item: Entry;
      if (resumeToken !== undefined) {
        if (prior?.status !== "blocked" || prior.token !== resumeToken || prior.digest !== digest)
          throw mismatch(
            "This checkpoint is no longer available for the exact workflow and target.",
          );
        item = prior;
        item.status = "running";
      } else {
        if (prior?.status === "blocked" && prior.dispatched)
          throw mismatch(
            "This thread has an interrupted workflow. Starting over may repeat an operation.",
          );
        for (const existingThread of entries.keys()) read(existingThread);
        if (entries.size >= maxReceipts && !entries.has(threadId)) {
          const replaceable = [...entries].find(([, existing]) => existing.status === "completed");
          if (!replaceable)
            throw mismatch(
              "Too many stopped workflows to start another without losing their checkpoints.",
            );
          entries.delete(replaceable[0]);
        }
        item = {
          digest,
          token: randomUUID(),
          steps: action.steps.map((step) => step.kind),
          recovered: new Set(),
          completed: 0,
          inFlight: false,
          dispatched: false,
          status: "running",
          expiresAt: 0,
        };
        entries.set(threadId, item);
      }
      const checkpoint: WorkflowCheckpoint = {
        completed: item.completed,
        inFlight: item.inFlight,
        beforeDispatch(index) {
          if (item.status !== "running" || item.completed !== index || item.inFlight)
            throw mismatch("The workflow dispatch checkpoint changed.");
          item.inFlight = true;
          item.dispatched = true;
        },
        complete(index, outcome) {
          if (item.status !== "running" || item.completed !== index)
            throw mismatch("The workflow verification checkpoint changed.");
          if (outcome === "recovered") item.recovered.add(index);
          item.completed += 1;
          item.inFlight = false;
        },
      };
      return {
        checkpoint,
        finish(result: {
          readonly status: "blocked" | "completed";
          readonly failure?: { readonly code: string };
        }) {
          if (
            result.failure?.code === "declined" &&
            resumeToken === undefined &&
            item.completed === 0 &&
            !item.inFlight
          ) {
            entries.delete(threadId);
            return null;
          }
          item.status = result.status;
          item.expiresAt = now() + checkpointLifetimeMs;
          return status(threadId);
        },
      };
    },
  };
}
