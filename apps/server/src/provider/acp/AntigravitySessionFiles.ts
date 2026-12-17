import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
const decodeSessionMetadata = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.String })),
);

/** Whether `cwd` is the workspace the runtime recorded for the native session; `undefined` when none is readable. */
const sessionWorkspaceMatches = Effect.fnUntraced(function* (input: {
  readonly profileDirectory: string;
  readonly sessionId: string;
  readonly cwd: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.join(
    input.profileDirectory,
    "antigravity-acp",
    "conversations",
    input.sessionId,
  );
  if (!(yield* fs.exists(`${base}.meta`))) return undefined;
  const metadata = yield* fs
    .readFileString(`${base}.meta`)
    .pipe(Effect.flatMap(decodeSessionMetadata));
  return metadata.cwd === input.cwd;
});

/**
 * The runtime binds a session's workspace at session/new and ignores the cwd sent with
 * session/resume, so a session recorded for another workspace cannot be resumed in `cwd`.
 */
export const antigravitySessionBelongsToOtherWorkspace = (input: {
  readonly profileDirectory: string;
  readonly sessionId: string;
  readonly cwd: string;
}) =>
  isNativeSessionId(input.sessionId)
    ? sessionWorkspaceMatches(input).pipe(
        Effect.map((matches) => matches === false),
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(false);

/** Call after the process closes. The unique temporary cwd proves which session we own. */
export const removeAntigravitySessionFiles = Effect.fn("removeAntigravitySessionFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string | undefined;
    readonly cwd: string;
  }) {
    const { sessionId } = input;
    if (sessionId === undefined || !isNativeSessionId(sessionId)) {
      return;
    }
    if ((yield* sessionWorkspaceMatches({ ...input, sessionId })) !== true) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
    const base = path.join(acpDirectory, "conversations", sessionId);
    for (const suffix of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"]) {
      yield* fs.remove(`${base}${suffix}`, { force: true });
    }
    yield* fs.remove(path.join(acpDirectory, "brain", sessionId), {
      recursive: true,
      force: true,
    });
  },
  Effect.catch(() => Effect.logWarning("Could not remove temporary Antigravity session files.")),
);

/** Sweep only private runtimes before launch; Windows does not protect live extracted data files from deletion. */
export const removeAntigravityRuntimeTempDirs = Effect.fn("removeAntigravityRuntimeTempDirs")(
  function* (tempDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(tempDirectory, { recursive: true, force: true });
  },
  Effect.catch(() =>
    Effect.logWarning("Could not remove leftover Antigravity runtime temp files."),
  ),
);
