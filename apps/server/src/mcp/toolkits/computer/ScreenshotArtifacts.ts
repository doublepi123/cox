// @effect-diagnostics nodeBuiltinImport:off - atomic durable publish and no-follow reads need native fs.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { OrchestratorMcpFailure, type DesktopComputerImage } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const ArtifactId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
);
const isArtifactId = Schema.is(ArtifactId);
const Reference = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024));
const Destination = Schema.Struct({ document: Reference, target: Reference });
const Pending = Schema.Struct({
  ...Destination.fields,
  state: Schema.Literal("inserting"),
});
const Inserted = Schema.Struct({
  ...Destination.fields,
  state: Schema.Literal("inserted"),
  attachment: Reference,
});
const Verified = Schema.Struct({
  ...Destination.fields,
  state: Schema.Literal("verified"),
  attachment: Reference,
  verification: Reference,
});
const Capture = Schema.Struct({
  artifactId: ArtifactId,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  width: Schema.Number,
  height: Schema.Number,
  frameId: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  bytes: Schema.optional(Schema.Number),
});
const Input = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list"), document: Schema.optional(Reference) }),
  Schema.Struct({
    action: Schema.Literal("get"),
    artifact_id: ArtifactId,
    include_image: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("begin"),
    artifact_id: ArtifactId,
    ...Destination.fields,
  }),
  Schema.Struct({
    action: Schema.Literal("inserted"),
    artifact_id: ArtifactId,
    ...Destination.fields,
    attachment: Reference,
  }),
  Schema.Struct({
    action: Schema.Literal("verified"),
    artifact_id: ArtifactId,
    ...Destination.fields,
    attachment: Reference,
    verification: Reference,
  }),
  Schema.Struct({
    action: Schema.Literal("delete"),
    artifact_id: ArtifactId,
    confirm: Schema.Literal(true),
  }),
  Schema.Struct({
    action: Schema.Literal("clear"),
    confirm: Schema.Literal(true),
  }),
]);

type Input = typeof Input.Type;
type Destination = typeof Destination.Type;
type Capture = typeof Capture.Type;
type Pending = typeof Pending.Type;
type Inserted = typeof Inserted.Type;
type Verified = typeof Verified.Type;

const Screenshot = Schema.Struct({
  data: Schema.String,
  mimeType: Schema.Literal("image/png"),
  width: Schema.Number,
  height: Schema.Number,
});
const Description = Schema.Struct({
  ...Capture.fields,
  screenshotPath: Schema.String,
  checkpoint: Schema.Union([
    Schema.Struct({ state: Schema.Literal("captured") }),
    Pending,
    Inserted,
    Verified,
  ]),
  operationKey: Schema.String,
});
const Quota = Schema.Struct({
  maxArtifacts: Schema.Number,
  maxBytes: Schema.Number,
  ttlMs: Schema.Number,
  usedArtifacts: Schema.Number,
  usedBytes: Schema.Number,
});
const Output = Schema.Struct({
  artifact: Schema.optional(Description),
  artifacts: Schema.optional(Schema.Array(Description)),
  mayInsert: Schema.optional(Schema.Boolean),
  screenshot: Schema.optional(Screenshot),
  quota: Schema.optional(Quota),
  deleted: Schema.optional(Schema.Array(ArtifactId)),
  skipped: Schema.optional(Schema.Array(ArtifactId)),
});
export const ArtifactTool = Tool.make("computer_screenshot_artifact", {
  description:
    "Resume an explicitly saved screenshot or its document checkpoint. List recent artifacts (optionally by canonical document ID), or get one by artifact ID; set include_image to true only when you need the preview. For a user-authorized document insertion, begin binds the canonical document and insertion-target identifiers and claims the first attempt. Give the document connector operationKey as its idempotency key or stable marker if supported. If begin returns mayInsert:false or a previous attempt is interrupted, read that same target using the document tool first. If the exact attachment is already there, record inserted (or verified after document read-back) with its stable reference; do not insert again. When no attachment can be found and the previous outcome is unknown, stop unless the connector can guarantee deduplication with the same operationKey. Never record verified without independent read-back at the same target. Delete or clear only after the user explicitly permits deleting private screenshots; artifacts with an in-progress document write are protected. This tool never uploads or edits a document.",
  parameters: Input,
  success: Output,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ServerConfig.ServerConfig,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, () => {
    const fiber = Fiber.getCurrent();
    const scope =
      fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
    return scope?.thread !== undefined && scope.client === undefined;
  });

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHECKPOINT_BYTES = 32 * 1024;
const MAX_ARTIFACTS = 50;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const ARTIFACT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const validPng = (bytes: Buffer) =>
  bytes.length <= MAX_BYTES && bytes.subarray(0, PNG.length).equals(PNG);
export const contentHash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const isFsError = (error: unknown, code: string) =>
  typeof error === "object" && error !== null && "code" in error && error.code === code;

const failure = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
class ArtifactError extends Error {}
class QuotaExceededError extends Error {}
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const authority = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Screenshot artifacts");
  if (scope.client !== undefined)
    return yield* failure("Screenshot artifacts are internal to their Cox thread.");
  const { stateDir } = yield* ServerConfig.ServerConfig;
  return join(
    stateDir,
    "computer-screenshots",
    createHash("sha256")
      .update(encodeJson([scope.environmentId, thread.threadId]))
      .digest("hex"),
  );
});

const requirePrivateDirectory = async (directory: string) => {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || (process.platform !== "win32" && stat.mode & 0o077)) {
    throw new Error("Expected a private artifact directory");
  }
};

const ensureDirectory = async (directory: string) => {
  await fs.mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
    if (!isFsError(error, "EEXIST")) throw error;
  });
  await requirePrivateDirectory(directory);
};

const syncDirectory = async (directory: string) => {
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const writeNew = async (path: string, data: string | Buffer) => {
  const handle = await fs.open(path, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const read = async (path: string, limit: number) => {
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("Unexpected artifact file");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
};

const readRecord = async <A>(path: string, decode: (value: unknown) => A) => {
  const bytes = await read(path, MAX_CHECKPOINT_BYTES).catch((error: unknown) => {
    if (isFsError(error, "ENOENT")) return undefined;
    throw error;
  });
  return bytes === undefined ? undefined : decode(bytes.toString("utf8"));
};

const decodeCapture = Schema.decodeUnknownSync(Schema.fromJsonString(Capture));
const decodePending = Schema.decodeUnknownSync(Schema.fromJsonString(Pending));
const decodeInserted = Schema.decodeUnknownSync(Schema.fromJsonString(Inserted));
const decodeVerified = Schema.decodeUnknownSync(Schema.fromJsonString(Verified));

const pathFor = (root: string, id: string) => join(root, decodeArtifactId(id));
const decodeArtifactId = Schema.decodeUnknownSync(ArtifactId);
const operationKeyFor = (id: string) => `cox-screenshot-${id}`;
const imagePath = (directory: string, id: string) => join(directory, operationKeyFor(id) + ".png");

const publish = async (directory: string, name: string, value: Pending | Inserted | Verified) => {
  const temp = join(directory, randomUUID() + ".tmp");
  try {
    await writeNew(temp, encodeJson(value));
    try {
      await fs.link(temp, join(directory, name));
    } catch (error) {
      if (isFsError(error, "EEXIST")) return false;
      throw error;
    }
    await syncDirectory(directory);
    return true;
  } finally {
    await fs.unlink(temp).catch(() => undefined);
  }
};

const describe = async (root: string, id: string): Promise<typeof Description.Type> => {
  await requirePrivateDirectory(dirname(root));
  await requirePrivateDirectory(root);
  const directory = pathFor(root, id);
  await requirePrivateDirectory(directory);
  const capture = await readRecord(join(directory, "capture.json"), decodeCapture);
  if (!capture || capture.artifactId !== id) throw new Error("Artifact not found");
  const checkpoint = (await readRecord(join(directory, "verified.json"), decodeVerified)) ??
    (await readRecord(join(directory, "inserted.json"), decodeInserted)) ??
    (await readRecord(join(directory, "inserting.json"), decodePending)) ?? {
      state: "captured" as const,
    };
  return {
    ...capture,
    checkpoint,
    operationKey: operationKeyFor(id),
    screenshotPath: imagePath(directory, id),
  };
};

type StoredArtifact = { readonly artifact: typeof Description.Type; readonly bytes: number };
const inProgress = (artifact: typeof Description.Type): boolean =>
  artifact.checkpoint.state === "inserting" || artifact.checkpoint.state === "inserted";
const expired = (artifact: typeof Description.Type, now: number): boolean =>
  now - artifact.createdAt >= ARTIFACT_TTL_MS;
const quotaFor = (entries: ReadonlyArray<StoredArtifact>, usedBytes: number) => ({
  maxArtifacts: MAX_ARTIFACTS,
  maxBytes: MAX_TOTAL_BYTES,
  ttlMs: ARTIFACT_TTL_MS,
  usedArtifacts: entries.length,
  usedBytes,
});
const artifactBytes = async (root: string, artifact: typeof Description.Type): Promise<number> => {
  if (artifact.bytes !== undefined && artifact.bytes >= 0) return artifact.bytes;
  const stat = await fs.stat(imagePath(pathFor(root, artifact.artifactId), artifact.artifactId));
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Unexpected artifact file");
  return stat.size;
};
const removeArtifact = async (root: string, id: string) => {
  await fs.rm(pathFor(root, id), { recursive: true, force: true });
  await syncDirectory(root);
};
const scan = async (
  root: string,
  now: number,
): Promise<{ entries: Array<StoredArtifact>; usedBytes: number }> => {
  try {
    await requirePrivateDirectory(dirname(root));
    await requirePrivateDirectory(root);
  } catch (error) {
    if (isFsError(error, "ENOENT")) return { entries: [], usedBytes: 0 };
    throw error;
  }
  const directory = await fs.opendir(root).catch((error: unknown) => {
    if (isFsError(error, "ENOENT")) return undefined;
    throw error;
  });
  if (!directory) return { entries: [], usedBytes: 0 };
  const names: Array<string> = [];
  for await (const entry of directory) {
    if (entry.isDirectory() && isArtifactId(entry.name)) names.push(entry.name);
  }
  const entries: Array<StoredArtifact> = [];
  let usedBytes = 0;
  for (const name of names) {
    const artifact = await describe(root, name).catch(() => undefined);
    if (!artifact) continue;
    const bytes = await artifactBytes(root, artifact).catch(() => undefined);
    if (bytes === undefined) continue;
    if (expired(artifact, now) && !inProgress(artifact)) {
      await removeArtifact(root, artifact.artifactId);
      continue;
    }
    entries.push({ artifact, bytes });
    usedBytes += bytes;
  }
  entries.sort((left, right) => right.artifact.createdAt - left.artifact.createdAt);
  return { entries, usedBytes };
};
const makeRoom = async (root: string, now: number, incomingBytes: number) => {
  const { entries } = await scan(root, now);
  let count = entries.length;
  let bytes = entries.reduce((total, entry) => total + entry.bytes, 0);
  const removable = entries.filter((entry) => !inProgress(entry.artifact)).reverse();
  for (const entry of removable) {
    if (count < MAX_ARTIFACTS && bytes + incomingBytes <= MAX_TOTAL_BYTES) break;
    await removeArtifact(root, entry.artifact.artifactId);
    count -= 1;
    bytes -= entry.bytes;
  }
  if (count >= MAX_ARTIFACTS || bytes + incomingBytes > MAX_TOTAL_BYTES)
    throw new QuotaExceededError();
};

export const saveScreenshot = Effect.fn("ComputerToolkit.saveScreenshot")(function* (
  image: DesktopComputerImage | undefined,
) {
  if (!image || image.mimeType !== "image/png")
    return { saveError: "No PNG screenshot was captured." };
  if (image.data.length > Math.ceil(MAX_BYTES / 3) * 4) {
    return { saveError: "The screenshot exceeds the private save size limit." };
  }
  const bytes = Buffer.from(image.data, "base64");
  if (!validPng(bytes))
    return { saveError: "The captured data was not a supported PNG screenshot." };
  const root = yield* authority;
  const createdAt = yield* Clock.currentTimeMillis;
  const sha256 = contentHash(bytes);
  return yield* Effect.tryPromise({
    try: async () => {
      await ensureDirectory(dirname(root));
      await ensureDirectory(root);
      await syncDirectory(dirname(dirname(root)));
      await syncDirectory(dirname(root));
      await makeRoom(root, createdAt, bytes.length);
      const artifactId = randomUUID();
      const directory = pathFor(root, artifactId);
      const temp = await fs.mkdtemp(join(root, ".capture-"));
      try {
        await writeNew(imagePath(temp, artifactId), bytes);
        const capture: Capture = {
          artifactId,
          sha256,
          width: image.width,
          height: image.height,
          frameId: image.frameId,
          createdAt,
          bytes: bytes.length,
        };
        await writeNew(join(temp, "capture.json"), encodeJson(capture));
        await syncDirectory(temp);
        await fs.rename(temp, directory);
        await syncDirectory(root);
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
      return { artifactId, sha256, screenshotPath: imagePath(directory, artifactId) };
    },
    catch: (error) => ({
      saveError:
        error instanceof QuotaExceededError
          ? "The private screenshot quota for this thread is full."
          : "Could not save a private screenshot artifact.",
    }),
  }).pipe(Effect.catch((error) => Effect.succeed(error)));
});

const sameDestination = (left: Destination, right: Destination) =>
  left.document === right.document && left.target === right.target;

const list = async (root: string, now: number, document: string | undefined) => {
  const { entries, usedBytes } = await scan(root, now);
  const artifacts = entries
    .map((entry) => entry.artifact)
    .filter(
      (artifact) =>
        document === undefined ||
        (artifact.checkpoint.state !== "captured" && artifact.checkpoint.document === document),
    )
    .slice(0, MAX_ARTIFACTS);
  return { artifacts, quota: quotaFor(entries, usedBytes) };
};

export const handleArtifact = Effect.fn("ComputerToolkit.screenshotArtifact")(function* (
  input: Input,
) {
  const root = yield* authority;
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.tryPromise({
    try: async (): Promise<typeof Output.Type> => {
      if (input.action === "list") return list(root, now, input.document);
      if (input.action === "clear") {
        const { entries } = await scan(root, now);
        const deleted: Array<string> = [];
        const skipped: Array<string> = [];
        for (const { artifact } of entries) {
          if (inProgress(artifact)) {
            skipped.push(artifact.artifactId);
            continue;
          }
          await removeArtifact(root, artifact.artifactId);
          deleted.push(artifact.artifactId);
        }
        const remaining = await scan(root, now);
        return {
          deleted,
          ...(skipped.length > 0 ? { skipped } : {}),
          quota: quotaFor(remaining.entries, remaining.usedBytes),
        };
      }
      const artifact = await describe(root, input.artifact_id);
      const directory = pathFor(root, input.artifact_id);
      if (input.action === "delete") {
        if (inProgress(artifact))
          throw new ArtifactError(
            "The screenshot artifact has an in-progress document write and cannot be deleted.",
          );
        await removeArtifact(root, input.artifact_id);
        const remaining = await scan(root, now);
        return {
          deleted: [artifact.artifactId],
          quota: quotaFor(remaining.entries, remaining.usedBytes),
        };
      }
      if (expired(artifact, now) && !inProgress(artifact)) {
        await removeArtifact(root, input.artifact_id);
        throw new ArtifactError("The screenshot artifact has expired.");
      }
      if (input.action === "get") {
        if (input.include_image !== true) return { artifact };
        const bytes = await read(imagePath(directory, input.artifact_id), MAX_BYTES);
        if (!validPng(bytes) || contentHash(bytes) !== artifact.sha256)
          throw new Error("Screenshot contents changed");
        return {
          artifact,
          screenshot: {
            mimeType: "image/png",
            data: bytes.toString("base64"),
            width: artifact.width,
            height: artifact.height,
          },
        };
      }
      const checkpoint = artifact.checkpoint;
      const destination = { document: input.document, target: input.target };
      if (input.action === "begin") {
        if (checkpoint.state === "captured") {
          const bytes = await read(artifact.screenshotPath, MAX_BYTES);
          if (!validPng(bytes) || contentHash(bytes) !== artifact.sha256)
            throw new Error("Screenshot contents changed");
        }
        const mayInsert =
          checkpoint.state === "captured" &&
          (await publish(directory, "inserting.json", { ...destination, state: "inserting" }));
        const current = await describe(root, input.artifact_id);
        if (
          current.checkpoint.state === "captured" ||
          !sameDestination(current.checkpoint, destination)
        ) {
          throw new Error("Screenshot already bound to another destination");
        }
        return { artifact: current, mayInsert };
      }
      if (checkpoint.state === "captured" || !sameDestination(checkpoint, destination)) {
        throw new Error("No matching document checkpoint");
      }
      if (
        (checkpoint.state === "inserted" || checkpoint.state === "verified") &&
        checkpoint.attachment !== input.attachment
      ) {
        throw new Error("Attachment differs from checkpoint");
      }
      if (checkpoint.state === "inserting") {
        await publish(directory, "inserted.json", {
          ...destination,
          state: "inserted",
          attachment: input.attachment,
        });
      }
      const inserted = await describe(root, input.artifact_id);
      if (
        (inserted.checkpoint.state !== "inserted" && inserted.checkpoint.state !== "verified") ||
        inserted.checkpoint.attachment !== input.attachment
      )
        throw new Error("Attachment differs from checkpoint");
      if (input.action === "verified" && inserted.checkpoint.state !== "verified") {
        await publish(directory, "verified.json", {
          ...destination,
          state: "verified",
          attachment: input.attachment,
          verification: input.verification,
        });
      }
      return { artifact: await describe(root, input.artifact_id) };
    },
    catch: (error) =>
      failure(
        error instanceof ArtifactError
          ? error.message
          : "The private artifact is unavailable or the document checkpoint does not match.",
      ),
  });
});

export const ArtifactToolkit = Toolkit.make(ArtifactTool);
export const layerArtifact = McpToolAccess.toLayer(ArtifactToolkit, {
  computer_screenshot_artifact: McpToolAccess.either(
    (input) => input.action === "get" || input.action === "list",
    McpToolAccess.readsAsCaller(handleArtifact),
    McpToolAccess.actsAsCaller(handleArtifact),
  ),
});
