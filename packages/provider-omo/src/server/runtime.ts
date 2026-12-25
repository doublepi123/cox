import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import {
  makePiRpcConnection,
  PiRpcError,
  type PiRpcRecord,
  type PiRpcSpawnOptions,
} from "@t3tools/provider-pi/server";
import { OMO_MINIMUM_VERSION } from "./compatibility.ts";
import { omoSubscriptionLimits, type OmoSubscriptionLimitsHandler } from "./subscriptionLimits.ts";
import { omoTaskTranscript } from "./subagents.ts";
import { OmoDagUpdates, omoDagRunIdsFromRpc, omoDagSnapshotFromRpc } from "./dag.ts";
import { OmoFailureRecovery } from "./failureRecovery.ts";
import { OMO_WAIT_STATUS_KEY, OmoLifecycle, omoSessionState } from "./lifecycle.ts";

export { OMO_WAIT_STATUS_KEY, OmoFailureRecovery, OmoLifecycle, omoSessionState };

const decodeAllowedModels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeTaskState = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function record(value: unknown): PiRpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PiRpcRecord)
    : {};
}

export function omoTaskIsQuiescent(value: unknown): boolean {
  return ["completed", "error", "cancelled", "interrupted", "lost", "paused"].includes(
    String(record(value).status),
  );
}

export function omoOwnedConsoleTask(value: unknown, parentSessionId: string, taskId: string) {
  const snapshot = record(value);
  return snapshot.parent_session_id === parentSessionId && Array.isArray(snapshot.tasks)
    ? snapshot.tasks
        .map(record)
        .find(
          (task) =>
            task.task_id === taskId &&
            (task.parent_session_id === undefined || task.parent_session_id === parentSessionId),
        )
    : undefined;
}

export function omoTaskCanControl(value: unknown, requestedAt: number): boolean {
  const task = record(value);
  const started = [task.created_at, task.execution_started_at, task.started_at, task.run_started_at]
    .filter((value): value is string => typeof value === "string")
    .map((value) => Date.parse(value))
    .filter(Number.isFinite);
  return (
    started.length > 0 &&
    Math.max(...started) <= requestedAt &&
    (task.status === "pending" || task.status === "running" || task.status === "paused")
  );
}

export function omoTaskCanRedispatch(value: unknown, requestedAt: number): boolean {
  const task = record(value);
  const started = [task.created_at, task.execution_started_at, task.started_at, task.run_started_at]
    .filter((value): value is string => typeof value === "string")
    .map((value) => Date.parse(value))
    .filter(Number.isFinite);
  return (
    started.length > 0 &&
    Math.max(...started) <= requestedAt &&
    (task.status === "paused" ||
      task.awaiting_input !== undefined ||
      String(task.status_detail ?? "").includes("waiting for input"))
  );
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function omoConsoleUsage(value: unknown) {
  const task = record(value);
  const live = record(task.live_progress);
  const stats = record(task.run_stats);
  const totalTokens = count(live.total_tokens) ?? count(stats.total_tokens);
  const outputTokens = count(live.output_tokens) ?? count(stats.output_tokens);
  return {
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
}

export function omoConsoleReceipt(
  value: unknown,
  taskId: string,
  action: "send" | "stop" | "redispatch",
) {
  const result = record(value);
  return (
    result.task_id === taskId &&
    (action === "send"
      ? ["steered", "queued", "held"].includes(String(result.kind))
      : action === "redispatch"
        ? ["redispatched", "steered", "queued", "held", "started"].includes(String(result.kind))
        : ["cancelled", "cancel_pending", "released", "noop"].includes(String(result.kind)))
  );
}

export function omoTaskEvent(value: unknown, nativeThreadId?: string): PiRpcRecord | undefined {
  const data = record(value);
  if (!Array.isArray(data.tasks)) return undefined;
  return {
    type: "t3.native_subagents",
    ...(nativeThreadId === undefined ? {} : { nativeThreadId }),
    details: {
      results: data.tasks.flatMap((value) => {
        const task = record(value);
        if (typeof task.task_id !== "string" || typeof task.status !== "string") return [];
        const finished = ["completed", "error", "cancelled", "interrupted", "lost"].includes(
          task.status,
        );
        const status =
          task.status === "pending"
            ? "pending"
            : task.status === "paused" ||
                (task.status === "running" && task.awaiting_input !== undefined)
              ? "waiting"
              : task.status === "error" || task.status === "lost"
                ? "failed"
                : ["running", "completed", "cancelled", "interrupted"].includes(task.status)
                  ? task.status
                  : undefined;
        if (status === undefined) return [];
        const summary = typeof task.task_summary === "string" ? task.task_summary.trim() : "";
        const objective = typeof task.description === "string" ? task.description.trim() : "";
        const description = summary || objective;
        const transcript = omoTaskTranscript(task.transcript);
        const output =
          task.final_response ??
          task.error_message ??
          record(task.live_progress).last_assistant_line ??
          "";
        return [
          {
            nativeTaskId:
              typeof data.parent_session_id === "string"
                ? `${data.parent_session_id}/${task.task_id}`
                : task.task_id,
            taskRef: task.task_id,
            childSessionId: task.child_session_id,
            ...(transcript === undefined ? {} : { transcript }),
            startedAt: task.created_at,
            updatedAt: task.updated_at,
            ...(finished ? { completedAt: task.updated_at } : {}),
            status,
            agent:
              task.name !== task.task_id
                ? (task.name ?? task.agent_type ?? task.category ?? "OMO task")
                : (task.agent_type ?? task.category ?? "OMO task"),
            ...(description ? { description } : {}),
            task: objective || summary || task.task_id,
            model:
              record(task.effective_model).display ??
              record(task.resolved_model).display ??
              task.model,
            finished,
            stopReason:
              task.status === "cancelled" || task.status === "interrupted"
                ? "aborted"
                : task.status === "error" || task.status === "lost"
                  ? "error"
                  : "stop",
            messages: [
              {
                role: "assistant",
                content: [{ type: "text", text: typeof output === "string" ? output : "" }],
              },
            ],
            errorMessage: task.error_message,
          },
        ];
      }),
    },
  };
}

export class OmoTaskUpdates {
  private sessionId: string | undefined;
  private sessionFile: string | undefined;

  reset() {
    this.sessionId = undefined;
    this.sessionFile = undefined;
  }

  bind(value: unknown) {
    const state = record(value);
    this.sessionId = typeof state.sessionId === "string" ? state.sessionId : undefined;
    this.sessionFile = typeof state.sessionFile === "string" ? state.sessionFile : undefined;
  }

  observe(value: unknown): PiRpcRecord | undefined {
    if (
      this.sessionId === undefined ||
      this.sessionFile === undefined ||
      record(value).parent_session_id !== this.sessionId
    )
      return undefined;
    return omoTaskEvent(value, this.sessionFile);
  }
}

export function omoPermissionRequest(event: PiRpcRecord): PiRpcRecord | undefined {
  if (
    event.type !== "extension_ui_request" ||
    event.method !== "select" ||
    typeof event.title !== "string" ||
    typeof event.id !== "string" ||
    !Array.isArray(event.options) ||
    !event.options.includes("Allow once") ||
    !event.options.includes("Deny")
  )
    return undefined;
  const permission = /^(?:[^\r\n]{1,256}:\s*)?Permission required:\s*([^\s\n]+)/.exec(
    event.title,
  )?.[1];
  return permission === undefined ? undefined : event;
}

export function omoStartupFailure(value: unknown): string | undefined {
  const initialized = record(value);
  if (initialized.available === true) return undefined;
  const native = record(initialized.nativeTask);
  const cox = record(initialized.coxOrchestration);
  const unavailable = Array.isArray(cox.tools)
    ? cox.tools.flatMap((value) => {
        const tool = record(value);
        return ["active", "searchable", "excluded"].includes(String(tool.status))
          ? []
          : [`${String(tool.name)}: ${String(tool.status)}`];
      })
    : [];
  return [
    "The Cox OMO Native extension did not initialize.",
    ...(native.required === true && initialized.nativeTaskReady !== true
      ? [`Native task: ${String(native.status ?? "unavailable")}.`]
      : []),
    ...(cox.required === true && cox.connected !== true ? ["Cox MCP is not connected."] : []),
    ...(unavailable.length > 0 ? [`Cox tools: ${unavailable.join(", ")}.`] : []),
  ].join(" ");
}

export function omoMemoryWarningEvent(value: unknown): PiRpcRecord | undefined {
  const warning = record(record(value).memory).warning;
  return typeof warning === "string" && warning.trim().length > 0
    ? {
        type: "extension_error",
        extensionPath: "OMO automatic memory",
        error: `Automatic memory is not working as configured in this session. ${warning.trim()}`,
      }
    : undefined;
}

export const OMO_STARTUP_TIMEOUT_MS = 120_000;

export const makeOmoRpcConnection = Effect.fn("makeOmoRpcConnection")(
  function* (options: PiRpcSpawnOptions, onUsageLimits?: OmoSubscriptionLimitsHandler) {
    const scope = yield* Effect.scope;
    const managed = options.env.COX_OMO_MANAGED_MODELS === "1";
    const allowed = new Set(
      yield* decodeAllowedModels(options.env.COX_OMO_ALLOWED_MODELS ?? "[]").pipe(
        Effect.mapError((cause) => new PiRpcError({ operation: "startup", cause })),
      ),
    );
    const legacyModelSlug = (slug: string) =>
      slug.startsWith("cox/cox-ms-") && /^[0-9a-f]{48}$/.test(slug.slice("cox/cox-ms-".length));
    const connection = yield* makePiRpcConnection(options);
    const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
    const ephemeral = options.env.COX_OMO_EPHEMERAL === "1";
    const lifecycle = new OmoLifecycle(ephemeral);
    let selectionBaseline: PiRpcRecord = {};
    const failureRecovery = new OmoFailureRecovery();
    const taskUpdates = new OmoTaskUpdates();
    const dagUpdates = new OmoDagUpdates();
    let boundState: PiRpcRecord = {};
    let bindingGeneration = 0;
    let pendingBtwQuestion: string | undefined;
    const dagHeads = new Map<string, number>();
    const observeBtwInput = (input: PiRpcRecord) => {
      if (!["prompt", "steer", "follow_up"].includes(String(input.type))) return undefined;
      if (typeof input.message !== "string") return undefined;
      const trimmed = input.message.trim();
      if (trimmed === "/btw") {
        pendingBtwQuestion = undefined;
        return {
          type: "extension_ui_request",
          method: "setWidget",
          widgetKey: "btw",
          widgetLines: undefined,
        } satisfies PiRpcRecord;
      }
      const match = /^\/btw\s+([\s\S]+)$/.exec(trimmed);
      if (match?.[1]?.trim()) {
        pendingBtwQuestion = match[1].trim();
      }
      return undefined;
    };
    const bindState = (state: unknown) => {
      const next = record(state);
      if (next.sessionId !== boundState.sessionId || next.sessionFile !== boundState.sessionFile) {
        bindingGeneration++;
        dagHeads.clear();
      }
      boundState = next;
      lifecycle.bind(state);
      taskUpdates.bind(state);
      dagUpdates.bind(state);
    };
    const refreshDags = Effect.fnUntraced(function* (ids?: ReadonlyArray<string>) {
      const state = boundState;
      const generation = bindingGeneration;
      if (typeof state.sessionId !== "string" || typeof state.sessionFile !== "string") return [];
      const runIds =
        ids ??
        omoDagRunIdsFromRpc(
          yield* connection
            .request(
              { type: "extension_request", name: "omo.dag.list", data: { limit: 256 } },
              2_000,
            )
            .pipe(Effect.orElseSucceed(() => undefined)),
          state.sessionId,
        );
      if (runIds === undefined) return [];
      const results = yield* Effect.forEach(
        [...new Set(runIds)].slice(0, 256),
        Effect.fnUntraced(function* (runId) {
          const snapshot = omoDagSnapshotFromRpc(
            yield* connection
              .request(
                { type: "extension_request", name: "omo.dag.snapshot", data: { runId } },
                2_000,
              )
              .pipe(Effect.orElseSucceed(() => undefined)),
          );
          if (
            bindingGeneration !== generation ||
            snapshot === undefined ||
            snapshot.parentSessionId !== state.sessionId
          )
            return [];
          dagHeads.set(runId, Math.max(dagHeads.get(runId) ?? -1, Number(snapshot.lastSeq)));
          while (dagHeads.size > 256) dagHeads.delete(dagHeads.keys().next().value!);
          const event = dagUpdates.observe(snapshot);
          return event?.details.results ?? [];
        }),
        { concurrency: 4 },
      );
      return results.flat();
    });
    const taskTranscripts = new Map<
      string,
      { readonly signature: string; readonly transcript: unknown }
    >();
    const snapshotTasks = (sessionId: string) =>
      connection.request(
        {
          type: "extension_request",
          name: "omo.task.list",
          data: { parent_session_id: sessionId },
        },
        2_000,
      );
    const taskConsole = Effect.fnUntraced(function* (value: unknown) {
      const request = record(value);
      const { action, taskId, nativeThreadId, requestedAt, message } = request;
      const denied = (detail: string) => new PiRpcError({ operation: "subagent-console", detail });
      const readonly = { canSend: false, canStop: false, canRedispatch: false };
      if (
        (action !== "inspect" &&
          action !== "send" &&
          action !== "stop" &&
          action !== "redispatch") ||
        typeof taskId !== "string" ||
        !/^st_[0-9a-f]{8}$/.test(taskId) ||
        typeof nativeThreadId !== "string" ||
        typeof requestedAt !== "number" ||
        !Number.isFinite(requestedAt) ||
        (action === "send" &&
          (typeof message !== "string" || !message.trim() || message.length > 32_000))
      ) {
        return yield* denied("Invalid OmO subagent console request.");
      }
      const state = record(yield* connection.request({ type: "get_state" }, 2_000));
      if (state.sessionFile !== nativeThreadId || typeof state.sessionId !== "string") {
        if (action === "inspect") return readonly;
        return yield* denied("The owning OmO session is no longer active.");
      }
      bindState(state);
      const generation = bindingGeneration;
      const parent = state.sessionId;
      const snapshot = yield* snapshotTasks(parent).pipe(Effect.orElseSucceed(() => undefined));
      const task = omoOwnedConsoleTask(snapshot, parent, taskId);
      if (task === undefined || bindingGeneration !== generation) {
        if (action === "inspect") return readonly;
        return yield* denied("The subagent is no longer owned by this live OmO session.");
      }
      const active = omoTaskCanControl(task, requestedAt);
      const canRedispatch = omoTaskCanRedispatch(task, requestedAt);
      if (action === "inspect") {
        const output = record(
          yield* connection
            .request(
              {
                type: "extension_request",
                name: "omo.task.output",
                data: { task_id: taskId, mode: "full" },
              },
              2_000,
            )
            .pipe(Effect.orElseSucceed(() => undefined)),
        );
        if (bindingGeneration !== generation) return readonly;
        const outputTask = record(output.snapshot);
        const supported = outputTask.task_id === taskId && outputTask.parent_session_id === parent;
        const activeSnapshot =
          active && supported && omoTaskCanControl({ ...task, ...outputTask }, requestedAt);
        const transcript =
          supported && typeof output.transcript === "string" && output.transcript.trim().length > 0
            ? {
                entries: [
                  { index: 0, kind: "assistant", text: output.transcript.slice(0, 48_000) },
                ],
                truncated: output.truncated === true || output.transcript.length > 48_000,
              }
            : undefined;
        return {
          canSend: activeSnapshot,
          canStop: activeSnapshot,
          canRedispatch:
            canRedispatch &&
            supported &&
            omoTaskCanRedispatch({ ...task, ...outputTask }, requestedAt),
          ...omoConsoleUsage(task),
          ...(transcript === undefined ? {} : { transcript }),
        };
      }
      if (action === "redispatch" ? !canRedispatch : !active)
        return yield* denied("The OmO subagent is no longer running on the requested attempt.");
      // All native console handlers register together. Status mode is a consumable
      // progress read, so use bounded full mode for a fresh ownership and status check.
      const latest = record(
        yield* connection
          .request(
            {
              type: "extension_request",
              name: "omo.task.output",
              data: { task_id: taskId, mode: "full" },
            },
            2_000,
          )
          .pipe(Effect.orElseSucceed(() => undefined)),
      );
      const liveTask = record(latest.snapshot);
      if (
        bindingGeneration !== generation ||
        liveTask.task_id !== taskId ||
        liveTask.parent_session_id !== parent ||
        (typeof task.child_session_id === "string" &&
          liveTask.child_session_id !== task.child_session_id) ||
        !(action === "redispatch"
          ? omoTaskCanRedispatch({ ...task, ...liveTask }, requestedAt)
          : omoTaskCanControl({ ...task, ...liveTask }, requestedAt))
      ) {
        return yield* denied("The owning OmO engine no longer confirms this active subagent.");
      }
      const answer = yield* connection
        .request(
          {
            type: "extension_request",
            name: action === "stop" ? "omo.task.cancel" : "omo.task.send",
            data:
              action === "stop"
                ? { task_id: taskId, reason: "Stopped by the user in Cox." }
                : action === "redispatch"
                  ? { to: taskId, redispatch: true }
                  : { to: taskId, message },
          },
          4_000,
        )
        .pipe(
          Effect.mapError(() =>
            denied(
              action === "send"
                ? "OmO did not confirm delivery. Check the subagent before trying again."
                : "OmO did not confirm cancellation. Check the subagent before trying again.",
            ),
          ),
        );
      if (bindingGeneration !== generation || !omoConsoleReceipt(answer, taskId, action)) {
        return yield* denied(
          action === "send"
            ? "OmO did not confirm delivery. Check the subagent before trying again."
            : "OmO did not confirm cancellation. Check the subagent before trying again.",
        );
      }
      return action === "stop" ? readonly : { canSend: true, canStop: true, canRedispatch };
    });
    const translateTasks = Effect.fnUntraced(function* (value: unknown) {
      const snapshot = record(value);
      const generation = bindingGeneration;
      const translated = taskUpdates.observe(snapshot);
      if (translated === undefined || !Array.isArray(snapshot.tasks)) return translated;
      const sessionFile = translated.nativeThreadId;
      const entries = snapshot.tasks.map(record);
      const signature = (task: PiRpcRecord) =>
        encodeTaskState([
          snapshot.parent_session_id,
          task.task_id,
          task.child_session_id,
          task.status,
          task.updated_at,
          task.live_progress,
          task.final_response,
          task.error_message,
        ]);
      const selectedTasks = entries.filter(
        (task) =>
          typeof task.task_id === "string" &&
          taskTranscripts.get(String(task.task_id))?.signature !== signature(task),
      );
      for (let offset = 0; offset < selectedTasks.length; offset += 32) {
        const selected = selectedTasks.slice(offset, offset + 32);
        const response = record(
          yield* connection
            .request(
              {
                type: "extension_request",
                name: "cox.omo.task-transcripts",
                data: {
                  nativeThreadId: sessionFile,
                  taskIds: selected.map((task) => task.task_id),
                },
              },
              2_000,
            )
            .pipe(Effect.orElseSucceed(() => undefined)),
        );
        if (bindingGeneration !== generation) return undefined;
        if (response.nativeThreadId === sessionFile && Array.isArray(response.transcripts)) {
          for (const value of response.transcripts) {
            const result = record(value);
            const task = selected.find(
              (task) =>
                task.task_id === result.taskId && task.child_session_id === result.childSessionId,
            );
            const transcript = omoTaskTranscript(result);
            if (task !== undefined && transcript !== undefined)
              taskTranscripts.set(String(task.task_id), { signature: signature(task), transcript });
          }
        }
      }
      while (taskTranscripts.size > 256)
        taskTranscripts.delete(taskTranscripts.keys().next().value!);
      return taskUpdates.observe({
        ...snapshot,
        tasks: entries.map((task) => ({
          ...task,
          transcript: taskTranscripts.get(String(task.task_id))?.transcript,
        })),
      });
    });
    yield* Effect.gen(function* () {
      while (true) {
        let event = yield* Queue.take(connection.events);
        if (event.type === "subscription_limits") {
          const limits = omoSubscriptionLimits({ accounts: [event] });
          if (limits !== undefined && onUsageLimits !== undefined) yield* onUsageLimits(limits);
          continue;
        }
        const permission = omoPermissionRequest(event);
        if (permission !== undefined) event = permission;
        if (
          pendingBtwQuestion !== undefined &&
          event.type === "extension_ui_request" &&
          event.method === "notify" &&
          typeof event.message === "string"
        ) {
          if (event.notifyType === "info" && event.message.length > 0) {
            const question = pendingBtwQuestion;
            pendingBtwQuestion = undefined;
            yield* Queue.offer(events, {
              type: "extension_ui_request",
              method: "setWidget",
              widgetKey: "btw",
              widgetLines: [`/btw: ${question}`, ...event.message.split("\n")],
              widgetPlacement: "aboveEditor",
            });
          } else if (event.message.startsWith("/btw")) {
            pendingBtwQuestion = undefined;
          }
        }
        if (event.type === "extension_event" && event.name === "omo.browser.state") {
          yield* Queue.offer(events, event);
          continue;
        }
        if (event.type === "extension_event" && event.name === "omo.task.updated") {
          const taskEvent = yield* translateTasks(event.data);
          if (taskEvent !== undefined) yield* Queue.offer(events, taskEvent);
          continue;
        }
        if (
          event.type === "extension_event" &&
          ["omo.dag.updated", "omo.dag.event", "omo.dag.heartbeat", "omo.dag.activity"].includes(
            String(event.name),
          )
        ) {
          const data = record(event.data);
          if (data.schemaVersion !== undefined && data.schemaVersion !== 1) continue;
          if (event.name === "omo.dag.updated" && data.parent_session_id !== boundState.sessionId)
            continue;
          if (
            event.name === "omo.dag.event" &&
            typeof data.runId === "string" &&
            Number.isSafeInteger(data.seq) &&
            Number(data.seq) <= (dagHeads.get(data.runId) ?? -1)
          )
            continue;
          if (event.name === "omo.dag.activity") {
            const activity = dagUpdates.activity(data);
            if (activity !== undefined) yield* Queue.offer(events, activity);
          }
          if (
            event.name === "omo.dag.updated" ||
            event.name === "omo.dag.event" ||
            event.name === "omo.dag.heartbeat"
          ) {
            const provisional =
              event.name === "omo.dag.updated" ? dagUpdates.observe(event) : undefined;
            if (provisional !== undefined) yield* Queue.offer(events, provisional);
            const ids =
              event.name === "omo.dag.heartbeat"
                ? Array.isArray(data.runs) && data.runs.length <= 256
                  ? data.runs.flatMap((value) => {
                      const run = record(value);
                      return typeof run.runId === "string" &&
                        run.runId.length <= 256 &&
                        Number.isSafeInteger(run.headSeq) &&
                        Number(run.headSeq) > (dagHeads.get(run.runId) ?? -1)
                        ? [run.runId]
                        : [];
                    })
                  : []
                : typeof data.runId === "string" && data.runId.length <= 512
                  ? [data.runId]
                  : event.name === "omo.dag.updated" &&
                      Array.isArray(data.runs) &&
                      data.runs.length <= 256
                    ? data.runs.flatMap((value) =>
                        typeof record(value).run_id === "string"
                          ? [String(record(value).run_id)]
                          : [],
                      )
                    : undefined;
            const graphs = yield* refreshDags(ids);
            if (graphs.length > 0)
              yield* Queue.offer(events, {
                type: "t3.native_subagents",
                nativeThreadId: boundState.sessionFile,
                details: { results: graphs },
              });
          }
          continue;
        }
        const translated = lifecycle.observe(event);
        if (
          translated.some((event) => event.type === "agent_settled") &&
          options.env.COX_OMO_TOOLS_REQUIRED === "1"
        ) {
          const root = record(event.lifecycle).rootSessionId;
          if (typeof root === "string") {
            const snapshot = yield* snapshotTasks(root).pipe(Effect.orElseSucceed(() => undefined));
            const taskEvent = yield* translateTasks(snapshot);
            if (taskEvent !== undefined) yield* Queue.offer(events, taskEvent);
          }
        }
        for (const item of translated) yield* Queue.offer(events, item);
        if (failureRecovery.observe(event)) {
          const generation = bindingGeneration;
          const state = record(
            yield* connection
              .request({ type: "get_state" })
              .pipe(Effect.orElseSucceed(() => undefined)),
          );
          if (
            generation === bindingGeneration &&
            (event.sessionId === undefined || state.sessionId === event.sessionId) &&
            failureRecovery.stranded(state)
          ) {
            yield* connection
              .request({ type: "clear_queue" })
              .pipe(Effect.ensuring(connection.terminate), Effect.ignore);
          }
        }
      }
    }).pipe(
      Effect.catchCause((cause) => Queue.failCause(events, cause)),
      Effect.forkIn(scope),
    );
    yield* connection.request(
      {
        type: "set_client_info",
        capabilities: ["interactive_user", "extension_events", "question", "secret_input_v1"],
      },
      OMO_STARTUP_TIMEOUT_MS,
    );
    const info = record(
      yield* connection.request({ type: "get_protocol_info" }, OMO_STARTUP_TIMEOUT_MS),
    );
    if (!Array.isArray(info.capabilities) || !info.capabilities.includes("session_lifecycle"))
      return yield* new PiRpcError({
        operation: "startup",
        detail: `OMO Native requires the session_lifecycle capability. Install OMO Native ${OMO_MINIMUM_VERSION} or newer.`,
      });
    if (!info.capabilities.includes("set_permission_preset_v1"))
      return yield* new PiRpcError({
        operation: "startup",
        detail:
          "OMO Native must support set_permission_preset_v1 to synchronize Cox permission modes safely.",
      });
    if (onUsageLimits !== undefined && info.capabilities.includes("subscription_limits")) {
      yield* connection.request({ type: "get_subscription_limits" }, 2_000).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.flatMap((payload) => {
          const limits = omoSubscriptionLimits(payload);
          return limits === undefined ? Effect.void : onUsageLimits(limits);
        }),
        Effect.forkScoped,
      );
    }
    if (options.env.COX_OMO_EXTENSION_REQUIRED === "1") {
      const initialized = record(
        yield* connection.request(
          { type: "extension_request", name: "cox.omo.ready", data: {} },
          OMO_STARTUP_TIMEOUT_MS,
        ),
      );
      selectionBaseline = record(initialized.selectionBaseline);
      const failure = omoStartupFailure(initialized);
      if (failure !== undefined)
        return yield* new PiRpcError({
          operation: "startup",
          detail: failure,
        });
      const memoryWarning = omoMemoryWarningEvent(initialized);
      if (memoryWarning !== undefined) yield* Queue.offer(events, memoryWarning);
    }
    return {
      ...connection,
      canContinueOmoHistory: info.capabilities.includes("continue_from_leaf"),
      events,
      send: (input: PiRpcRecord): ReturnType<(typeof connection)["send"]> => {
        const cleared = observeBtwInput(input);
        return cleared === undefined
          ? connection.send(input)
          : Queue.offer(events, cleared).pipe(Effect.andThen(connection.send(input)));
      },
      request: Effect.fn("OmoRpc.request")(function* (input: PiRpcRecord, timeoutMs?: number) {
        const cleared = observeBtwInput(input);
        if (cleared !== undefined) yield* Queue.offer(events, cleared);
        const requestedModelSlug = `${String(input.provider)}/${String(input.modelId)}`;
        if (
          managed &&
          input.type === "set_model" &&
          !allowed.has(requestedModelSlug) &&
          !legacyModelSlug(requestedModelSlug)
        )
          return yield* new PiRpcError({
            operation: "set_model",
            detail: "The requested model is outside this Cox model service binding.",
          });
        if (["new_session", "switch_session", "fork"].includes(String(input.type))) {
          lifecycle.reset();
          failureRecovery.reset();
          taskUpdates.reset();
          dagUpdates.reset();
          bindingGeneration++;
          pendingBtwQuestion = undefined;
          dagHeads.clear();
          boundState = {};
          selectionBaseline = {};
          taskTranscripts.clear();
        }
        if (input.type === "extension_request" && input.name === "cox.omo.browser-stop") {
          const response = yield* connection.request(
            { type: "extension_request", name: "omo.browser.stop", data: {} },
            timeoutMs,
          );
          yield* Queue.offer(events, {
            type: "extension_event",
            name: "omo.browser.state",
            data: { ...record(response), stopped: true },
          });
          return response;
        }
        if (input.type === "extension_request" && input.name === "cox.omo.task-console") {
          return yield* taskConsole(input.data);
        }
        if (input.type === "extension_request" && input.name === "cox.omo.tasks") {
          const state = record(yield* connection.request({ type: "get_state" }, timeoutMs));
          bindState(state);
          if (
            typeof state.sessionId !== "string" ||
            record(input.data).nativeThreadId !== state.sessionFile
          )
            return undefined;
          const tasks = yield* translateTasks(yield* snapshotTasks(state.sessionId));
          yield* refreshDags();
          const graphs = dagUpdates.snapshot()?.details.results ?? [];
          const details = record(tasks?.details);
          return {
            type: "t3.native_subagents",
            nativeThreadId: state.sessionFile,
            details: {
              results: [...(Array.isArray(details.results) ? details.results : []), ...graphs],
            },
          };
        }
        const response = yield* connection.request(
          input.type === "abort"
            ? { ...input, intent: "stop", awaitIdle: true, clearQueue: true, graceMs: 2_000 }
            : input.type === "set_model" &&
                Array.isArray(info.capabilities) &&
                info.capabilities.includes("session_model_scope")
              ? { ...input, scope: "session" }
              : input,
          timeoutMs,
        );
        if (
          ["new_session", "switch_session", "fork"].includes(String(input.type)) &&
          options.env.COX_OMO_EXTENSION_REQUIRED === "1"
        ) {
          const initialized = record(
            yield* connection.request({
              type: "extension_request",
              name: "cox.omo.ready",
              data: {},
            }),
          );
          selectionBaseline = record(initialized.selectionBaseline);
        }
        if (input.type === "abort") {
          const stopped = yield* Effect.gen(function* () {
            if (record(response).stopped !== true) return false;
            if (options.env.COX_OMO_TOOLS_REQUIRED === "1") {
              const state = record(yield* connection.request({ type: "get_state" }, 2_000));
              const root = record(state.lifecycle).rootSessionId;
              if (typeof root !== "string") return false;
              const snapshot = record(yield* snapshotTasks(root));
              if (!Array.isArray(snapshot.tasks)) return false;
              yield* Effect.forEach(
                snapshot.tasks.filter((value) => !omoTaskIsQuiescent(value)),
                (value) =>
                  connection.request(
                    {
                      type: "extension_request",
                      name: "omo.task.cancel",
                      data: { task_id: record(value).task_id, reason: "Stopped in Cox." },
                    },
                    5_000,
                  ),
                { concurrency: 4, discard: true },
              );
              const final = record(yield* snapshotTasks(root));
              const taskEvent = yield* translateTasks(final);
              if (taskEvent !== undefined) yield* Queue.offer(events, taskEvent);
              if (
                !Array.isArray(final.tasks) ||
                final.tasks.some((value) => !omoTaskIsQuiescent(value))
              )
                return false;
            }
            return true;
          }).pipe(Effect.orElseSucceed(() => false));
          if (stopped) yield* Queue.offer(events, { type: "agent_settled", aborted: true });
          else yield* connection.terminate;
        }
        if (managed && input.type === "get_available_models") {
          const inventory = record(response);
          return {
            ...inventory,
            models: Array.isArray(inventory.models)
              ? inventory.models.filter((value) => {
                  const model = record(value);
                  return allowed.has(`${String(model.provider)}/${String(model.id)}`);
                })
              : [],
          };
        }
        if (input.type !== "get_state") return response;
        if (
          options.env.COX_OMO_EXTENSION_REQUIRED === "1" &&
          record(selectionBaseline).model === undefined
        ) {
          const initialized = record(
            yield* connection.request(
              { type: "extension_request", name: "cox.omo.ready", data: {} },
              timeoutMs,
            ),
          );
          selectionBaseline = record(initialized.selectionBaseline);
        }
        bindState(response);
        return yield* Effect.try({
          try: () =>
            omoSessionState(
              {
                ...record(response),
                coxBaselineModel: selectionBaseline.model,
                coxBaselineThinking: selectionBaseline.thinkingLevel,
              },
              ephemeral,
            ),
          catch: (cause) => new PiRpcError({ operation: "get_state", cause }),
        });
      }),
    };
  },
  (effect) =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause._tag === "PiRpcTimeoutError"
          ? new PiRpcError({ operation: "startup", cause })
          : cause,
      ),
    ),
);
