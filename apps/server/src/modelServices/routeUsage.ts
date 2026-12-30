import {
  type ModelServiceModel,
  type ModelServiceProtocol,
  ModelTokenPrice,
  type UsageChannelFailure,
  UsageTokenTotals,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export interface RouteUsageAttempt {
  readonly requestId: string;
  readonly attempt: number;
  readonly instanceId: string;
  readonly driver: string;
  readonly serviceId: string;
  readonly serviceName: string;
  readonly channelId?: string | undefined;
  readonly channelName?: string | undefined;
  readonly logicalModelId?: string | undefined;
  readonly model: ModelServiceModel;
  readonly protocol: ModelServiceProtocol;
  readonly failover: boolean;
}

export interface RouteUsageRecorder {
  readonly ready: () => void;
  readonly observe: (result: unknown) => void;
  readonly observeFrame: (frame: string) => void;
  readonly finish: (
    success: boolean,
    pending?: Effect.Effect<void>[],
    failure?: UsageChannelFailure,
  ) => Effect.Effect<void>;
}

export const makeRouteUsage = Effect.fnUntraced(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clock = yield* Clock.Clock;
  return (input: RouteUsageAttempt): RouteUsageRecorder =>
    startAttempt(fs, clock, path.join(baseDir, "model-services", "usage"), input);
});

export const RouteUsageEntry = Schema.Struct({
  requestId: Schema.String,
  attempt: Schema.Int,
  instanceId: Schema.String,
  driver: Schema.String,
  serviceId: Schema.String,
  serviceName: Schema.String,
  channelId: Schema.optionalKey(Schema.String),
  channelName: Schema.optionalKey(Schema.String),
  logicalModelId: Schema.optionalKey(Schema.String),
  model: Schema.String,
  price: Schema.optionalKey(ModelTokenPrice),
  manual: Schema.Boolean,
  timestampMs: Schema.Int,
  elapsedMs: Schema.Int,
  firstOutputMs: Schema.optionalKey(Schema.Int),
  success: Schema.Boolean,
  failure: Schema.optionalKey(Schema.String),
  failover: Schema.Boolean,
  totals: Schema.NullOr(UsageTokenTotals),
});
const encodeEntry = Schema.encodeEffect(Schema.fromJsonString(RouteUsageEntry));

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function usageTotals(
  protocol: ModelServiceProtocol,
  usage: Record<string, unknown>,
): UsageTokenTotals | null {
  const gemini = protocol === "gemini";
  const anthropic = protocol === "anthropic-messages";
  const chat = protocol === "openai-chat";
  const input = count(
    gemini ? usage.promptTokenCount : chat ? usage.prompt_tokens : usage.input_tokens,
  );
  const output = count(
    gemini ? usage.candidatesTokenCount : chat ? usage.completion_tokens : usage.output_tokens,
  );
  if (input === null || output === null) return null;
  const cached = count(
    (gemini
      ? usage.cachedContentTokenCount
      : anthropic
        ? usage.cache_read_input_tokens
        : record(chat ? usage.prompt_tokens_details : usage.input_tokens_details).cached_tokens) ??
      0,
  );
  const created = count(anthropic ? (usage.cache_creation_input_tokens ?? 0) : 0);
  const reasoning = count(
    (gemini
      ? usage.thoughtsTokenCount
      : record(chat ? usage.completion_tokens_details : usage.output_tokens_details)
          .reasoning_tokens) ?? 0,
  );
  if (
    cached === null ||
    created === null ||
    reasoning === null ||
    (!anthropic && cached > input) ||
    (!gemini && reasoning > output)
  )
    return null;
  return {
    uncachedInputTokens: anthropic ? input : input - cached,
    cachedInputTokens: cached,
    cacheCreationTokens: created,
    outputTokens: gemini ? output + reasoning : output,
    reasoningTokens: reasoning,
  };
}

function startAttempt(
  fs: FileSystem.FileSystem,
  clock: Clock.Clock,
  dir: string,
  input: RouteUsageAttempt,
): RouteUsageRecorder {
  const started = clock.monotonicTimeNanosUnsafe();
  let finished = false;
  let firstOutputMs: number | undefined;
  let usage: Record<string, unknown> = {};
  const observe = (result: unknown) => {
    const data = record(result);
    const reported =
      input.protocol === "gemini"
        ? data.usageMetadata
        : input.protocol === "anthropic-messages"
          ? (record(data.message).usage ?? data.usage)
          : input.protocol === "openai-responses"
            ? (record(data.response).usage ?? data.usage)
            : data.usage;
    if (!reported) return;
    usage =
      input.protocol === "anthropic-messages"
        ? { ...usage, ...record(reported) }
        : record(reported);
  };
  return {
    ready() {
      firstOutputMs ??= Number((clock.monotonicTimeNanosUnsafe() - started) / 1_000_000n);
    },
    observe,
    observeFrame(frame) {
      const data = frame.startsWith("data:") ? frame.slice(5).trim() : frame;
      if (data === "[DONE]") return;
      try {
        observe(JSON.parse(data));
      } catch {
        return;
      }
    },
    finish: Effect.fn("ModelServiceGateway.finishUsage")(function* (
      success: boolean,
      pending?: Effect.Effect<void>[],
      failure?: UsageChannelFailure,
    ) {
      if (finished) return;
      finished = true;
      const timestampMs = clock.currentTimeMillisUnsafe();
      const elapsedMs = Number((clock.monotonicTimeNanosUnsafe() - started) / 1_000_000n);
      const price = input.model.price ?? input.model.modelsDevPrice;
      const entry = {
        requestId: input.requestId,
        attempt: input.attempt,
        instanceId: input.instanceId,
        driver: input.driver,
        serviceId: input.serviceId,
        serviceName: input.serviceName,
        ...(input.channelId ? { channelId: input.channelId } : {}),
        ...(input.channelName ? { channelName: input.channelName } : {}),
        ...(input.logicalModelId ? { logicalModelId: input.logicalModelId } : {}),
        model: input.model.id,
        ...(price ? { price } : {}),
        manual: input.model.price !== undefined,
        timestampMs,
        elapsedMs,
        ...(firstOutputMs === undefined ? {} : { firstOutputMs }),
        success,
        ...(success ? {} : { failure: failure ?? "unknown" }),
        failover: input.failover,
        totals: usageTotals(input.protocol, usage),
      } satisfies typeof RouteUsageEntry.Type;
      const day = DateTime.formatIsoDate(DateTime.makeUnsafe(timestampMs));
      const write = Effect.gen(function* () {
        yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
        const line = yield* encodeEntry(entry);
        yield* fs.writeFileString(`${dir}/${day}.jsonl`, `${line}\n`, { flag: "a", mode: 0o600 });
      }).pipe(Effect.catch(() => Effect.logWarning("Could not persist model channel usage.")));
      if (pending) pending.push(write);
      else yield* write;
    }),
  };
}
