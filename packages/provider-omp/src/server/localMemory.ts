// @effect-diagnostics nodeBuiltinImport:off
import type { OmpControlAction, OrchestrationV2OmpControlResult } from "@t3tools/contracts";
import { PiRpcError, type PiRpcSpawnOptions } from "@t3tools/provider-pi/server";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import { constants as NodeFsConstants } from "node:fs";
import { lstat, open, rename, unlink, type FileHandle } from "node:fs/promises";
import * as NodePath from "node:path";
import { redactOmpSensitiveText } from "./subagentExecution.ts";

type LocalMemorySnapshot = NonNullable<OrchestrationV2OmpControlResult["localMemory"]>;
type LocalMemoryAction = Extract<
  OmpControlAction,
  { readonly type: "localMemoryRead" | "localMemoryEdit" }
>;

const LEARNED_FILE = "learned.md";
const SUMMARY_FILE = "memory_summary.md";
const MAX_LEARNED_FILE_BYTES = 256 * 1024;
const MAX_SUMMARY_FILE_BYTES = 1024 * 1024;
const MAX_LEARNED_CONTENT_CHARS = 2000;
const MAX_LEARNED_CONTEXT_CHARS = 400;
const MAX_EDIT_INPUT_CHARS = 16_384;
const O_NOFOLLOW = NodeFsConstants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = NodeFsConstants.O_NONBLOCK ?? 0;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const INVALID_FILE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;
const INVALID_EDIT_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const EDIT_MARKERS = /[<>`]/u;
const EDIT_FENCE = /~~/u;
const CONTEXT_SUFFIX = /^(.*) _\(context: (.*)\)_$/u;

const SECRET_PATTERNS = [
  /npm_[A-Za-z0-9]{30,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AIza[A-Za-z0-9_-]{30,}/g,
];
const SECRET_KEYWORDS = ["password", "secret", "token", "key", "tok", "sk", "pk", "rk"];
const MIN_MIXED_SEGMENT = 12;
const MIN_LETTERS_SEGMENT = 16;
const MIN_JWT_SEGMENT = 16;
const memoryEditLock = Effect.runSync(KeyedLock.make<string>());
const EMPTY_BYTES = Buffer.alloc(0);

const localMemoryError = (detail: string) => new PiRpcError({ operation: "local-memory", detail });
const isPiRpcError = Schema.is(PiRpcError);

const isErrno = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const toPiError = (error: unknown): PiRpcError =>
  isPiRpcError(error) ? error : localMemoryError("Local memory operation failed.");

const isSecretDelimiter = (code: number) => code === 45 || code === 95;

const isCredentialSegment = (length: number, letter: boolean, digit: boolean): boolean => {
  if (!letter && !digit) return false;
  if (letter && digit) return length >= MIN_MIXED_SEGMENT;
  return length >= MIN_LETTERS_SEGMENT;
};

const isTokenChar = (code: number) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  isSecretDelimiter(code);

const keywordStart = (input: string, delimiter: number): number => {
  for (const keyword of SECRET_KEYWORDS) {
    const start = delimiter - keyword.length;
    if (start >= 0 && input.startsWith(keyword, start)) return start;
  }
  return -1;
};

const redactKeywordSecrets = (input: string): string => {
  let out = "";
  let copied = 0;
  let index = 0;
  while (index < input.length) {
    if (!isTokenChar(input.charCodeAt(index))) {
      index++;
      continue;
    }
    const runStart = index;
    let pendingStart = -1;
    let redactStart = -1;
    let length = 0;
    let letter = false;
    let digit = false;
    while (index < input.length && isTokenChar(input.charCodeAt(index))) {
      const current = input.charCodeAt(index);
      if (isSecretDelimiter(current)) {
        if (isCredentialSegment(length, letter, digit) && pendingStart >= 0) {
          redactStart = pendingStart;
          index++;
          while (index < input.length && isTokenChar(input.charCodeAt(index))) index++;
          break;
        }
        if (pendingStart < 0) {
          const start = keywordStart(input, index);
          if (start >= runStart && start >= copied) pendingStart = start;
        }
        length = 0;
        letter = false;
        digit = false;
      } else {
        length++;
        if (current >= 48 && current <= 57) digit = true;
        else letter = true;
      }
      index++;
    }
    if (redactStart < 0 && isCredentialSegment(length, letter, digit) && pendingStart >= 0) {
      redactStart = pendingStart;
    }
    if (redactStart >= 0) {
      out += `${input.slice(copied, redactStart)}[REDACTED]`;
      copied = index;
    }
  }
  return copied === 0 ? input : out + input.slice(copied);
};

const redactJwts = (input: string): string => {
  let out = "";
  let copied = 0;
  let dot = input.indexOf(".");
  while (dot >= 0) {
    let start = dot;
    while (start > copied && isTokenChar(input.charCodeAt(start - 1))) start--;
    let middle = dot + 1;
    while (middle < input.length && isTokenChar(input.charCodeAt(middle))) middle++;
    let end = middle + 1;
    while (end < input.length && isTokenChar(input.charCodeAt(end))) end++;
    const looksLikeJwt =
      dot - start >= MIN_JWT_SEGMENT &&
      input.charCodeAt(middle) === 46 &&
      middle - dot - 1 >= MIN_JWT_SEGMENT &&
      end - middle - 1 >= MIN_JWT_SEGMENT;
    if (looksLikeJwt) {
      out += `${input.slice(copied, start)}[REDACTED]`;
      copied = end;
      dot = input.indexOf(".", end);
      continue;
    }
    dot = input.indexOf(".", dot + 1);
  }
  return copied === 0 ? input : out + input.slice(copied);
};

const redactMemorySecrets = (input: string): string => {
  const redacted = redactOmpSensitiveText(input);
  const primitive = redacted === input ? input : redacted.replaceAll("[redacted]", "[REDACTED]");
  let out = redactJwts(redactKeywordSecrets(primitive));
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out;
};

const sanitizeReadText = (text: string): string => {
  const neutralized = text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/[<>`]/g, "")
    .replace(/~{2,}/g, "~")
    .replace(/\s+/gu, " ")
    .trim();
  return redactMemorySecrets(neutralized);
};

interface MemoryPaths {
  readonly root: string;
  readonly learned: string;
  readonly summary: string;
}

type MemoryRootState =
  | { readonly exists: false }
  | { readonly exists: true; readonly dev: number; readonly ino: number };

interface RegularFileData {
  readonly bytes: Buffer;
  readonly dev: number;
  readonly ino: number;
}

interface LessonLine {
  readonly lineIndex: number;
  readonly indent: string;
  readonly carriage: boolean;
  readonly text: string;
}

const encodeProjectPath = (cwd: string): string => {
  const normalized = process.platform === "win32" ? cwd.toLowerCase() : cwd;
  return `--${normalized.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
};

const resolveMemoryPaths = (options: PiRpcSpawnOptions): MemoryPaths => {
  const rawAgentDir = options.env.PI_CODING_AGENT_DIR;
  if (
    typeof rawAgentDir !== "string" ||
    rawAgentDir.trim().length === 0 ||
    rawAgentDir.includes("\0") ||
    !NodePath.isAbsolute(rawAgentDir.trim())
  ) {
    throw localMemoryError("Local memory requires a trusted absolute agent directory.");
  }
  const rawCwd = options.cwd;
  if (
    typeof rawCwd !== "string" ||
    rawCwd.trim().length === 0 ||
    rawCwd.includes("\0") ||
    !NodePath.isAbsolute(rawCwd)
  ) {
    throw localMemoryError("Local memory requires a trusted absolute workspace directory.");
  }
  const agentDir = NodePath.resolve(rawAgentDir.trim());
  const cwd = NodePath.resolve(rawCwd);
  const root = NodePath.join(agentDir, "memories", encodeProjectPath(cwd));
  return {
    root,
    learned: NodePath.join(root, LEARNED_FILE),
    summary: NodePath.join(root, SUMMARY_FILE),
  };
};

const readDirectory = async (directory: string): Promise<MemoryRootState | undefined> => {
  let info;
  try {
    info = await lstat(directory);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return undefined;
    throw localMemoryError("Local memory location is unavailable.");
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw localMemoryError("Local memory location is invalid.");
  }
  return { exists: true, dev: info.dev, ino: info.ino };
};

const memoryRootState = async (paths: MemoryPaths): Promise<MemoryRootState> => {
  const memories = await readDirectory(NodePath.dirname(paths.root));
  if (memories === undefined) return { exists: false };
  const root = await readDirectory(paths.root);
  return root ?? { exists: false };
};

const readRegularFile = async (
  target: string,
  maxBytes: number,
): Promise<RegularFileData | undefined> => {
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return undefined;
    throw localMemoryError("Local memory file is unavailable.");
  }
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1 || info.size > maxBytes) {
    throw localMemoryError("Local memory file is invalid.");
  }
  let handle: FileHandle | undefined;
  try {
    handle = await open(target, NodeFsConstants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch {
    throw localMemoryError("Local memory file is unavailable.");
  }
  if (handle === undefined) throw localMemoryError("Local memory file is unavailable.");
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.size > maxBytes ||
      opened.dev !== info.dev ||
      opened.ino !== info.ino
    ) {
      throw localMemoryError("Local memory file is invalid.");
    }
    const buffer = Buffer.allocUnsafe(opened.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes || total !== opened.size) {
      throw localMemoryError("Local memory file is invalid.");
    }
    const after = await lstat(target);
    if (
      after.isSymbolicLink() ||
      !after.isFile() ||
      after.nlink !== 1 ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      after.mtimeMs !== opened.mtimeMs ||
      after.ctimeMs !== opened.ctimeMs
    ) {
      throw localMemoryError("Local memory file changed while reading.");
    }
    return { bytes: buffer.subarray(0, total), dev: opened.dev, ino: opened.ino };
  } catch (error) {
    if (isPiRpcError(error)) throw error;
    throw localMemoryError("Local memory file is unavailable.");
  } finally {
    await handle.close().catch(() => undefined);
  }
};

const decodeUtf8 = (bytes: Buffer): string => {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    throw localMemoryError("Local memory file is invalid.");
  }
  if (INVALID_FILE_CONTROL.test(text)) throw localMemoryError("Local memory file is invalid.");
  return text;
};

const revisionOf = (bytes: Buffer | undefined): string =>
  NodeCrypto.createHash("sha256")
    .update(bytes ?? EMPTY_BYTES)
    .digest("hex");

const parseLessons = (
  source: string,
): { readonly lines: readonly string[]; readonly lessons: readonly LessonLine[] } => {
  const lines = source.split("\n");
  const lessons: LessonLine[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? "";
    const carriage = line.endsWith("\r");
    const body = carriage ? line.slice(0, -1) : line;
    const trimmed = body.trimStart();
    if (!trimmed.startsWith("- ")) continue;
    const indent = body.slice(0, body.length - trimmed.length);
    lessons.push({ lineIndex, indent, carriage, text: trimmed.slice(2) });
  }
  return { lines, lessons };
};

const readSummary = async (paths: MemoryPaths): Promise<string | undefined> => {
  const file = await readRegularFile(paths.summary, MAX_SUMMARY_FILE_BYTES);
  if (file === undefined) return undefined;
  const trimmed = decodeUtf8(file.bytes).trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readSnapshot = async (paths: MemoryPaths): Promise<LocalMemorySnapshot> => {
  const root = await memoryRootState(paths);
  if (!root.exists) return { revision: revisionOf(undefined), lessons: [] };
  const learned = await readRegularFile(paths.learned, MAX_LEARNED_FILE_BYTES);
  const source = learned === undefined ? "" : decodeUtf8(learned.bytes);
  const summary = await readSummary(paths);
  const sanitizedSummary = summary === undefined ? undefined : redactMemorySecrets(summary);
  return {
    revision: revisionOf(learned?.bytes),
    lessons: parseLessons(source).lessons.map((lesson) => sanitizeReadText(lesson.text)),
    ...(sanitizedSummary === undefined || sanitizedSummary.length === 0
      ? {}
      : { summary: sanitizedSummary }),
  };
};

const normalizeEditedField = (raw: string, maxChars: number): string | undefined => {
  if (raw.length === 0 || raw.length > MAX_EDIT_INPUT_CHARS) return undefined;
  if (INVALID_EDIT_CHARS.test(raw) || EDIT_MARKERS.test(raw) || EDIT_FENCE.test(raw)) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const collapsed = trimmed.replace(/\s+/gu, " ");
  if (collapsed.length === 0 || collapsed.length > maxChars) return undefined;
  if (redactMemorySecrets(collapsed) !== collapsed) return undefined;
  return collapsed;
};

const splitLessonContext = (
  value: string,
): { readonly content: string; readonly context: string | undefined } => {
  const match = CONTEXT_SUFFIX.exec(value);
  if (match === null) return { content: value, context: undefined };
  return { content: match[1] ?? "", context: match[2] ?? "" };
};

const buildEditedLesson = (original: string, input: string): string => {
  if (input.length === 0 || input.length > MAX_EDIT_INPUT_CHARS) {
    throw localMemoryError(
      "The lesson is empty, too long, or contains unsafe or credential-like text.",
    );
  }
  const incoming = splitLessonContext(input);
  const existing = splitLessonContext(original);
  const content = normalizeEditedField(incoming.content, MAX_LEARNED_CONTENT_CHARS);
  if (content === undefined) {
    throw localMemoryError(
      "The lesson is empty, too long, or contains unsafe or credential-like text.",
    );
  }
  const rawContext = incoming.context ?? existing.context;
  if (rawContext === undefined) return content;
  const context = normalizeEditedField(rawContext, MAX_LEARNED_CONTEXT_CHARS);
  if (context === undefined) {
    throw localMemoryError(
      "The lesson context is empty, too long, or contains unsafe or credential-like text.",
    );
  }
  return `${content} _(context: ${context})_`;
};

const syncDirectory = async (directory: string): Promise<void> => {
  let handle: FileHandle | undefined;
  try {
    handle = await open(directory, NodeFsConstants.O_RDONLY);
    await handle.sync();
  } catch {
    if (handle !== undefined) await handle.close().catch(() => undefined);
    return;
  }
  if (handle !== undefined) await handle.close().catch(() => undefined);
};

const assertFresh = async (
  paths: MemoryPaths,
  root: { readonly exists: true; readonly dev: number; readonly ino: number },
  expectedRevision: string,
  current: RegularFileData,
): Promise<void> => {
  const latest = await readRegularFile(paths.learned, MAX_LEARNED_FILE_BYTES);
  if (
    latest === undefined ||
    revisionOf(latest.bytes) !== expectedRevision ||
    latest.dev !== current.dev ||
    latest.ino !== current.ino
  ) {
    throw localMemoryError("Local memory changed since it was loaded. Reload and try again.");
  }
  const rootNow = await memoryRootState(paths);
  if (!rootNow.exists || rootNow.dev !== root.dev || rootNow.ino !== root.ino) {
    throw localMemoryError("Local memory location changed. Reload and try again.");
  }
};

const writeUpdatedLearned = async (
  paths: MemoryPaths,
  root: { readonly exists: true; readonly dev: number; readonly ino: number },
  expectedRevision: string,
  current: RegularFileData,
  bytes: Buffer,
): Promise<void> => {
  await assertFresh(paths, root, expectedRevision, current);
  let temporary: string | undefined;
  try {
    temporary = NodePath.join(
      paths.root,
      `.${LEARNED_FILE}.${NodeCrypto.randomBytes(12).toString("hex")}.tmp`,
    );
    const handle = await open(
      temporary,
      NodeFsConstants.O_WRONLY | NodeFsConstants.O_CREAT | NodeFsConstants.O_EXCL | O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close().catch(() => undefined);
    }
    await assertFresh(paths, root, expectedRevision, current);
    await rename(temporary, paths.learned);
    temporary = undefined;
    await syncDirectory(paths.root);
  } catch (error) {
    if (isPiRpcError(error)) throw error;
    throw localMemoryError("Local memory could not be saved.");
  } finally {
    if (temporary !== undefined) await unlink(temporary).catch(() => undefined);
  }
};

const editMemory = async (
  paths: MemoryPaths,
  action: Extract<LocalMemoryAction, { readonly type: "localMemoryEdit" }>,
): Promise<LocalMemorySnapshot> => {
  if (
    typeof action.revision !== "string" ||
    action.revision.length === 0 ||
    action.revision.length > 256
  ) {
    throw localMemoryError("The local memory revision is invalid.");
  }
  if (!Number.isSafeInteger(action.index) || action.index < 0) {
    throw localMemoryError("The lesson index is invalid.");
  }
  if (action.content !== null && typeof action.content !== "string") {
    throw localMemoryError("The lesson content is invalid.");
  }
  const root = await memoryRootState(paths);
  if (!root.exists) throw localMemoryError("Local memory lessons are unavailable.");
  const current = await readRegularFile(paths.learned, MAX_LEARNED_FILE_BYTES);
  if (current === undefined) throw localMemoryError("Local memory lessons are unavailable.");
  if (revisionOf(current.bytes) !== action.revision) {
    throw localMemoryError("Local memory changed since it was loaded. Reload and try again.");
  }
  await readSummary(paths);
  const source = decodeUtf8(current.bytes);
  const parsed = parseLessons(source);
  const target = parsed.lessons[action.index];
  if (target === undefined) {
    throw localMemoryError("That lesson no longer exists. Reload and try again.");
  }
  const replacement =
    action.content === null ? undefined : buildEditedLesson(target.text, action.content);
  const dropped = new Set<number>();
  if (replacement !== undefined) {
    for (const lesson of parsed.lessons) {
      if (lesson.lineIndex !== target.lineIndex && lesson.text === replacement) {
        dropped.add(lesson.lineIndex);
      }
    }
  }
  const lines: string[] = [];
  for (let lineIndex = 0; lineIndex < parsed.lines.length; lineIndex++) {
    if (dropped.has(lineIndex)) continue;
    if (lineIndex !== target.lineIndex) {
      lines.push(parsed.lines[lineIndex] ?? "");
      continue;
    }
    if (replacement !== undefined) {
      lines.push(`${target.indent}- ${replacement}${target.carriage ? "\r" : ""}`);
    }
  }
  const nextBytes = Buffer.from(lines.join("\n"), "utf8");
  await writeUpdatedLearned(paths, root, action.revision, current, nextBytes);
  return readSnapshot(paths);
};

export const createOmpLocalMemory = (
  options: PiRpcSpawnOptions,
): ((action: LocalMemoryAction) => Effect.Effect<LocalMemorySnapshot, PiRpcError>) => {
  const resolvePaths = () =>
    Effect.try({
      try: () => resolveMemoryPaths(options),
      catch: toPiError,
    });
  return (action) =>
    Effect.gen(function* () {
      const paths = yield* resolvePaths();
      if (action.type === "localMemoryRead") {
        return yield* Effect.tryPromise({
          try: () => readSnapshot(paths),
          catch: toPiError,
        });
      }
      if (action.type === "localMemoryEdit") {
        return yield* memoryEditLock.withLock(
          paths.learned,
          Effect.tryPromise({
            try: () => editMemory(paths, action),
            catch: toPiError,
          }),
        );
      }
      return yield* localMemoryError("Unsupported local memory action.");
    });
};
