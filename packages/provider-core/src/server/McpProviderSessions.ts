// @effect-diagnostics nodeBuiltinImport:off -- Pure synchronous hashing keeps page matching bounded without a runtime dependency.
import * as NodeCrypto from "node:crypto";
import type { McpStartupFailure, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { stableStringify } from "@t3tools/shared/stableStringify";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { McpProviderSessionConfig } from "./mcpSession.ts";

// Other providers may never consume these references.
const MAX_KEPT_HTML_RENDERS = 64;
const MAX_KEPT_TOOL_RESULTS = 64;
// Screenshots make kept results large; a thread keeps at most this much until its turn ends.
const MAX_KEPT_TOOL_RESULT_BYTES = 32 * 1024 * 1024;

// Antigravity truncates long HTML arguments to a marked tail of at most 8,000 characters.
const BOUNDED_TEXT_MARKER = "[Earlier output truncated]\n\n";
const KEPT_HTML_END_LENGTH = 8_000;

interface KeptHtmlRender {
  readonly path: string | undefined;
  readonly title: string;
  readonly height: number;
  readonly htmlLength: number;
  readonly htmlHash: string;
  readonly htmlEnd: string;
  readonly reference: HtmlRenderReference;
}

interface KeptToolResult {
  readonly toolName: string;
  readonly inputHash: string;
  readonly outputJson: string;
  readonly output: Record<string, unknown>;
}

interface ToolResultState {
  readonly entries: ReadonlyMap<ThreadId, ReadonlyArray<KeptToolResult>>;
  readonly epochs: ReadonlyMap<ThreadId, number>;
}

const hashText = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

export const hashToolInput = (input: unknown): string => {
  const normalized = Predicate.isObject(input) && !Array.isArray(input) ? input : {};
  return hashText(stableStringify(normalized));
};

type StartupFailure = McpStartupFailure & { readonly instanceId: ProviderInstanceId };
type StartupStatus = Pick<McpStartupFailure, "canDisable" | "signIn">;
type StartupFailureScope = Omit<StartupFailure, keyof StartupStatus>;

interface WaitingThreads {
  readonly threads: Map<ThreadId, StartupStatus>;
  /** Whose report the row shows. */
  shownBy?: ThreadId;
}

const sameStatus = (left: StartupStatus | undefined, right: StartupStatus) =>
  left !== undefined &&
  left.canDisable === right.canDisable &&
  left.signIn?.threadId === right.signIn?.threadId &&
  left.signIn?.providerThreadId === right.signIn?.providerThreadId;

export class McpProviderSessions extends Context.Service<
  McpProviderSessions,
  {
    readonly startupFailures: Effect.Effect<ReadonlyArray<StartupFailure>>;
    readonly startupFailureChanges: Stream.Stream<ReadonlyArray<StartupFailure>>;
    readonly reportStartup: (
      threadId: ThreadId,
      instanceId: ProviderInstanceId,
      name: string,
      failure: StartupStatus | null,
    ) => Effect.Effect<void>;
    readonly clearStartupFailures: (
      matches: (failure: StartupFailure) => boolean,
    ) => Effect.Effect<void>;
    readonly set: (config: McpProviderSessionConfig) => Effect.Effect<void>;
    readonly read: (threadId: ThreadId) => Effect.Effect<McpProviderSessionConfig | undefined>;
    readonly clear: (threadId: ThreadId) => Effect.Effect<void>;
    readonly recordHtmlRender: (
      threadId: ThreadId,
      input: {
        readonly html: string;
        readonly path?: string | undefined;
        readonly title: string;
        readonly height: number;
      },
      reference: HtmlRenderReference,
    ) => Effect.Effect<void>;
    readonly takeHtmlRender: (
      threadId: ThreadId,
      input: PageInput,
      reported?: HtmlRenderReference,
    ) => Effect.Effect<HtmlRenderReference | undefined>;
    readonly toolResultEpoch: (threadId: ThreadId) => Effect.Effect<number>;
    readonly recordToolResult: (
      threadId: ThreadId,
      toolName: string,
      input: unknown,
      output: Record<string, unknown>,
      options?: {
        readonly providerSessionId?: string | undefined;
        readonly epoch?: number | undefined;
      },
    ) => Effect.Effect<void>;
    // An adapter that recovers T3 tool results says so for its provider instance, so screenshot
    // results are kept only where something will take them back out.
    readonly recoversToolResultImages: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<void>;
    readonly areToolResultImagesRecovered: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<boolean>;
    // A reported output consumes only an exact (tool, input, output) match; input-only recovery
    // consumes a match only when all matching candidates carry the same output.
    readonly takeToolResult: (
      threadId: ThreadId,
      toolName: string,
      input: unknown,
      reported?: Record<string, unknown>,
    ) => Effect.Effect<Record<string, unknown> | undefined>;
    readonly clearToolResults: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("@t3tools/provider-core/server/McpProviderSessions") {}

interface PageInput {
  readonly html?: unknown;
  readonly path?: unknown;
  readonly title?: unknown;
  readonly height?: unknown;
}

const matchingPageIndex = (kept: ReadonlyArray<KeptHtmlRender>, input: PageInput): number => {
  const height =
    typeof input.height === "string" && input.height.trim() !== ""
      ? Number(input.height)
      : input.height;
  const sameFrame = (page: KeptHtmlRender) => page.title === input.title && page.height === height;
  const path = input.path;
  if (path !== undefined && path !== null && input.html !== undefined && input.html !== null) {
    return -1;
  }
  if (typeof path === "string" && path.length > 0) {
    return kept.findIndex((page) => page.path === path && sameFrame(page));
  }
  const html = input.html;
  if (typeof html !== "string" || html.length === 0) {
    return -1;
  }
  const htmlHash = hashText(html);
  const tail = html.startsWith(BOUNDED_TEXT_MARKER)
    ? html.slice(BOUNDED_TEXT_MARKER.length)
    : undefined;
  const matches = kept.flatMap((page, index) =>
    page.path === undefined &&
    sameFrame(page) &&
    (page.htmlHash === htmlHash ||
      (tail !== undefined &&
        tail.length > 0 &&
        tail.length < page.htmlLength &&
        page.htmlEnd.endsWith(tail)))
      ? [index]
      : [],
  );
  if (matches.length > 1 && matches.every((index) => kept[index]!.htmlHash === htmlHash)) {
    return matches[0]!;
  }
  return matches.length === 1 ? matches[0]! : -1;
};

const matchingToolResultIndex = (
  kept: ReadonlyArray<KeptToolResult>,
  toolName: string,
  input: unknown,
  reported?: Record<string, unknown>,
): number => {
  const inputHash = hashToolInput(input);
  if (reported !== undefined) {
    const reportedJson = stableStringify(reported);
    return kept.findIndex(
      (entry) =>
        entry.toolName === toolName &&
        entry.inputHash === inputHash &&
        entry.outputJson === reportedJson,
    );
  }
  const matches = kept.flatMap((entry, index) =>
    entry.toolName === toolName && entry.inputHash === inputHash ? [index] : [],
  );
  if (matches.length === 0) return -1;
  if (matches.length === 1) return matches[0]!;
  // Identical outputs (e.g. repeated send_to_user calls) are interchangeable; differing outputs
  // (e.g. parallel identical-input delegate_task calls) stay unclaimed to avoid misattribution.
  const firstOutput = kept[matches[0]!]!.outputJson;
  return matches.every((index) => kept[index]!.outputJson === firstOutput) ? matches[0]! : -1;
};

/**
 * Drops the oldest results until the thread fits the count and byte limits. Every result kept for
 * the same call input goes with it, so an input-only lookup can never hand the dropped call's
 * sibling output to another call.
 */
const withinLimits = (kept: ReadonlyArray<KeptToolResult>): ReadonlyArray<KeptToolResult> => {
  let rest = kept;
  let bytes = rest.reduce((total, entry) => total + entry.outputJson.length, 0);
  while (rest.length > MAX_KEPT_TOOL_RESULTS || bytes > MAX_KEPT_TOOL_RESULT_BYTES) {
    const oldest = rest[0]!;
    const dropped = rest.filter(
      (entry) => entry.toolName === oldest.toolName && entry.inputHash === oldest.inputHash,
    );
    rest = rest.filter((entry) => !dropped.includes(entry));
    bytes -= dropped.reduce((total, entry) => total + entry.outputJson.length, 0);
  }
  return rest;
};

const clearThreadToolResults = (state: ToolResultState, threadId: ThreadId): ToolResultState => {
  const entries = new Map(state.entries);
  entries.delete(threadId);
  const epochs = new Map(state.epochs);
  epochs.set(threadId, (state.epochs.get(threadId) ?? 0) + 1);
  return { entries, epochs };
};

interface ThreadStoreState {
  readonly sessions: ReadonlyMap<ThreadId, McpProviderSessionConfig>;
  readonly htmlRenders: ReadonlyMap<ThreadId, ReadonlyArray<KeptHtmlRender>>;
  readonly toolResultState: ToolResultState;
}

const make = Effect.gen(function* () {
  const failures = yield* SubscriptionRef.make<ReadonlyArray<StartupFailure>>([]);
  // Settings shows one row per server; each thread still waiting on it keeps its own report here,
  // so one thread recovering or signing in leaves the row to the others.
  const waitingThreads = new WeakMap<StartupFailure, WaitingThreads>();
  /**
   * The row for the threads still waiting: `row` itself when what it shows still holds, none when
   * nobody waits. A thread with no session on the instance starts a new process and reports again,
   * so only `reporter`, whose report this is, may wait without one.
   */
  const shownFailure = (
    row: StartupFailureScope | StartupFailure,
    waiting: WaitingThreads,
    sessions: ThreadStoreState["sessions"],
    reporter?: ThreadId,
  ): StartupFailure | undefined => {
    // The row offers the latest sign-in, since a thread's plain failure can't use another's.
    let shown: StartupStatus | undefined;
    for (const [threadId, status] of waiting.threads) {
      if (threadId !== reporter && sessions.get(threadId)?.providerInstanceId !== row.instanceId) {
        waiting.threads.delete(threadId);
      } else if (status.signIn !== undefined || shown?.signIn === undefined) {
        shown = status;
        waiting.shownBy = threadId;
      }
    }
    if (shown === undefined) return undefined;
    if ("canDisable" in row && sameStatus(row, shown)) return row;
    const { instanceId, name, definedBy, projectId } = row;
    const next: StartupFailure = { instanceId, name, definedBy, projectId, ...shown };
    waitingThreads.set(next, waiting);
    return next;
  };
  const store = yield* Ref.make<ThreadStoreState>({
    sessions: new Map(),
    htmlRenders: new Map(),
    toolResultState: { entries: new Map(), epochs: new Map() },
  });
  const toolResultImagesRecoveredBy = yield* Ref.make<ReadonlySet<ProviderInstanceId>>(new Set());
  const withoutThread = <A>(kept: ReadonlyMap<ThreadId, A>, threadId: ThreadId) => {
    const next = new Map(kept);
    next.delete(threadId);
    return next;
  };
  return McpProviderSessions.of({
    startupFailures: SubscriptionRef.get(failures),
    startupFailureChanges: SubscriptionRef.changes(failures),
    reportStartup: Effect.fn("McpProviderSessions.reportStartup")(
      function* (threadId, instanceId, name, status) {
        if (status === null && (yield* SubscriptionRef.get(failures)).length === 0) return;
        const { sessions } = yield* Ref.get(store);
        const session = sessions.get(threadId);
        if (session?.subagent) return;
        const supplied = session?.tools?.servers.some((server) => server.name === name);
        const definedBy = !supplied
          ? "agent"
          : session?.mcpProject?.servers.has(name)
            ? "project"
            : "settings";
        const projectId = definedBy === "settings" ? null : (session?.mcpProject?.id ?? null);
        yield* SubscriptionRef.updateSome(failures, (current) => {
          const index = current.findIndex(
            (entry) =>
              entry.instanceId === instanceId &&
              entry.name === name &&
              entry.definedBy === definedBy &&
              entry.projectId === projectId,
          );
          const row = current[index];
          if (row === undefined && status === null) return Option.none();
          const waiting: WaitingThreads = (row && waitingThreads.get(row)) ?? {
            threads: new Map(),
          };
          // Another thread's report says nothing about a process that is still running without
          // the server, so the row changes hands only when the thread it shows has gone.
          const shownStays =
            waiting.shownBy !== threadId &&
            waiting.shownBy !== undefined &&
            sessions.get(waiting.shownBy)?.providerInstanceId === instanceId;
          if (status === null) {
            waiting.threads.delete(threadId);
            if (shownStays) return Option.none();
          } else if (sameStatus(waiting.threads.get(threadId), status)) {
            if (shownStays || waiting.shownBy === threadId) return Option.none();
          } else {
            waiting.threads.delete(threadId);
            waiting.threads.set(threadId, status);
          }
          const next = shownFailure(
            row ?? { instanceId, name, definedBy, projectId },
            waiting,
            sessions,
            threadId,
          );
          if (next === row) return Option.none();
          if (next === undefined) return Option.some(current.toSpliced(index, 1));
          return Option.some(row === undefined ? [...current, next] : current.with(index, next));
        });
      },
    ),
    clearStartupFailures: Effect.fn("McpProviderSessions.clearStartupFailures")(
      function* (matches) {
        const { sessions } = yield* Ref.get(store);
        yield* SubscriptionRef.updateSome(failures, (current) => {
          const next = current.flatMap((row) => {
            const waiting = waitingThreads.get(row);
            if (waiting === undefined) return matches(row) ? [] : [row];
            let matched = false;
            for (const [waitingThreadId, status] of waiting.threads) {
              const { instanceId, name, definedBy, projectId } = row;
              if (matches({ instanceId, name, definedBy, projectId, ...status })) {
                waiting.threads.delete(waitingThreadId);
                matched = true;
              }
            }
            return matched ? (shownFailure(row, waiting, sessions) ?? []) : [row];
          });
          return next.length === current.length &&
            next.every((row, index) => row === current[index])
            ? Option.none()
            : Option.some(next);
        });
      },
    ),
    set: Effect.fn("McpProviderSessions.set")(function (config) {
      return Ref.update(store, (current) => {
        const replaced =
          current.sessions.get(config.threadId)?.providerSessionId !== config.providerSessionId;
        const sessions = new Map(current.sessions).set(config.threadId, config);
        if (!replaced) {
          return { ...current, sessions };
        }
        return {
          sessions,
          htmlRenders: withoutThread(current.htmlRenders, config.threadId),
          toolResultState: clearThreadToolResults(current.toolResultState, config.threadId),
        };
      });
    }),
    read: Effect.fn("McpProviderSessions.read")(function (threadId) {
      return Ref.get(store).pipe(Effect.map((current) => current.sessions.get(threadId)));
    }),
    clear: Effect.fn("McpProviderSessions.clear")(function (threadId) {
      return Ref.update(store, (current) => ({
        sessions: withoutThread(current.sessions, threadId),
        htmlRenders: withoutThread(current.htmlRenders, threadId),
        toolResultState: clearThreadToolResults(current.toolResultState, threadId),
      }));
    }),
    recordHtmlRender: Effect.fn("McpProviderSessions.recordHtmlRender")(
      function (threadId, input, reference) {
        return Ref.update(store, (current) => ({
          ...current,
          htmlRenders: new Map(current.htmlRenders).set(
            threadId,
            [
              ...(current.htmlRenders.get(threadId) ?? []),
              {
                path: input.path,
                title: input.title,
                height: input.height,
                htmlLength: input.html.length,
                htmlHash: hashText(input.html),
                // Copy the tail so its backing storage cannot retain the entire HTML string.
                htmlEnd: Buffer.from(input.html.slice(-KEPT_HTML_END_LENGTH), "utf16le").toString(
                  "utf16le",
                ),
                reference,
              },
            ].slice(-MAX_KEPT_HTML_RENDERS),
          ),
        }));
      },
    ),
    takeHtmlRender: Effect.fn("McpProviderSessions.takeHtmlRender")(
      function (threadId, input, reported) {
        return Ref.modify(store, (current) => {
          const kept = current.htmlRenders.get(threadId) ?? [];
          const index =
            reported === undefined
              ? matchingPageIndex(kept, input)
              : kept.findIndex((page) => page.reference.attachmentId === reported.attachmentId);
          if (index === -1) {
            return [undefined, current];
          }
          const rest = kept.filter((_, keptIndex) => keptIndex !== index);
          const htmlRenders =
            rest.length === 0
              ? withoutThread(current.htmlRenders, threadId)
              : new Map(current.htmlRenders).set(threadId, rest);
          return [kept[index]!.reference, { ...current, htmlRenders }];
        });
      },
    ),
    toolResultEpoch: Effect.fn("McpProviderSessions.toolResultEpoch")(function (threadId) {
      return Ref.get(store).pipe(
        Effect.map((current) => current.toolResultState.epochs.get(threadId) ?? 0),
      );
    }),
    recordToolResult: Effect.fn("McpProviderSessions.recordToolResult")(
      function (threadId, toolName, input, output, options) {
        const providerSessionId = options?.providerSessionId;
        const canonicalTool = resolveT3McpToolId(toolName) ?? toolName;
        const entry: KeptToolResult = {
          toolName: canonicalTool,
          inputHash: hashToolInput(input),
          outputJson: stableStringify(output),
          output,
        };
        const expectedEpoch = options?.epoch;
        return Ref.update(store, (current) => {
          if (providerSessionId !== undefined) {
            const activeSession = current.sessions.get(threadId);
            // A handler finishing after session replacement must not populate the new session.
            if (
              activeSession !== undefined &&
              activeSession.providerSessionId !== providerSessionId
            ) {
              return current;
            }
          }
          const state = current.toolResultState;
          // A handler finishing after its turn closed must not populate the next turn.
          if (expectedEpoch !== undefined && (state.epochs.get(threadId) ?? 0) !== expectedEpoch) {
            return current;
          }
          const entries = new Map(state.entries);
          entries.set(threadId, withinLimits([...(entries.get(threadId) ?? []), entry]));
          return { ...current, toolResultState: { ...state, entries } };
        });
      },
    ),
    takeToolResult: Effect.fn("McpProviderSessions.takeToolResult")(
      function (threadId, toolName, input, reported) {
        const canonicalTool = resolveT3McpToolId(toolName) ?? toolName;
        return Ref.modify(store, (current) => {
          const state = current.toolResultState;
          const kept = state.entries.get(threadId) ?? [];
          const index = matchingToolResultIndex(kept, canonicalTool, input, reported);
          if (index === -1) {
            return [undefined, current];
          }
          const rest = kept.filter((_, keptIndex) => keptIndex !== index);
          const entries = new Map(state.entries);
          if (rest.length === 0) {
            entries.delete(threadId);
          } else {
            entries.set(threadId, rest);
          }
          return [kept[index]!.output, { ...current, toolResultState: { ...state, entries } }];
        });
      },
    ),
    clearToolResults: Effect.fn("McpProviderSessions.clearToolResults")(function (threadId) {
      return Ref.update(store, (current) => ({
        ...current,
        toolResultState: clearThreadToolResults(current.toolResultState, threadId),
      }));
    }),
    recoversToolResultImages: Effect.fn("McpProviderSessions.recoversToolResultImages")(
      function (providerInstanceId) {
        return Ref.update(toolResultImagesRecoveredBy, (current) =>
          new Set(current).add(providerInstanceId),
        );
      },
    ),
    areToolResultImagesRecovered: Effect.fn("McpProviderSessions.areToolResultImagesRecovered")(
      function (providerInstanceId) {
        return Ref.get(toolResultImagesRecoveredBy).pipe(
          Effect.map((current) => current.has(providerInstanceId)),
        );
      },
    ),
  });
});

export const layer = Layer.effect(McpProviderSessions, make);
