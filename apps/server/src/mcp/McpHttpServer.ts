import { graphemePrefix } from "@t3tools/shared/graphemes";
import { requestUrl } from "../requestUrl.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { AiError, McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  AuthSessionId,
  DesktopComputerToolFailure,
  OrchestratorMcpFailure,
  PreviewAutomationError,
  ProviderInteractionMode,
  type RunId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";

import packageJson from "../../package.json" with { type: "json" };
import * as PendingUploadOwners from "../assets/PendingUploadOwners.ts";
import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import {
  type AgentThread,
  agentToolProperties,
  handoffSettings,
  MAX_REPORTED_DEPTH,
  toolOutcome,
} from "../telemetry/ProviderDimensions.ts";
import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import * as WorkflowHandlers from "./toolkits/workflow/handlers.ts";
import * as MilestoneEvents from "../milestones/MilestoneEvents.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpWebhookTransport from "./McpWebhookTransport.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { HTML_RENDER_TOOL_NAME } from "@t3tools/shared/htmlRender";
import {
  compactCoxMcpToolOutput,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  MAX_TOOL_OUTPUT_IMAGES,
} from "@t3tools/shared/toolOutput";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import {
  MCP_TOOL_EXPOSURE_HEADER,
  MCP_DEFERRED_PROXY,
} from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import * as PreviewControlsHandlers from "./toolkits/previewControls/handlers.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import * as EnvironmentHandlers from "./toolkits/environment/handlers.ts";
import * as LocalFeedback from "./toolkits/feedback/local.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import * as AttachmentHandlers from "./toolkits/attachment/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as ThreadProjectMoveMcpService from "./ThreadProjectMoveMcpService.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import * as PreviewHandlers from "./toolkits/preview/handlers.ts";
import {
  PreviewSnapshotTool,
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
} from "./toolkits/preview/tools.ts";
import * as WorktreeHandlers from "./toolkits/worktree/handlers.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import * as HtmlHandlers from "./toolkits/html/handlers.ts";
import { HtmlPreviewTool, HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
import * as DesktopComputerLink from "../computer/DesktopComputerLink.ts";
import * as ComputerHandlers from "./toolkits/computer/handlers.ts";
import { BrowserLinkToolkit, layerBrowserLink } from "./toolkits/computer/browserLink.ts";
import { NativeToolkit, layerNative } from "./toolkits/computer/native.ts";
import { ComputerProgramToolkit, layerComputerProgram } from "./toolkits/computer/program.ts";
import * as ScreenshotArtifacts from "./toolkits/computer/ScreenshotArtifacts.ts";
import {
  ComputerScreenshotToolkit,
  ComputerToolkit,
  FillFormTool as ComputerFillFormTool,
  ScreenshotTool as ComputerScreenshotTool,
  ZoomTool as ComputerZoomTool,
} from "./toolkits/computer/tools.ts";
import { routineSpan } from "@t3tools/shared/observability";

const mcpResourceMetadataUrl = (request: HttpServerRequest.HttpServerRequest) =>
  requestUrl(request).pipe(
    Option.map((url) => `${url.origin}/.well-known/oauth-protected-resource/mcp`),
  );

/** Launched agents cannot open OAuth browsers; OAuth would mint credentials outliving their session. */
const unauthorized = (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presentedToken: boolean;
  readonly offerOAuth: boolean;
}) => {
  const metadataUrl = input.offerOAuth
    ? Option.getOrUndefined(mcpResourceMetadataUrl(input.request))
    : undefined;
  const challenge = [
    "Bearer",
    [
      ...(metadataUrl === undefined ? [] : [`resource_metadata="${metadataUrl}"`]),
      ...(input.presentedToken ? ['error="invalid_token"'] : []),
    ].join(", "),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return HttpServerResponse.jsonUnsafe(
    {
      error: "invalid_mcp_credential",
      message: "A valid Cox MCP credential is required.",
    },
    {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": challenge,
      },
    },
  );
};

export class McpClientAuthenticator extends Context.Service<
  McpClientAuthenticator,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<McpInvocationContext.McpInvocationScope | undefined>;
  }
>()("cox/mcp/McpHttpServer/McpClientAuthenticator") {}

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

const isInputRequired = (value: unknown): value is McpSchema.InputRequired =>
  value instanceof McpSchema.InputRequired;

// Session tokens are `<payload>.<signature>`; registry tokens are a bare base64url secret.
const looksLikeProviderToken = (token: string) => token.length > 0 && !token.includes(".");

const decodeModeLimit = Schema.decodeUnknownOption(
  Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
);
const parseModeLimit = (value: string) => {
  const [runtimeMode, interactionMode, ...rest] = value.trim().split("/");
  return rest.length === 0 ? decodeModeLimit({ runtimeMode, interactionMode }) : Option.none();
};

const invalidModeLimit = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mode_limit",
    message: "T3-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default.",
  },
  { status: 400, headers: { "cache-control": "no-store" } },
);

/** Applies a client's requested mode limit; undefined when the header is malformed. */
const withModeLimit = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope | undefined => {
  const header = request.headers[McpInvocationContext.MODE_LIMIT_HEADER];
  if (header === undefined || invocation.client === undefined) return invocation;
  const limit = parseModeLimit(header);
  return Option.isNone(limit)
    ? undefined
    : { ...invocation, client: { ...invocation.client, narrowedTo: limit.value } };
};

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const clients = yield* Effect.serviceOption(McpClientAuthenticator);
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  const localFeedbackEnabled = yield* Config.Boolean("COX_AGENT_FEEDBACK_ENABLED").pipe(
    Config.withDefault(false),
  );

  const authenticateRequest = Effect.fn("McpHttpServer.authenticateRequest")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = request.headers.authorization;
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
    const invocation =
      (yield* registry.resolve(token)) ??
      (Option.isSome(clients) && token.length > 0
        ? yield* clients.value.authenticate(request)
        : undefined);
    if (!invocation) {
      yield* Effect.logWarning("rejected MCP request with an unusable credential", {
        reason: token.length === 0 ? "missing_bearer_token" : "unknown_or_expired_token",
      });
      return unauthorized({
        request,
        presentedToken: token.length > 0,
        offerOAuth: Option.isSome(clients) && !looksLikeProviderToken(token),
      });
    }
    const limited = withModeLimit(invocation, request);
    if (limited === undefined) return invalidModeLimit;
    const origin =
      limited.client?.webOrigin ??
      Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
    const workflows = Option.isSome(settings)
      ? yield* settings.value.getSettings.pipe(
          Effect.map((current) => current.workflowsEnabled),
          Effect.orElseSucceed(() => false),
        )
      : false;
    return {
      ...limited,
      origin,
      workflows,
      localFeedbackEnabled,
      deferredProxy:
        limited.thread !== undefined &&
        request.headers[MCP_TOOL_EXPOSURE_HEADER] === MCP_DEFERRED_PROXY,
    };
  });
  return Effect.fnUntraced(function* (httpEffect) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const admitted = yield* authenticateRequest(request);
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    return yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, admitted),
      Effect.map(normalizeMcpHttpResponse),
      Effect.map((response) => {
        const { body } = response;
        if (
          admitted.client === undefined ||
          Option.isNone(sessions) ||
          body._tag !== "Stream" ||
          request.headers["mcp-method"] === "events/stream"
        ) {
          return response;
        }
        const invalidated = sessions.value
          .awaitInvalidation(AuthSessionId.make(admitted.client.sessionId))
          .pipe(Effect.ignore);
        return HttpServerResponse.setBody(
          response,
          HttpBody.stream(
            Stream.interruptWhen(body.stream, invalidated),
            body.contentType,
            body.contentLength,
          ),
        );
      }),
    );
  }) satisfies McpAuthMiddleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

/** Claude Code spills oversized results to files, losing locators; bound both text and its preferred structuredContent. */
export const MAX_SNAPSHOT_TEXT_BYTES = 20_000;
const MAX_SNAPSHOT_VISIBLE_TEXT_CHARS = 8_000;
// Page text and the ARIA tree both shrink to this before either drops below it.
const SNAPSHOT_TEXT_FLOOR_CHARS = 2_000;
const MAX_SNAPSHOT_LOG_ENTRIES = 40;
const MAX_SNAPSHOT_LOG_TEXT_CHARS = 500;
const MAX_SNAPSHOT_IDENTIFIER_CHARS = 2_048;

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8Length = (text: string) => Buffer.byteLength(text, "utf8");
const cutText = (text: string, max: number) =>
  text.length <= max ? text : `${graphemePrefix(text, max)}…`;

const cutEntryStrings = <A>(entry: A): A =>
  typeof entry === "object" && entry !== null
    ? (Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value === "string" ? cutText(value, MAX_SNAPSHOT_LOG_TEXT_CHARS) : value,
        ]),
      ) as A)
    : entry;

const hasLongString = (entry: unknown, max: number) =>
  typeof entry === "object" &&
  entry !== null &&
  Object.values(entry).some((value) => typeof value === "string" && value.length > max);

type SnapshotMetadata = {
  readonly url: string;
  readonly title: string;
  readonly visibleText: string;
  readonly consoleEntries: ReadonlyArray<unknown>;
  readonly networkEntries: ReadonlyArray<unknown>;
  readonly actionTimeline: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
};

const boundSnapshotMetadata = (metadata: SnapshotMetadata) => {
  const omitted: Array<string> = [];
  const { accessibilityTree, ...withoutTree } = metadata;
  const ariaTree = typeof accessibilityTree === "string" ? accessibilityTree : undefined;
  if (accessibilityTree !== undefined && ariaTree === undefined) {
    omitted.push("accessibilityTree (use preview_evaluate)");
  }
  const tail = <A>(entries: ReadonlyArray<A>, label: string) => {
    if (entries.length > MAX_SNAPSHOT_LOG_ENTRIES) {
      omitted.push(`${entries.length - MAX_SNAPSHOT_LOG_ENTRIES} older ${label}`);
    }
    const kept = entries.slice(-MAX_SNAPSHOT_LOG_ENTRIES);
    if (kept.some((entry) => hasLongString(entry, MAX_SNAPSHOT_LOG_TEXT_CHARS))) {
      omitted.push(`${label} text after ${MAX_SNAPSHOT_LOG_TEXT_CHARS} characters`);
    }
    return kept.map(cutEntryStrings);
  };
  if (
    metadata.url.length > MAX_SNAPSHOT_IDENTIFIER_CHARS ||
    metadata.title.length > MAX_SNAPSHOT_IDENTIFIER_CHARS
  ) {
    omitted.push(`url or title after ${MAX_SNAPSHOT_IDENTIFIER_CHARS} characters`);
  }
  const bounded = {
    ...withoutTree,
    url: cutText(metadata.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    title: cutText(metadata.title, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    consoleEntries: tail(metadata.consoleEntries, "console entries"),
    networkEntries: tail(metadata.networkEntries, "network entries"),
    actionTimeline: tail(metadata.actionTimeline, "action timeline entries"),
  };

  // Per-field character caps can still exceed the total byte ceiling.
  const shedOrder = ["actionTimeline", "networkEntries", "consoleEntries"] as const;
  const lists: Record<(typeof shedOrder)[number], ReadonlyArray<unknown>> = {
    consoleEntries: bounded.consoleEntries,
    networkEntries: bounded.networkEntries,
    actionTimeline: bounded.actionTimeline,
  };
  const dropped: Record<(typeof shedOrder)[number], number> = {
    consoleEntries: 0,
    networkEntries: 0,
    actionTimeline: 0,
  };
  let visibleTextChars = Math.min(metadata.visibleText.length, MAX_SNAPSHOT_VISIBLE_TEXT_CHARS);
  let ariaTreeChars = Math.min(ariaTree?.length ?? 0, 20_000);
  const value = () => ({
    ...bounded,
    ...(ariaTree === undefined ? {} : { accessibilityTree: cutText(ariaTree, ariaTreeChars) }),
    visibleText: cutText(metadata.visibleText, visibleTextChars),
    ...lists,
  });
  let text = encodeJsonText(value());
  while (utf8Length(text) > MAX_SNAPSHOT_TEXT_BYTES) {
    // Logs shed first, oldest first. Below the floors, the locator-bearing tree goes last.
    const key =
      shedOrder.find((candidate) => lists[candidate].length > 0) ??
      (visibleTextChars > SNAPSHOT_TEXT_FLOOR_CHARS
        ? "visibleText"
        : ariaTreeChars > SNAPSHOT_TEXT_FLOOR_CHARS
          ? "accessibilityTree"
          : visibleTextChars > 0
            ? "visibleText"
            : ariaTreeChars > 0
              ? "accessibilityTree"
              : undefined);
    if (key === undefined) break;
    if (key === "visibleText") {
      visibleTextChars = Math.floor(visibleTextChars / 2);
    } else if (key === "accessibilityTree") {
      ariaTreeChars = Math.floor(ariaTreeChars / 2);
    } else {
      const keep = Math.floor(lists[key].length / 2);
      dropped[key] += lists[key].length - keep;
      lists[key] = keep === 0 ? [] : lists[key].slice(-keep);
    }
    text = encodeJsonText(value());
  }
  if (visibleTextChars < metadata.visibleText.length) {
    omitted.push(
      `visibleText after ${visibleTextChars} characters (use preview_evaluate for more)`,
    );
  }
  if (ariaTree !== undefined && ariaTreeChars < ariaTree.length) {
    omitted.push(`accessibilityTree after ${ariaTreeChars} characters`);
  }
  for (const key of shedOrder) {
    if (dropped[key] > 0) {
      omitted.push(`${dropped[key]} of ${bounded[key].length} ${key}`);
    }
  }
  return { value: value(), text, omitted };
};

export class PreviewScreenshotSaveError extends Schema.TaggedError<PreviewScreenshotSaveError>()(
  "PreviewScreenshotSaveError",
  { screenshotPath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not save preview screenshot to ${this.screenshotPath}.`;
  }
}

const MAX_SCREENSHOT_SITE_SLUG_LENGTH = 40;

const screenshotSiteSlug = (rawUrl: string): string => {
  try {
    const slug = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_SCREENSHOT_SITE_SLUG_LENGTH)
      .replace(/-+$/g, "");
    return slug || "site";
  } catch {
    return "site";
  }
};

const saveScreenshot = Effect.fn("McpHttpServer.saveScreenshot")(function* (
  pageUrl: string,
  data: Uint8Array,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const crypto = yield* SecureRandom.SecureRandom;
  const unique = (yield* crypto.uuidV4()).slice(0, 8);
  const fileName = `browser-screenshot-${screenshotSiteSlug(pageUrl)}-${millis.toString(36)}-${unique}.png`;
  const screenshotPath = path.join(config.browserArtifactsDir, fileName);
  yield* fileSystem.makeDirectory(config.browserArtifactsDir, { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFile(screenshotPath, data)),
    Effect.mapError((cause) => new PreviewScreenshotSaveError({ screenshotPath, cause })),
  );
  return screenshotPath;
});

const MAX_NAMED_ARGUMENTS = 5;
const MAX_ARGUMENT_NAME_CHARS = 64;

const unknownArgumentsMessage = (unknown: ReadonlyArray<string>, acceptedText: string) => {
  const named = unknown
    .slice(0, MAX_NAMED_ARGUMENTS)
    .map((key) => JSON.stringify(cutText(key, MAX_ARGUMENT_NAME_CHARS)));
  const more = unknown.length > named.length ? ` and ${unknown.length - named.length} more` : "";
  return `Unknown argument${unknown.length === 1 ? "" : "s"} ${named.join(", ")}${more}. Accepted arguments: ${acceptedText}.`;
};

const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/**
 * Rejects top-level arguments the advertised schema does not list, naming them, and the same inside
 * `delegate_task`'s `target`, where a dropped key runs the task on another model. Other nested objects stay
 * lenient: the advertised schema merges tagged unions, so strict decoding would reject keys agents were shown.
 */
const advertisedArgumentsOnly = (tool: Tool.Any) => {
  const { properties } = advertisedJsonSchema(tool);
  const accepted = new Set(Predicate.isObject(properties) ? Object.keys(properties) : []);
  const acceptedText = [...accepted].join(", ") || "none";
  const targetSchema =
    tool.name === "delegate_task" && Predicate.isObject(properties) ? properties.target : undefined;
  const acceptedTarget =
    Predicate.isObject(targetSchema) && Predicate.isObject(targetSchema.properties)
      ? new Set(Object.keys(targetSchema.properties).map((key) => `target.${key}`))
      : undefined;
  return Schema.Record(Schema.String, Schema.Unknown).check(
    Schema.makeFilter((input) => {
      const unknown = Object.keys(input).filter((key) => !accepted.has(key));
      if (unknown.length > 0) return unknownArgumentsMessage(unknown, acceptedText);
      if (acceptedTarget === undefined) return undefined;
      const target =
        typeof input.target === "string"
          ? Option.getOrUndefined(decodeJsonText(input.target))
          : input.target;
      if (!Predicate.isObject(target)) return undefined;
      const unknownTarget = Object.keys(target)
        .map((key) => `target.${key}`)
        .filter((key) => !acceptedTarget.has(key));
      return unknownTarget.length === 0
        ? undefined
        : unknownArgumentsMessage(unknownTarget, [...acceptedTarget].join(", "));
    }),
  );
};

/** Decode with the advertised JSON codec, which permits null for optional fields that the raw schema rejects. */
const decodeAsAdvertised = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> =>
  Toolkit.make(
    ...Object.values(toolkit.tools).map((tool) =>
      tool.setParameters(
        advertisedArgumentsOnly(tool).pipe(
          Schema.decodeTo(Schema.toCodecJson(tool.parametersSchema)),
        ),
      ),
    ),
  ) as unknown as Toolkit.Toolkit<Tools>;

const isPreviewAutomationError = Schema.is(PreviewAutomationError);

const previewSnapshotFailure = Effect.fn("previewSnapshotFailure")(function <E>(
  cause: Cause.Cause<E>,
) {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
    return Effect.failCause(cause).pipe(Effect.orDie);
  }
  const failures = cause.reasons.filter(Cause.isFailReason);
  const firstFailure = failures[0]?.error;
  const errorTag =
    typeof firstFailure === "object" &&
    firstFailure !== null &&
    "_tag" in firstFailure &&
    typeof firstFailure._tag === "string"
      ? firstFailure._tag
      : "PreviewSnapshotError";
  // Preview errors contain server-authored recovery guidance, never page output.
  const message = isPreviewAutomationError(firstFailure) ? firstFailure.message : undefined;
  const result = new McpSchema.CallToolResult({
    isError: true,
    structuredContent: {
      error: {
        _tag: errorTag,
        operation: "snapshot",
        failureCount: failures.length,
        ...(message === undefined ? {} : { message }),
      },
    },
    // Some clients show only the text content and others only structuredContent, so both carry it.
    content: [{ type: "text", text: `Preview snapshot failed: ${message ?? `${errorTag}.`}` }],
  });
  return Effect.logWarning("preview snapshot failed", {
    operation: "snapshot",
    errorTag,
    failureCount: failures.length,
  }).pipe(Effect.as(result));
});

const registerPreviewSnapshot = Effect.fn("McpHttpServer.registerPreviewSnapshot")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const saveServices = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
  >();
  const built = yield* decodeAsAdvertised(PreviewSnapshotToolkit);
  const tool = PreviewSnapshotTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return built.handle("preview_snapshot", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.flatMap(({ encodedResult }) =>
            Effect.gen(function* () {
              const snapshot = encodedResult as SnapshotMetadata & {
                readonly url: string;
                readonly screenshot: {
                  readonly mimeType: "image/png";
                  readonly data: string;
                  readonly width: number;
                  readonly height: number;
                };
                readonly fullScreenshot?: { readonly data: string };
              };
              const { screenshot, fullScreenshot, ...page } = snapshot;
              const png = new Uint8Array(Buffer.from(screenshot.data, "base64"));
              const screenshotPath =
                payload?.save === true
                  ? yield* saveScreenshot(
                      snapshot.url,
                      fullScreenshot
                        ? new Uint8Array(Buffer.from(fullScreenshot.data, "base64"))
                        : png,
                    )
                  : undefined;
              // Providers replay images on later requests, and some reject them; include images only when requested.
              const includeImage = payload?.includeImage === true;
              if (screenshotPath !== undefined && !includeImage) {
                const saved = {
                  url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                  screenshotPath,
                };
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: saved,
                  content: [{ type: "text", text: encodeJsonText(saved) }],
                });
              }
              const metadata = {
                ...page,
                screenshot: {
                  mimeType: screenshot.mimeType,
                  width: screenshot.width,
                  height: screenshot.height,
                },
                ...(screenshotPath === undefined ? {} : { screenshotPath }),
              };
              const bounded = boundSnapshotMetadata(metadata);
              return new McpSchema.CallToolResult({
                isError: false,
                structuredContent:
                  bounded.omitted.length === 0
                    ? bounded.value
                    : { ...bounded.value, omitted: bounded.omitted },
                content: [
                  {
                    type: "text",
                    text: encodeJsonText({
                      url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                    }),
                  },
                  { type: "text", text: bounded.text },
                  ...(bounded.omitted.length === 0
                    ? []
                    : [
                        {
                          type: "text" as const,
                          text: `Snapshot text was bounded. Omitted: ${bounded.omitted.join("; ")}.`,
                        },
                      ]),
                  ...(includeImage
                    ? [{ type: "image" as const, data: png, mimeType: screenshot.mimeType }]
                    : []),
                ],
              });
            }),
          ),
          Effect.provide(saveServices),
          Effect.matchCauseEffect({
            onFailure: previewSnapshotFailure,
            onSuccess: Effect.succeed,
          }),
        );
      }),
  });
});

interface ImageToolResult {
  readonly screenshot?: {
    readonly mimeType: "image/png";
    readonly data: string;
    readonly width: number;
    readonly height: number;
  };
  readonly [key: string]: unknown;
}

/** Expose only undescribed failures' tags; remote messages may contain renderer or device output. */
const imageToolFailure =
  <E>(
    toolName: string,
    operation: string,
    failureText: string | ((error: E) => string),
    failureDetail?: (error: E) => Readonly<Record<string, unknown>> | undefined,
  ) =>
  (cause: Cause.Cause<E>) => {
    if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
      return Effect.failCause(cause).pipe(Effect.orDie);
    }
    const failures = cause.reasons.filter(Cause.isFailReason);
    const firstFailure = failures[0]?.error;
    const errorTag =
      typeof firstFailure === "object" &&
      firstFailure !== null &&
      "_tag" in firstFailure &&
      typeof firstFailure._tag === "string"
        ? firstFailure._tag
        : `${toolName}Error`;
    const message =
      typeof failureText === "string" || failures[0] === undefined
        ? undefined
        : failureText(failures[0].error);
    const detail = failures[0] === undefined ? undefined : failureDetail?.(failures[0].error);
    const result = new McpSchema.CallToolResult({
      isError: true,
      structuredContent: {
        error: {
          _tag: errorTag,
          operation,
          failureCount: failures.length,
          ...(message === undefined ? {} : { message }),
          ...detail,
        },
      },
      // Some clients show only the text content and others only structuredContent, so both carry it.
      content: [
        {
          type: "text",
          text:
            detail !== undefined
              ? JSON.stringify({ _tag: errorTag, ...detail })
              : typeof failureText === "string"
                ? failureText
                : (message ?? `${toolName} failed.`),
        },
      ],
    });
    return Effect.logWarning(`${toolName} failed`, {
      operation,
      errorTag,
      failureCount: failures.length,
    }).pipe(Effect.as(result));
  };

/**
 * `McpServer.toolkit` serializes every result as JSON text, which is the wrong
 * shape for a screenshot: the model needs image content.
 */
const registerImageTool = Effect.fn("McpHttpServer.registerImageTool")(function* <
  T extends Tool.Any,
  E,
  R,
>(
  tool: T,
  handle: (payload: Tool.Parameters<T>) => Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  provide: (
    effect: Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  ) => Effect.Effect<
    { readonly encodedResult: unknown },
    E,
    McpInvocationContext.McpInvocationContext
  >,
  operation: string,
  failureText: string | ((error: E) => string),
  failureDetail?: (error: E) => Readonly<Record<string, unknown>> | undefined,
  includeImageFor?: (payload: Tool.Parameters<T>) => boolean,
) {
  const server = yield* McpServer.McpServer;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return provide(handle(payload as Tool.Parameters<T>)).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.matchCauseEffect({
            onFailure: imageToolFailure(tool.name, operation, failureText, failureDetail),
            onSuccess: ({ encodedResult }) => {
              const { screenshot, ...rest } = encodedResult as ImageToolResult;
              const includeImage =
                includeImageFor !== undefined
                  ? includeImageFor(payload as Tool.Parameters<T>)
                  : (payload as { readonly includeImage?: boolean } | undefined)?.includeImage !==
                    false;
              const metadata =
                screenshot === undefined
                  ? rest
                  : {
                      ...rest,
                      screenshot: {
                        mimeType: screenshot.mimeType,
                        width: screenshot.width,
                        height: screenshot.height,
                      },
                    };
              return Effect.succeed(
                new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: metadata,
                  content: [
                    { type: "text", text: JSON.stringify(metadata) },
                    ...(includeImage && screenshot !== undefined
                      ? [
                          {
                            type: "image" as const,
                            data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                            mimeType: screenshot.mimeType,
                          },
                        ]
                      : []),
                  ],
                }),
              );
            },
          }),
        );
      }),
  });
});

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const isDesktopComputerToolFailure = Schema.is(DesktopComputerToolFailure);

const registerHtmlPreview = Effect.fn("McpHttpServer.registerHtmlPreview")(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const built = yield* decodeAsAdvertised(HtmlPreviewToolkit);
  yield* registerImageTool(
    HtmlPreviewTool,
    ({ path, html, width, appearance }) =>
      built
        .handle("html_preview", {
          ...(path === undefined ? {} : { path }),
          ...(html === undefined ? {} : { html }),
          ...(width === undefined ? {} : { width }),
          ...(appearance === undefined ? {} : { appearance }),
        })
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) =>
      effect.pipe(
        Effect.provideService(HtmlRender.HtmlRender, htmlRender),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      ),
    "preview",

    (error) =>
      isOrchestratorMcpFailure(error) || AiError.isAiError(error)
        ? error.message
        : "HTML preview failed.",
  );
});

const registerComputerImages = Effect.fn("McpHttpServer.registerComputerImages")(function* () {
  const services = yield* Effect.context<
    | DesktopComputerLink.DesktopComputerLink
    | ThreadManagementService.ThreadManagementService
    | ServerConfig.ServerConfig
    | FileSystem.FileSystem
    | Path.Path
  >();
  const built = yield* decodeAsAdvertised(ComputerScreenshotToolkit);
  const handle = (
    name: "computer_screenshot" | "computer_fill_form" | "computer_zoom",
    payload: object,
  ) =>
    built.handle(name, payload as Schema.Json).pipe(
      Stream.unwrap,
      Stream.run(Sink.last()),
      Effect.flatMap(Effect.fromOption),
      Effect.filterOrFail(
        (output) => !output.isFailure,
        (output) => output.result,
      ),
    );
  const detail = (error: unknown) =>
    isDesktopComputerToolFailure(error)
      ? Object.fromEntries(
          Object.entries({
            code: error.code,
            message: error.message,
            missing: error.missing,
            recovery: error.recovery,
            engine: error.engine,
            engineMessage: error.engineMessage,
          }).filter(([, value]) => value !== undefined),
        )
      : undefined;
  const errorMessage = (error: unknown) =>
    typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : "Computer control failed.";
  yield* registerImageTool(
    ComputerScreenshotTool,
    (payload) => handle("computer_screenshot", payload),
    (effect) => effect.pipe(Effect.provide(services)),
    "computer",
    errorMessage,
    detail,
    (payload) => payload.include_image !== false,
  );
  yield* registerImageTool(
    ComputerFillFormTool,
    (payload) => handle("computer_fill_form", payload),
    (effect) => effect.pipe(Effect.provide(services)),
    "computer",
    errorMessage,
    detail,
    (payload) => payload.screenshot === true && payload.include_image !== false,
  );
  yield* registerImageTool(
    ComputerZoomTool,
    (payload) => handle("computer_zoom", payload),
    (effect) => effect.pipe(Effect.provide(services)),
    "computer",
    errorMessage,
    detail,
    () => true,
  );
});

/**
 * Tools that hand work to another thread's agent: they create it, message it,
 * steer it, or move context into it. Their events name the receiving agent too.
 */
const HANDOFF_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "create_threads",
  "cox_thread_launch",
  "cox_thread_send",
  "cox_thread_send_attachments",
  "schedule_task",
  "run_scheduled_task_now",
]);

/** Tool actions that hand work over with only a `{ sequence }` result; the input names the thread. */
const INPUT_TARGET_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  cox_queue: new Set(["edit", "promote_to_steer"]),
  cox_pending_request: new Set(["respond"]),
};

/** Tool actions that hand work over and name the receiving thread in their result. */
const RESULT_TARGET_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  cox_thread_transfer: new Set(["fork", "merge_back"]),
};

const hasAction = (
  actions: Readonly<Record<string, ReadonlySet<string>>>,
  tool: string,
  args: unknown,
) =>
  actions[tool]?.has(String((args as { readonly action?: unknown } | null | undefined)?.action)) ===
  true;

const isInputTargetHandoff = (tool: string, args: unknown) =>
  hasAction(INPUT_TARGET_ACTIONS, tool, args);

const resultThreadKeys = ["childThreadId", "targetThreadId", "boundThreadId", "threadId"] as const;

/** Thread ids a handoff tool result names: the thread that received the work. */
const resultThreadIds = (content: unknown): ReadonlyArray<string> => {
  if (typeof content !== "object" || content === null) return [];
  const record = content as Readonly<Record<string, unknown>>;
  if (Array.isArray(record.threads)) return record.threads.flatMap(resultThreadIds);
  const key = resultThreadKeys.find((candidate) => typeof record[candidate] === "string");
  return key === undefined ? [] : [record[key] as string];
};

/**
 * Thread ids that received a handoff. The input's `threadId` is used only after
 * the call succeeded, so it is one the handler already resolved and authorized.
 */
const handoffTargetIds = (
  tool: string,
  args: unknown,
  result: McpSchema.CallToolResult | undefined,
): ReadonlyArray<string> => {
  if (!isInputTargetHandoff(tool, args)) return resultThreadIds(result?.structuredContent);
  if (result === undefined || toolOutcome(result).outcome !== "ok") return [];
  const threadId = (args as { readonly threadId?: unknown } | null | undefined)?.threadId;
  return typeof threadId === "string" ? [threadId] : [];
};

/** Tool analytics must never include IDs, prompts or free text. */
const withToolAnalytics =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* <A, E, R>(registration: Effect.Effect<A, E, R>) {
    const server = yield* McpServer.McpServer;
    const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService);
    if (Option.isNone(analytics)) return yield* registration;
    const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
    const shellOf = (threadId: string) =>
      Option.isNone(threads)
        ? Effect.succeed(null)
        : threads.value
            .getThreadShell(ThreadId.make(threadId))
            .pipe(Effect.orElseSucceed(() => null));
    // Delegation depth: parents walked from the caller, capped.
    const depthOf =
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (thread: AgentThread) {
        let depth = 0;
        let parentId =
          thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
        while (parentId !== null && depth < MAX_REPORTED_DEPTH) {
          depth += 1;
          const parent = yield* shellOf(parentId);
          parentId =
            parent?.lineage.relationshipToParent === "subagent"
              ? parent.lineage.parentThreadId
              : null;
        }
        return depth;
      });
    // Whether the caller's active run was started by a scheduled task.
    const scheduledRunOf = (threadId: string, runId: RunId | null) =>
      Option.isNone(threads) || runId === null
        ? Effect.succeed(false)
        : threads.value
            .getThreadRecords(ThreadId.make(threadId), ["runs", "messages"], {
              runIds: [runId],
              messageRoles: ["user"],
            })
            .pipe(
              Effect.map((records) => {
                const run = records.runs.find((candidate) => candidate.id === runId);
                return records.messages.some(
                  (message) =>
                    message.id === run?.userMessageId && message.scheduledTaskId !== undefined,
                );
              }),
              Effect.orElseSucceed(() => false),
            );
    const record =
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(
        function* (
          tool: string,
          args: unknown,
          result: McpSchema.CallToolResult | undefined,
          durationMs: number,
          errorCode: "invalid_params" | "cancelled" | undefined,
          declaredCode: string | undefined,
        ) {
          const handoff =
            HANDOFF_TOOLS.has(tool) ||
            isInputTargetHandoff(tool, args) ||
            hasAction(RESULT_TARGET_ACTIONS, tool, args);
          const outcome =
            errorCode === undefined
              ? toolOutcome(result, declaredCode)
              : { outcome: "error", errorCode };
          // Agents call status, read, and preview tools in tight loops, so an
          // event per successful call floods analytics. Only failures count there.
          if (!handoff && outcome.outcome === "ok") return;
          // Client credentials (no calling thread) report an unknown caller.
          const invocation = Option.getOrUndefined(
            yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
          )?.thread;
          const providers = Option.isSome(registry) ? yield* registry.value.getProviders : [];
          // Only handoff tools pay for thread lookups; the rest report the
          // caller's provider from the credential.
          const caller =
            handoff && invocation !== undefined
              ? ((yield* shellOf(invocation.threadId)) ?? undefined)
              : undefined;
          const targetIds = handoff
            ? [...new Set(handoffTargetIds(tool, args, result))].filter(
                (threadId) => threadId !== invocation?.threadId,
              )
            : [];
          const targets = yield* Effect.forEach(targetIds, shellOf);
          for (const properties of agentToolProperties({
            tool,
            providers,
            caller,
            ...(invocation === undefined
              ? {}
              : { callerProviderInstanceId: invocation.providerInstanceId }),
            ...(caller === undefined || invocation === undefined
              ? {}
              : {
                  callerDepth: yield* depthOf(caller),
                  callerScheduledRun: yield* scheduledRunOf(
                    invocation.threadId,
                    caller.activeRunId,
                  ),
                }),
            targets: targets.filter((thread) => thread !== null),
            outcome,
            ...(handoff
              ? { settings: handoffSettings(tool, args, result?.structuredContent) }
              : {}),
            durationMs,
          })) {
            yield* analytics.value.record("mcp.tool.invoked", properties);
          }
        },
        (effect, _tool, _args, _result, _durationMs, _errorCode, _declaredCode) =>
          effect.pipe(Effect.ignoreCause),
      );
    const recordingServer = McpServer.McpServer.of({
      ...server,
      addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
        return server.addTool({
          ...options,
          handle:
            /* Request instrumentation already owns the span; keep this helper in that context. */
            Effect.fnUntraced(function* (payload) {
              const startedAt = yield* Clock.currentTimeMillis;
              const declaredFailure: { code?: string } = {};
              return yield* options.handle(payload).pipe(
                Effect.provideService(McpToolAccess.ToolCallFailure, declaredFailure),
                Effect.onExit((exit) => {
                  const result = exit._tag === "Success" ? exit.value : undefined;
                  // A call that asks for input is retried with it, and that call is the one counted.
                  if (isInputRequired(result)) return Effect.void;
                  const errorCode =
                    exit._tag !== "Failure"
                      ? undefined
                      : Cause.hasInterruptsOnly(exit.cause)
                        ? "cancelled"
                        : exit.cause.reasons.some(
                              (reason) =>
                                Cause.isFailReason(reason) && isProxyInvalidParams(reason.error),
                            )
                          ? "invalid_params"
                          : undefined;
                  // Handoff tools look up threads to record; the response must not wait on them.
                  return Clock.currentTimeMillis.pipe(
                    Effect.flatMap((endedAt) =>
                      record(
                        options.tool.name,
                        payload,
                        result,
                        endedAt - startedAt,
                        errorCode,
                        declaredFailure.code,
                      ),
                    ),
                    Effect.forkDetach,
                    Effect.asVoid,
                  );
                }),
              );
            }),
        });
      }),
    });
    return yield* registration.pipe(Effect.provideService(McpServer.McpServer, recordingServer));
  });

/**
 * ACP runtimes and Code Mode wrappers can drop or replace structured MCP tool results on
 * completion. Recording each thread-scoped call's compact result before returning lets adapters
 * recover sent messages, IDs, counts, and error flags without depending on output passthrough.
 */
const SCREENSHOT_TOOLS: ReadonlySet<string> = new Set([
  "preview_snapshot",
  "device_screenshot",
  "html_preview",
]);

/** A screenshot tool's images and details, in the shape an MCP result takes on a tool item. */
const isCallToolResult = Schema.is(McpSchema.CallToolResult);

function screenshotToolOutput(result: unknown): Record<string, unknown> | undefined {
  if (!isCallToolResult(result) || result.isError === true) return undefined;
  const images = result.content.flatMap((block) => {
    if (block.type !== "image") return [];
    const data = Buffer.from(block.data).toString("base64");
    return data.length <= MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH
      ? [{ type: "image", mimeType: block.mimeType, data }]
      : [];
  });
  const details = Predicate.isObject(result.structuredContent)
    ? (result.structuredContent as Record<string, unknown>)
    : undefined;
  if (images.length === 0) return details;
  return {
    content: images.slice(0, MAX_TOOL_OUTPUT_IMAGES),
    ...(details === undefined ? {} : { structuredContent: details }),
  };
}

const withToolResultCapture = Effect.fn("McpHttpServer.withToolResultCapture")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const mcpSessions = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
  if (Option.isNone(mcpSessions)) {
    return yield* registration;
  }
  const capturingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const toolName = options.tool.name;
      // html_render tracks its own path/hash recovery with publish cleanup in HtmlRender.
      if (toolName === HTML_RENDER_TOOL_NAME || toolName === "computer_fill_form") {
        return server.addTool(options);
      }
      return server.addTool({
        ...options,
        // Untraced: withToolSpans already opens a span per tool call.
        handle: Effect.fnUntraced(function* (payload) {
          const scopeOption = yield* Effect.serviceOption(
            McpInvocationContext.McpInvocationContext,
          );
          const thread = Option.getOrUndefined(scopeOption)?.thread;
          const epoch =
            thread === undefined
              ? undefined
              : yield* mcpSessions.value.toolResultEpoch(thread.threadId);
          return yield* options.handle(payload).pipe(
            Effect.onExit(
              Effect.fnUntraced(function* (exit) {
                if (thread === undefined) return;
                if (exit._tag === "Success" && isInputRequired(exit.value)) {
                  return;
                }
                if (exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)) {
                  return;
                }
                const screenshot =
                  exit._tag === "Success" &&
                  SCREENSHOT_TOOLS.has(resolveT3McpToolId(toolName) ?? toolName) &&
                  (yield* mcpSessions.value.areToolResultImagesRecovered(thread.providerInstanceId))
                    ? screenshotToolOutput(exit.value)
                    : undefined;
                const output =
                  exit._tag === "Success"
                    ? (screenshot ?? compactCoxMcpToolOutput(toolName, exit.value))
                    : { isError: true };
                if (output === undefined) return;
                yield* mcpSessions.value.recordToolResult(
                  thread.threadId,
                  toolName,
                  payload,
                  output,
                  { providerSessionId: thread.providerSessionId, epoch },
                );
              }),
            ),
          );
        }),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, capturingServer));
});

const withToolSpans = Effect.fn("McpHttpServer.withToolSpans")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const tracingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const name = options.tool.name;
      return server.addTool({
        ...options,
        handle: (payload) =>
          Effect.useSpan(
            `mcp.tool.${name}`,
            {
              attributes: {
                "rpc.system": "mcp",
                "rpc.method": "tools/call",
                "mcp.tool.name": name,
              },
            },
            () => options.handle(payload),
          ),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, tracingServer));
});

/** `McpServer.registerToolkit` advertises the full codec schema; agents get the compact one. */
const withAdvertisedSchemas = Effect.fn("McpHttpServer.withAdvertisedSchemas")(function* <
  Tools extends Record<string, Tool.Any>,
  A,
  E,
  R,
>(toolkit: Toolkit.Toolkit<Tools>, registration: Effect.Effect<A, E, R>) {
  const server = yield* McpServer.McpServer;
  const tools: Record<string, Tool.Any> = toolkit.tools;
  const advertisingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const tool = tools[options.tool.name];
      return server.addTool(
        tool === undefined
          ? options
          : {
              ...options,
              tool: new McpSchema.Tool({
                ...options.tool,
                inputSchema: advertisedJsonSchema(tool),
              }),
            },
      );
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, advertisingServer));
});

const provideRegistrationServices = <Services>() =>
  McpServer.middleware<{ provides: Services }>()(
    Effect.map(
      Effect.context<Services>(),
      (services) => (effect) =>
        Effect.updateContext(effect, (request: Context.Context<never>) =>
          Context.merge(services, request),
        ),
    ),
  );

export const toolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) =>
  Layer.effectDiscard(
    withToolAnalytics(
      withToolResultCapture(
        withToolSpans(
          withAdvertisedSchemas(toolkit, McpServer.registerToolkit(decodeAsAdvertised(toolkit))),
        ),
      ),
    ),
  ).pipe(
    Layer.provide(
      provideRegistrationServices<
        Exclude<Tool.Requirements<Tools[keyof Tools]>, McpInvocationContext.McpInvocationContext>
      >().layer,
    ),
    Layer.provide(McpServer.McpServer.layer),
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

const imageToolRegistration = <Tools extends Record<string, Tool.Any>, A, E, R, EX, RX>(
  register: Effect.Effect<A, E, R>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) =>
  Layer.effectDiscard(withToolAnalytics(withToolResultCapture(withToolSpans(register)))).pipe(
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

export const layerHtmlToolkit = Layer.mergeAll(
  toolkitRegistration(HtmlRenderToolkit, HtmlHandlers.layerRender),
  imageToolRegistration(registerHtmlPreview(), HtmlHandlers.layerPreview),
).pipe(Layer.provide(HtmlRender.layer));

const layerPreviewStandardToolkitRegistration = toolkitRegistration(
  PreviewStandardToolkit,
  PreviewHandlers.layerStandard,
);

const layerPreviewSnapshotRegistration = imageToolRegistration(
  registerPreviewSnapshot(),
  PreviewHandlers.layerSnapshot,
);

export const layerPreviewToolkit = Layer.mergeAll(
  layerPreviewStandardToolkitRegistration,
  layerPreviewSnapshotRegistration,
);

export const layerOrchestratorToolkit = toolkitRegistration(
  OrchestratorToolkit,
  OrchestratorHandlers.layer,
).pipe(Layer.provide(OrchestratorMcpService.layer), Layer.provide(ThreadMetadataMcpService.layer));

export const layerThreadToolkit = toolkitRegistration(ThreadToolkit, ThreadHandlers.layer).pipe(
  Layer.provide(ThreadProjectMoveMcpService.layer),
);

const layerWorktreeToolkitRegistration = toolkitRegistration(
  WorktreeToolkit,
  WorktreeHandlers.layer,
).pipe(Layer.provide(WorktreeMcpService.layer));

const layerPreviewControlsRegistration = toolkitRegistration(
  PreviewControlsToolkit,
  PreviewControlsHandlers.layer,
);

const layerEnvironmentToolkit = toolkitRegistration(
  EnvironmentToolkit,
  EnvironmentHandlers.layer,
).pipe(Layer.provide(ThreadCommandExecutor.layer));

export const layerProjectRegistration = toolkitRegistration(ProjectToolkit, ProjectHandlers.layer);

const registerScreenshotArtifacts = Effect.fn("McpHttpServer.registerScreenshotArtifacts")(
  function* () {
    const services = yield* Effect.context<
      ServerConfig.ServerConfig | ThreadManagementService.ThreadManagementService
    >();
    const built = yield* decodeAsAdvertised(ScreenshotArtifacts.ArtifactToolkit);
    yield* registerImageTool(
      ScreenshotArtifacts.ArtifactTool,
      (payload) =>
        built.handle("computer_screenshot_artifact", payload as Schema.Json).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.filterOrFail(
            (output) => !output.isFailure,
            (output) => output.result,
          ),
        ),
      (effect) => effect.pipe(Effect.provide(services)),
      "computer",
      (error) =>
        typeof error === "object" && error !== null && "message" in error
          ? String(error.message)
          : "The screenshot artifact is unavailable.",
    );
  },
);

export const layerComputerToolkit = Layer.mergeAll(
  toolkitRegistration(ComputerToolkit, ComputerHandlers.layer),
  toolkitRegistration(BrowserLinkToolkit, layerBrowserLink),
  toolkitRegistration(NativeToolkit, layerNative),
  toolkitRegistration(ComputerProgramToolkit, layerComputerProgram),
  imageToolRegistration(registerComputerImages(), ComputerHandlers.layerScreenshot),
  imageToolRegistration(registerScreenshotArtifacts(), ScreenshotArtifacts.layerArtifact),
);

export const layerAttachmentToolkit = toolkitRegistration(
  AttachmentToolkit,
  AttachmentHandlers.layer,
).pipe(Layer.provide(PendingUploadOwners.layer));

export const layerPullRequestsToolkit = toolkitRegistration(
  PullRequestsToolkit,
  PullRequestsHandlers.layer,
);

export const layerInProcessMcpServer = McpServer.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(
  (effect) =>
    Effect.flatMap(
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      Option.match({
        onNone: () => Effect.die("Provide McpInvocationContext around the in-process MCP call."),
        onSome: (scope) =>
          Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope),
      }),
    ),
  { global: true },
).pipe(Layer.provideMerge(McpServer.McpServer.layer));

export const layerMcpTransport = <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
  McpServer.layerHttp({
    name: "Cox",
    version: packageJson.version,
    path: MCP_HTTP_PATH,
    protocols: [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28],
    allowSessionTermination: true,
    registrations,
  }).pipe(Layer.provide(layerMcpAuthMiddleware));

/** Every tool the T3 MCP server advertises. AgentContextBudget.test.ts measures this set. */
export const layerTools = Layer.mergeAll(
  layerPreviewToolkit,
  layerOrchestratorToolkit,
  layerThreadToolkit,
  toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer),
  layerAttachmentToolkit,
  layerProjectRegistration,
  layerEnvironmentToolkit,
  layerPreviewControlsRegistration,
  layerWorktreeToolkitRegistration,
  layerPullRequestsToolkit,
  layerHtmlToolkit,
  layerComputerToolkit,
);

export const layerWorkflowEvents = Layer.effectDiscard(
  Effect.gen(function* () {
    const annotations = Context.make(
      McpSchema.EnabledWhen,
      McpInvocationContext.hiddenUnlessWorkflowEvents,
    );
    for (const options of (yield* MilestoneEvents.make).workflows) {
      yield* McpServer.registerEvent({ ...options, annotations });
    }
  }),
);

const webhookPrincipal = Effect.serviceOption(McpInvocationContext.McpInvocationContext).pipe(
  Effect.flatMap((scope) => {
    const client = Option.getOrUndefined(scope)?.client;
    return client === undefined
      ? Effect.fail(
          new McpSchema.Forbidden({
            message: "Webhook delivery needs an outside client's sign-in",
          }),
        )
      : Effect.succeed(client.sessionId);
  }),
);

/** Webhooks reach public addresses only, through a client pinned to the address it checked. */
const layerWebhookTransport = Layer.unwrap(
  Effect.gen(function* () {
    const transport = McpWebhookTransport.make(yield* McpWebhookTransport.allowedHosts);
    return Layer.merge(
      Layer.succeed(McpServer.CallbackGuard, {
        allowsPlaintext: transport.allowsPlaintext,
        check: Effect.fn("McpHttpServer.webhookCallbackCheck")(function* (url: URL) {
          return yield* transport
            .check(url)
            .pipe(Effect.mapError((error) => new McpServer.CallbackRejected(error)));
        }),
      }),
      transport.layerClient,
    );
  }).pipe(Effect.orDie),
);

/**
 * Milestones as MCP events (SEP-3415) for outside clients to poll, stream or receive by webhook.
 * Protocol-level, so no thread lists them.
 */
export const layerMilestoneEvents = Layer.effectDiscard(
  Effect.gen(function* () {
    const annotations = Context.make(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);
    for (const options of (yield* MilestoneEvents.make).threads) {
      yield* McpServer.registerEvent({ ...options, annotations });
    }
  }),
).pipe(
  Layer.provide(McpServer.layerEventWebhooks({ principal: webhookPrincipal })),
  Layer.provide(layerWebhookTransport),
);

const isProxyInvalidParams = Schema.is(McpSchema.InvalidParams);
const isProxyInternalError = Schema.is(McpSchema.InternalError);

const PROXY_SEARCH = "cox_tool_search";
const PROXY_CALL = "cox_tool_call";

/**
 * agy requires a display-only `toolSummary` on every MCP call and models copy it into the
 * proxied arguments, where the target tool's strict argument check would reject the call.
 */
const withoutUndeclaredToolSummary = (
  args: Record<string, unknown>,
  inputSchema: unknown,
): Record<string, unknown> => {
  if (!("toolSummary" in args)) return args;
  const properties = Predicate.isObject(inputSchema)
    ? (inputSchema as { readonly properties?: unknown }).properties
    : undefined;
  if (Predicate.isObject(properties) && "toolSummary" in properties) return args;
  const { toolSummary: _toolSummary, ...rest } = args;
  return rest;
};
const directProxyTools = new Set([
  PROXY_SEARCH,
  PROXY_CALL,
  "cox_submit_output",
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "computer_status",
]);

const layerDeferredProxyVisibility = McpServer.visibility(
  Effect.succeed(({ method, target }) =>
    Effect.gen(function* () {
      if (method !== "tools/list") return true;
      const scope = Option.getOrUndefined(
        yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      );
      if (!scope?.deferredProxy) return target !== PROXY_SEARCH && target !== PROXY_CALL;
      return directProxyTools.has(target);
    }),
  ),
  { global: true },
);

const registerDeferredProxy = Effect.gen(function* () {
  const server = yield* McpServer.McpServer;
  const annotations = Context.make(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  );
  const scope = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.withFiber(
      (
        fiber,
      ): Effect.Effect<A, E | McpSchema.InvalidParams, Exclude<R, McpSchema.McpServerClient>> => {
        const invocation = Context.getOrUndefined(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        if (!invocation?.thread || !invocation.deferredProxy) {
          return Effect.fail(
            new McpSchema.InvalidParams({
              message: "This tool requires a Cox deferred MCP session.",
            }),
          );
        }
        const request = Context.getOrUndefined(fiber.context, McpSchema.McpRequestContext);
        const initializePayload = {
          protocolVersion: "2025-06-18" as const,
          capabilities: request?.clientCapabilities ?? {},
          clientInfo: request?.clientInfo ?? { name: "cox", version: packageJson.version },
        };
        const client =
          Context.getOrUndefined(fiber.context, McpSchema.McpServerClient) ??
          McpSchema.McpServerClient.of({
            clientId: 0,
            clientCapabilities: initializePayload.capabilities,
            clientInfo: initializePayload.clientInfo,
            protocolVersion: initializePayload.protocolVersion,
            initializePayload,
            getClient: Effect.die("Stateless MCP requests do not expose a client RPC handle."),
          });
        return effect.pipe(Effect.provideService(McpSchema.McpServerClient, client));
      },
    );
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: PROXY_SEARCH,
      description:
        "Find optional Cox tools by name and get their argument schemas. For desktop control, call Cox computer_status first, then find the needed Cox computer_* action and invoke it through cox_tool_call.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      annotations: { readOnlyHint: true },
    }),
    annotations,
    handle: (payload) =>
      scope(
        Effect.gen(function* () {
          const query: string =
            typeof payload?.query === "string" ? payload.query.trim().toLowerCase() : "";
          if (query.length === 0)
            return yield* new McpSchema.InvalidParams({ message: "query is required." });
          const client = yield* McpSchema.McpServerClient;
          const terms = query.split(/[^a-z0-9_]+/u).filter(Boolean);
          const matches = server.tools
            .flatMap(({ tool, annotations }) => {
              const enabled = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
              if (directProxyTools.has(tool.name) || enabled?.(client.initializePayload) === false)
                return [];
              const name = tool.name.toLowerCase();
              const description = tool.description ?? "";
              const score = terms.reduce(
                (total, term) =>
                  total +
                  (name.includes(term) ? 3 : description.toLowerCase().includes(term) ? 1 : 0),
                0,
              );
              const prefixed = terms.some((term) => name.startsWith(term));
              return score === 0 ? [] : [{ tool, score, prefixed }];
            })
            .sort((a, b) => b.score - a.score || Number(b.prefixed) - Number(a.prefixed));
          const tools: Array<{ name: string; description: string; inputSchema?: unknown }> = [];
          const searchResult = (selected: typeof tools) => {
            const omitted = matches.length - selected.length;
            return omitted === 0
              ? { tools: selected }
              : {
                  tools: selected,
                  notice: `${omitted} matching tools omitted. Search a more specific name.`,
                };
          };
          for (const { tool } of matches.slice(0, 10)) {
            const compact = { name: tool.name, description: tool.description ?? "" };
            const full = { ...compact, inputSchema: tool.inputSchema };
            const size = (item: typeof compact) =>
              Buffer.byteLength(encodeJsonText(searchResult([...tools, item])));
            if (size(full) <= 8000) tools.push(full);
            else if (size(compact) <= 8000) tools.push(compact);
          }
          const result = searchResult(tools);
          return new McpSchema.CallToolResult({
            content: [{ type: "text", text: encodeJsonText(result) }],
            structuredContent: result,
          });
        }),
      ),
  });
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: PROXY_CALL,
      description:
        "Invoke a Cox MCP tool by exact name. Use cox_tool_search to find optional tool schemas.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" }, arguments: { type: "object" } },
        required: ["name"],
      },
      annotations: { readOnlyHint: false, openWorldHint: false },
    }),
    annotations,
    handle: (payload) =>
      scope(
        Effect.gen(function* () {
          const unknownKeys =
            payload && typeof payload === "object" && !Array.isArray(payload)
              ? Object.keys(payload).filter(
                  (key) => key !== "name" && key !== "arguments" && key !== "toolSummary",
                )
              : [];
          if (unknownKeys.length > 0) {
            return yield* new McpSchema.InvalidParams({
              message: unknownArgumentsMessage(unknownKeys, "name, arguments"),
            });
          }
          const name = typeof payload?.name === "string" ? payload.name.trim() : "";
          if (name.length === 0 || name === PROXY_CALL || name === PROXY_SEARCH)
            return yield* new McpSchema.InvalidParams({
              message: "Enter the exact name of a Cox tool.",
            });
          const args = payload?.arguments;
          if (
            args !== undefined &&
            (typeof args !== "object" || args === null || Array.isArray(args))
          )
            return yield* new McpSchema.InvalidParams({
              message: "arguments must be a JSON object.",
            });
          return yield* server
            .callTool({
              name,
              arguments: withoutUndeclaredToolSummary(
                (args as Record<string, unknown> | undefined) ?? {},
                server.tools.find((candidate) => candidate.tool.name === name)?.tool.inputSchema,
              ),
            })
            .pipe(
              Effect.mapError((error) =>
                isProxyInvalidParams(error) || isProxyInternalError(error)
                  ? error
                  : new McpSchema.InternalError({ message: error.message }),
              ),
            );
        }),
      ),
  });
});

export const layerDeferredProxy = Layer.mergeAll(
  Layer.effectDiscard(registerDeferredProxy),
  layerDeferredProxyVisibility,
);

export const layer = layerMcpTransport(
  Layer.mergeAll(
    layerTools,
    layerDeferredProxy,
    layerWorkflowEvents,
    layerMilestoneEvents,
    toolkitRegistration(LocalFeedback.LocalFeedbackToolkit, LocalFeedback.layer),
  ),
);
