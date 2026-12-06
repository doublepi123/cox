import {
  OmoMemoryError,
  type OmoMemoryFileEntry,
  type OmoMemoryReadResult,
  type OmoMemoryWriteInput,
  type OmoMemoryWriteResult,
  OMO_MEMORY_MAX_FILE_BYTES,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import type * as ProcessRunner from "../processRunner.ts";

export interface OmoMemoryRepositoryDeps {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runner: ProcessRunner.ProcessRunner["Service"];
}

const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const toMemoryError = (cause: unknown) =>
  new OmoMemoryError({ message: cause instanceof Error ? cause.message : String(cause) });

const category = (folder: string): OmoMemoryFileEntry["category"] => {
  switch (folder) {
    case "system":
    case "notes":
    case "reference":
    case "people":
    case "skills":
      return folder;
    default:
      return "other";
  }
};

const parseMetadata = (content: string) => {
  const lines = frontmatter.exec(content)?.[1]?.split(/\r?\n/) ?? [];
  const description = lines
    .find((line) => /^description\s*:/i.test(line))
    ?.replace(/^description\s*:\s*/i, "")
    .replace(/^['"]|['"]$/g, "")
    .trim();
  return {
    ...(description ? { description } : {}),
    readOnly: lines.some((line) => /^read_only\s*:\s*true\s*$/i.test(line)),
  };
};

const timestamp = (mtime: Option.Option<Date>): Effect.Effect<string, OmoMemoryError> =>
  Option.match(mtime, {
    onNone: () =>
      Effect.fail(new OmoMemoryError({ message: "Could not read the memory file time." })),
    onSome: (value) => Effect.succeed(value.toISOString()),
  });

const pathInput = (value: string): Effect.Effect<string, OmoMemoryError> => {
  if (
    value.includes("\0") ||
    value.startsWith("/") ||
    value.startsWith("\\") ||
    value.split(/[\\/]/).some((part) => part === ".." || part === ".git") ||
    !value.endsWith(".md")
  ) {
    return Effect.fail(
      new OmoMemoryError({
        message: "Memory paths must be relative Markdown files inside the repository.",
      }),
    );
  }
  return Effect.succeed(value.split("\\").join("/"));
};

const symlinkTarget = (fs: FileSystem.FileSystem, target: string) =>
  fs.readLink(target).pipe(Effect.option);

const checkPath = Effect.fn("OmoMemoryRepository.checkPath")(function* (
  deps: OmoMemoryRepositoryDeps,
  root: string,
  relative: string,
  allowMissing: boolean,
) {
  let current = root;
  const segments = relative.split("/");
  for (const [index, segment] of segments.entries()) {
    current = deps.path.join(current, segment);
    if (Option.isSome(yield* symlinkTarget(deps.fs, current))) {
      return yield* new OmoMemoryError({
        message: "Memory paths cannot contain symbolic links.",
      });
    }
    const stat = yield* deps.fs.stat(current).pipe(Effect.option);
    if (Option.isNone(stat)) {
      if (allowMissing && index === segments.length - 1) return current;
      return yield* new OmoMemoryError({ message: "Memory file or directory was not found." });
    }
    if (index < segments.length - 1 && stat.value.type !== "Directory") {
      return yield* new OmoMemoryError({ message: "A memory path parent is not a directory." });
    }
  }
  return current;
});

const ensureRepositoryPath = Effect.fn("OmoMemoryRepository.ensureRepositoryPath")(function* (
  deps: OmoMemoryRepositoryDeps,
  memoryHome: string,
  repoRoot: string,
) {
  yield* deps.fs
    .makeDirectory(memoryHome, { recursive: true, mode: 0o700 })
    .pipe(Effect.mapError(toMemoryError));
  const relative = deps.path.relative(memoryHome, repoRoot);
  if (relative.startsWith("..") || deps.path.isAbsolute(relative)) {
    return yield* new OmoMemoryError({
      message: "The OMO memory repository is outside its memory home.",
    });
  }
  let current = memoryHome;
  for (const segment of relative.split(deps.path.sep)) {
    current = deps.path.join(current, segment);
    if (Option.isSome(yield* symlinkTarget(deps.fs, current))) {
      return yield* new OmoMemoryError({
        message: "The OMO memory repository cannot contain symbolic links.",
      });
    }
    const stat = yield* deps.fs.stat(current).pipe(Effect.option);
    if (Option.isNone(stat)) {
      yield* deps.fs.makeDirectory(current, { mode: 0o700 }).pipe(Effect.mapError(toMemoryError));
    } else if (stat.value.type !== "Directory") {
      return yield* new OmoMemoryError({
        message: "The OMO memory repository path is not a directory.",
      });
    }
  }
});

const runGit = Effect.fn("OmoMemoryRepository.runGit")(
  function* (
    deps: OmoMemoryRepositoryDeps,
    cwd: string,
    args: ReadonlyArray<string>,
    acceptedCodes: ReadonlyArray<number> = [0],
  ) {
    const result = yield* deps.runner.run({
      command: "git",
      args: ["-c", "protocol.allow=never", "-C", cwd, ...args],
      cwd,
    });
    if (result.timedOut || !acceptedCodes.includes(result.code ?? -1)) {
      return yield* new OmoMemoryError({
        message: result.stderr.trim() || "The OMO memory Git operation failed.",
      });
    }
    return result;
  },
  (effect) => effect.pipe(Effect.mapError(toMemoryError)),
);

export const listFiles = Effect.fn("OmoMemoryRepository.listFiles")(
  function* (deps: OmoMemoryRepositoryDeps, repoRoot: string) {
    const files: Array<OmoMemoryFileEntry> = [];
    const pending: Array<{ readonly directory: string; readonly prefix: string }> = [
      { directory: repoRoot, prefix: "" },
    ];
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current) continue;
      const entries = yield* deps.fs
        .readDirectory(current.directory)
        .pipe(Effect.mapError(toMemoryError));
      for (const name of entries) {
        if (name === ".git") continue;
        const relative = current.prefix ? `${current.prefix}/${name}` : name;
        const absolute = deps.path.join(current.directory, name);
        if (Option.isSome(yield* symlinkTarget(deps.fs, absolute))) continue;
        const stat = yield* deps.fs.stat(absolute).pipe(Effect.option);
        if (Option.isNone(stat)) continue;
        if (stat.value.type === "Directory") {
          pending.push({ directory: absolute, prefix: relative });
        } else if (stat.value.type === "File" && name.endsWith(".md")) {
          const content = yield* deps.fs
            .readFileString(absolute)
            .pipe(Effect.mapError(toMemoryError));
          const metadata = parseMetadata(content);
          files.push({
            path: relative,
            category: category(relative.split("/")[0] ?? ""),
            ...(metadata.description === undefined ? {} : { description: metadata.description }),
            size: Number(stat.value.size),
            updatedAt: yield* timestamp(stat.value.mtime),
            readOnly: metadata.readOnly,
          });
        }
      }
    }
    files.sort((left, right) => left.path.localeCompare(right.path));
    return files;
  },
  (effect) => effect.pipe(Effect.mapError(toMemoryError)),
);

export const readFile = Effect.fn("OmoMemoryRepository.readFile")(
  function* (
    deps: OmoMemoryRepositoryDeps,
    repoRoot: string,
    filePath: string,
  ): Effect.fn.Return<OmoMemoryReadResult, OmoMemoryError> {
    const relative = yield* pathInput(filePath);
    const absolute = yield* checkPath(deps, repoRoot, relative, false);
    const [content, stat] = yield* Effect.all([
      deps.fs.readFileString(absolute).pipe(Effect.mapError(toMemoryError)),
      deps.fs.stat(absolute).pipe(Effect.mapError(toMemoryError)),
    ]);
    return {
      path: relative,
      content,
      readOnly: parseMetadata(content).readOnly,
      updatedAt: yield* timestamp(stat.mtime),
    };
  },
  (effect) => effect.pipe(Effect.mapError(toMemoryError)),
);

export const writeFile = Effect.fn("OmoMemoryRepository.writeFile")(
  function* (
    deps: OmoMemoryRepositoryDeps,
    memoryHome: string,
    repoRoot: string,
    input: OmoMemoryWriteInput,
  ): Effect.fn.Return<OmoMemoryWriteResult, OmoMemoryError, FileSystem.FileSystem | Path.Path> {
    const relative = yield* pathInput(input.path);
    if (new TextEncoder().encode(input.content).byteLength > OMO_MEMORY_MAX_FILE_BYTES) {
      return yield* new OmoMemoryError({ message: "The OMO memory file exceeds its size limit." });
    }
    yield* ensureRepositoryPath(deps, memoryHome, repoRoot);
    const gitDirectory = deps.path.join(repoRoot, ".git");
    if (Option.isSome(yield* symlinkTarget(deps.fs, gitDirectory))) {
      return yield* new OmoMemoryError({
        message: "The OMO memory Git directory cannot be a symbolic link.",
      });
    }
    if (Option.isNone(yield* deps.fs.stat(gitDirectory).pipe(Effect.option))) {
      yield* runGit(deps, repoRoot, ["init", "--quiet"]);
    }
    const parts = relative.split("/");
    let parent = repoRoot;
    for (const part of parts.slice(0, -1)) {
      parent = deps.path.join(parent, part);
      const parentStat = yield* deps.fs.stat(parent).pipe(Effect.option);
      if (Option.isNone(parentStat)) {
        yield* deps.fs.makeDirectory(parent, { mode: 0o700 }).pipe(Effect.mapError(toMemoryError));
      } else if (
        Option.isSome(yield* symlinkTarget(deps.fs, parent)) ||
        parentStat.value.type !== "Directory"
      ) {
        return yield* new OmoMemoryError({
          message: "Memory paths cannot contain symbolic links or non-directory parents.",
        });
      }
    }
    const absolute = yield* checkPath(deps, repoRoot, relative, true);
    const previous = yield* deps.fs.readFileString(absolute).pipe(Effect.option);
    if (Option.isSome(previous) && parseMetadata(previous.value).readOnly) {
      return yield* new OmoMemoryError({ message: "This OMO memory file is read-only." });
    }
    if (Option.isSome(previous) && previous.value === input.content) {
      const stat = yield* deps.fs.stat(absolute).pipe(Effect.mapError(toMemoryError));
      return { path: relative, committed: false, updatedAt: yield* timestamp(stat.mtime) };
    }
    yield* writeFileStringAtomically({ filePath: absolute, contents: input.content }).pipe(
      Effect.mapError(toMemoryError),
    );
    yield* runGit(deps, repoRoot, ["add", "--", relative]);
    const staged = yield* runGit(
      deps,
      repoRoot,
      ["diff", "--cached", "--quiet", "--", relative],
      [0, 1],
    );
    const committed = staged.code === 1;
    if (committed) {
      const reason = input.reason || `Update ${relative}`;
      yield* runGit(deps, repoRoot, [
        "-c",
        "user.name=Cox Memory Inspector",
        "-c",
        "user.email=memory@cox.local",
        "commit",
        "--only",
        "-m",
        `${reason}\n\nOmo-Writer: memory-tool`,
        "--",
        relative,
      ]);
    }
    const stat = yield* deps.fs.stat(absolute).pipe(Effect.mapError(toMemoryError));
    return { path: relative, committed, updatedAt: yield* timestamp(stat.mtime) };
  },
  (effect) => effect.pipe(Effect.mapError(toMemoryError)),
);
