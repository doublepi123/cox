// @effect-diagnostics nodeBuiltinImport:off - project workflow files require lstat, exclusive creation and no-follow reads.
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** Where a project keeps the workflow files it is willing to run. */
export const PROJECT_WORKFLOWS_LOCATION = path.join(".cox", "workflows");
/** A main workflow file: one name directly in the project's workflows folder. */
export const PROJECT_WORKFLOW_FILE = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;
/** Managed snapshots in the Cox workflows folder use this reserved prefix. */
export const MANAGED_WORKFLOW_PREFIX = "cox-project-";

export const MAX_PROJECT_WORKFLOW_BYTES = 512 * 1024;
export const MAX_PROJECT_WORKFLOW_TREE_BYTES = 4 * 1024 * 1024;
export const MAX_PROJECT_WORKFLOW_FILES = 128;
export const MAX_PROJECT_WORKFLOW_IMPORT_DEPTH = 16;

const CODE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs"] as const;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export class ProjectWorkflowError extends Error {
  override readonly name = "ProjectWorkflowError";
}

export interface ProjectWorkflowDependency {
  readonly file: string;
  readonly source: string;
}

export interface ProjectWorkflowListing {
  readonly file: string;
  readonly source: string;
  readonly fingerprint: string;
  readonly dependencies: ReadonlyArray<ProjectWorkflowDependency>;
  readonly problem?: string;
}

export interface ProjectWorkflowFileState extends ProjectWorkflowListing {
  readonly exists: boolean;
}

interface ImportRef {
  readonly specifier: string;
  readonly start: number;
  readonly end: number;
}

interface ResolvedImport {
  readonly ref: ImportRef;
  /** The main file's name, or a helper's path relative to the project's workflows folder. */
  readonly target: string;
}

export interface ProjectWorkflowNode {
  readonly file: string;
  readonly source: string;
  readonly imports: ReadonlyArray<ResolvedImport>;
}

export interface ProjectWorkflowTree {
  readonly file: string;
  readonly source: string;
  readonly fingerprint: string;
  readonly dependencies: ReadonlyArray<ProjectWorkflowDependency>;
  readonly nodes: ReadonlyArray<ProjectWorkflowNode>;
}

export interface ProjectWorkflowInspection extends ProjectWorkflowTree {
  readonly problem?: string;
}

interface DirectoryLocation {
  readonly root: string;
  readonly directory: string;
  readonly exists: boolean;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function failed(message: string): never {
  throw new ProjectWorkflowError(message);
}

const isWithin = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

const lstatOrNull = async (file: string) => {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return null;
    }
    throw error;
  }
};

const assertDirectory = async (directory: string, rootReal: string, label: string) => {
  const stats = await lstatOrNull(directory);
  if (stats === null) return false;
  if (stats.isSymbolicLink()) failed(`${label} cannot be a symbolic link.`);
  if (!stats.isDirectory()) failed(`${label} is not a folder.`);
  const real = await fs.realpath(directory);
  if (!isWithin(rootReal, real)) failed(`${label} escapes the project folder.`);
  return true;
};

const mkdirExclusive = async (directory: string) => {
  try {
    await fs.mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (!(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EEXIST"
    )) {
      throw error;
    }
  }
};

const locateDirectory = async (root: string, create: boolean): Promise<DirectoryLocation> => {
  if (!path.isAbsolute(root)) failed("The project folder must be an absolute path.");
  const resolved = path.resolve(root);
  const rootStats = await lstatOrNull(resolved);
  if (rootStats === null) failed("The project folder does not exist.");
  if (rootStats.isSymbolicLink()) {
    const target = await fs.stat(resolved).catch(() => null);
    if (target === null || !target.isDirectory()) failed("The project folder is not a folder.");
  } else if (!rootStats.isDirectory()) {
    failed("The project folder is not a folder.");
  }
  const rootReal = await fs.realpath(resolved);
  const cox = path.join(resolved, ".cox");
  const workflowsFolder = path.join(cox, "workflows");
  let coxExists = await assertDirectory(cox, rootReal, "The project's .cox folder");
  if (!coxExists && create) {
    await mkdirExclusive(cox);
    coxExists = await assertDirectory(cox, rootReal, "The project's .cox folder");
  }
  if (!coxExists) return { root: resolved, directory: workflowsFolder, exists: false };
  let workflowsExists = await assertDirectory(
    workflowsFolder,
    rootReal,
    "The project's workflows folder",
  );
  if (!workflowsExists && create) {
    await mkdirExclusive(workflowsFolder);
    workflowsExists = await assertDirectory(
      workflowsFolder,
      rootReal,
      "The project's workflows folder",
    );
  }
  return { root: resolved, directory: workflowsFolder, exists: workflowsExists };
};

export const projectWorkflowDirectory = (root: string) =>
  path.join(path.resolve(root), PROJECT_WORKFLOWS_LOCATION);

export const isProjectWorkflowFile = (file: string) =>
  file.length <= 160 &&
  !file.includes("/") &&
  !file.includes("\\") &&
  !file.includes("\0") &&
  PROJECT_WORKFLOW_FILE.test(file);

const validRelativeFile = (relative: string) => {
  if (
    relative === "" ||
    relative.startsWith("/") ||
    relative.includes("\\") ||
    relative.includes("\0")
  ) {
    return false;
  }
  const parts = relative.split("/");
  return (
    parts.length <= 24 &&
    parts.every(
      (part) =>
        !(part === "." || part === "..") &&
        SEGMENT.test(part) &&
        part.length <= 160 &&
        !(part === "node_modules"),
    ) &&
    PROJECT_WORKFLOW_FILE.test(parts.at(-1) ?? "")
  );
};

const checkPathComponents = async (directoryReal: string, relative: string) => {
  if (!validRelativeFile(relative)) {
    failed(`"${relative}" is not a safe workflow file path.`);
  }
  const parts = relative.split("/");
  let current = directoryReal;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stats = await lstatOrNull(current);
    if (stats === null) return { exists: false as const, file: current };
    if (stats.isSymbolicLink()) {
      failed(`Symbolic links are not allowed in project workflow files: ${relative}.`);
    }
    const last = index === parts.length - 1;
    if (!last && !stats.isDirectory()) {
      failed(`A parent of ${relative} is not a folder.`);
    }
    if (last && !stats.isFile()) {
      failed(`${relative} is not a regular file.`);
    }
  }
  if (!isWithin(directoryReal, await fs.realpath(current))) {
    failed(`${relative} escapes the project's workflows folder.`);
  }
  return { exists: true as const, file: current };
};

const readProjectFile = async (
  directoryReal: string,
  relative: string,
): Promise<{ readonly source: string } | null> => {
  if (!validRelativeFile(relative)) {
    failed(`"${relative}" is not a safe workflow file path.`);
  }
  const checked = await checkPathComponents(directoryReal, relative);
  if (!checked.exists) return null;
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(checked.file, flags);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") {
      failed(`Symbolic links are not allowed in project workflow files: ${relative}.`);
    }
    throw error;
  }
  try {
    const before = await handle.stat();
    if (!before.isFile()) failed(`${relative} is not a regular file.`);
    if (before.size > MAX_PROJECT_WORKFLOW_BYTES) {
      failed(`${relative} is larger than ${MAX_PROJECT_WORKFLOW_BYTES} bytes.`);
    }
    const source = await handle.readFile("utf8");
    const after = await handle.stat();
    if (
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ino !== before.ino
    ) {
      failed(`${relative} changed while it was being read. Refresh and try again.`);
    }
    if (!isWithin(directoryReal, await fs.realpath(checked.file))) {
      failed(`${relative} escapes the project's workflows folder.`);
    }
    return { source };
  } finally {
    await handle.close();
  }
};

interface AstNode {
  readonly type: string;
  readonly start?: number | null;
  readonly end?: number | null;
  readonly [key: string]: unknown;
}

interface BabelParserModule {
  readonly parse: (
    source: string,
    options: {
      readonly sourceType: "module";
      readonly plugins: ReadonlyArray<string>;
      readonly errorRecovery: boolean;
      readonly attachComment: boolean;
      readonly tokens: boolean;
      readonly ranges: boolean;
    },
  ) => { readonly program: unknown };
}

interface ListingBudget {
  bytes: number;
  files: number;
}

class ProjectWorkflowListingError extends ProjectWorkflowError {}

const AST_SKIP_KEYS: Record<string, true> = {
  loc: true,
  extra: true,
  leadingComments: true,
  trailingComments: true,
  innerComments: true,
  comments: true,
  errors: true,
  tokens: true,
};

let parserPromise: Promise<BabelParserModule> | undefined;

const parserModule = (): Promise<BabelParserModule> => {
  parserPromise ??= import("@babel/parser").then(
    (module) => module as unknown as BabelParserModule,
    (error: unknown) => failed(`Could not load the workflow source parser: ${errorText(error)}`),
  );
  return parserPromise;
};

const astNode = (value: unknown): AstNode | undefined => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!("type" in value) || typeof value.type !== "string") return undefined;
  return value as AstNode;
};

const parserPlugins = (file: string): ReadonlyArray<string> => {
  const extension = path.posix.extname(file);
  return extension === ".ts" || extension === ".mts" ? ["typescript"] : [];
};

const literalRef = (value: unknown, source: string, message: string): ImportRef => {
  const node = astNode(value);
  if (node === undefined || node.type !== "StringLiteral") failed(message);
  const { start, end } = node;
  if (typeof start !== "number" || typeof end !== "number") failed(message);
  if (
    end - start < 2 ||
    (source[start] !== '"' && source[start] !== "'") ||
    source[end - 1] !== source[start]
  ) {
    failed(message);
  }
  const specifier = node["value"];
  if (typeof specifier !== "string") failed(message);
  return { specifier, start: start + 1, end: end - 1 };
};

const parseProgram = async (source: string, file: string): Promise<AstNode> => {
  const parser = await parserModule();
  try {
    const parsed = parser.parse(source, {
      sourceType: "module",
      plugins: parserPlugins(file),
      errorRecovery: false,
      attachComment: false,
      tokens: false,
      ranges: false,
    });
    const program = astNode(parsed.program);
    if (program === undefined) failed("The workflow source has no program.");
    return program;
  } catch (error) {
    if (error instanceof ProjectWorkflowError) throw error;
    return failed(`Could not parse workflow source: ${errorText(error)}`);
  }
};

const scanImports = async (source: string, file: string): Promise<Array<ImportRef>> => {
  const program = await parseProgram(source, file);
  const refs: Array<ImportRef> = [];
  const dynamicImport = "Dynamic imports in project workflows must use a string literal path.";
  const dynamicRequire = "require in project workflows must use a string literal path.";
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value as ReadonlyArray<unknown>) visit(child);
      return;
    }
    const node = astNode(value);
    if (node === undefined) return;
    switch (node.type) {
      case "ImportDeclaration":
        refs.push(
          literalRef(
            node["source"],
            source,
            "Imports in project workflows must use a string literal path.",
          ),
        );
        break;
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration": {
        const declarationSource = node["source"];
        if (declarationSource !== null && declarationSource !== undefined) {
          refs.push(
            literalRef(
              declarationSource,
              source,
              "Exports in project workflows must use a string literal path.",
            ),
          );
        }
        break;
      }
      case "TSImportType":
        refs.push(
          literalRef(
            node["argument"],
            source,
            "Type imports in project workflows must use a string literal path.",
          ),
        );
        break;
      case "TSExternalModuleReference":
        refs.push(literalRef(node["expression"], source, dynamicRequire));
        break;
      case "ImportExpression":
        refs.push(literalRef(node["source"], source, dynamicImport));
        break;
      case "CallExpression":
      case "OptionalCallExpression": {
        const callee = astNode(node["callee"]);
        const message =
          callee?.type === "Import"
            ? dynamicImport
            : callee?.type === "Identifier" && callee["name"] === "require"
              ? dynamicRequire
              : undefined;
        if (message !== undefined) {
          const rawArgs = node["arguments"];
          const args = Array.isArray(rawArgs) ? (rawArgs as ReadonlyArray<unknown>) : undefined;
          if (args === undefined || args.length === 0) failed(message);
          refs.push(literalRef(args[0], source, message));
        }
        break;
      }
      case "TaggedTemplateExpression": {
        const tag = astNode(node["tag"]);
        if (tag?.type === "Identifier" && tag["name"] === "require") failed(dynamicRequire);
        break;
      }
      default:
        break;
    }
    for (const key in node) {
      if (AST_SKIP_KEYS[key] === true) continue;
      const child = node[key];
      if (child !== null && typeof child === "object") visit(child);
    }
  };
  visit(program);
  return refs;
};

const unsafeSpecifier = (specifier: string) => {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return "Only relative imports inside the project's workflows folder are allowed.";
  }
  if (
    specifier.includes("\\") ||
    specifier.includes("\0") ||
    specifier.includes("?") ||
    specifier.includes("#")
  ) {
    return "Import paths cannot contain queries, fragments, backslashes or NUL bytes.";
  }
  if (specifier.length > 512) return "Import paths are too long.";
  return undefined;
};

const resolveImport = async (
  directoryReal: string,
  fromRelative: string,
  specifier: string,
): Promise<string> => {
  const unsafe = unsafeSpecifier(specifier);
  if (unsafe !== undefined) failed(`Unsafe import "${specifier}": ${unsafe}`);
  const base = fromRelative.includes("/") ? path.posix.dirname(fromRelative) : "";
  const joined = path.posix.normalize(path.posix.join(base === "." ? "" : base, specifier));
  if (
    joined === "" ||
    joined === "." ||
    joined === ".." ||
    joined.startsWith("../") ||
    joined.startsWith("/") ||
    joined.split("/").some((part) => part === "." || part === "..")
  ) {
    failed(`Unsafe import "${specifier}": it escapes the project's workflows folder.`);
  }
  const hasCodeExtension = CODE_EXTENSIONS.some((extension) => joined.endsWith(extension));
  const candidates = hasCodeExtension
    ? [joined]
    : CODE_EXTENSIONS.map((extension) => `${joined}${extension}`);
  for (const candidate of candidates) {
    if (!validRelativeFile(candidate)) continue;
    const stats = await lstatOrNull(path.join(directoryReal, ...candidate.split("/")));
    if (stats === null) continue;
    if (stats.isSymbolicLink()) {
      failed(`Unsafe import "${specifier}": it points to a symbolic link.`);
    }
    return candidate;
  }
  return failed(
    `Imported file "${specifier}" was not found as a workflow helper in .cox/workflows. Name helpers with .ts, .mts, .js or .mjs.`,
  );
};

export const projectWorkflowFingerprint = (
  file: string,
  source: string,
  dependencies: ReadonlyArray<ProjectWorkflowDependency>,
): string => {
  const sorted = [...dependencies]
    .filter(
      (dependency, index, all) =>
        all.findIndex((entry) => entry.file === dependency.file) === index,
    )
    .toSorted((left, right) => left.file.localeCompare(right.file));
  return sha256(
    JSON.stringify({
      file,
      source,
      dependencies: sorted.map((dependency) => [dependency.file, dependency.source]),
    }),
  );
};

const chargeListingFile = (listing: ListingBudget | undefined) => {
  if (listing === undefined) return;
  if (listing.files >= MAX_PROJECT_WORKFLOW_FILES) {
    throw new ProjectWorkflowListingError(
      `The project has more than ${MAX_PROJECT_WORKFLOW_FILES} workflow files and helpers to inspect at once.`,
    );
  }
  listing.files += 1;
};

const chargeListingBytes = (listing: ListingBudget | undefined, bytes: number) => {
  if (listing === undefined) return;
  listing.bytes += bytes;
  if (listing.bytes > MAX_PROJECT_WORKFLOW_TREE_BYTES) {
    throw new ProjectWorkflowListingError(
      `The project's workflow files and helpers are larger than ${MAX_PROJECT_WORKFLOW_TREE_BYTES} bytes to inspect at once.`,
    );
  }
};

const inspect = async (
  root: string,
  file: string,
  listing?: ListingBudget,
): Promise<ProjectWorkflowInspection> => {
  if (!isProjectWorkflowFile(file)) {
    failed(
      `"${file}" is not a workflow file name. Use letters, digits, dashes, underscores and dots, ending in .ts, .mts, .js or .mjs.`,
    );
  }
  chargeListingFile(listing);
  const location = await locateDirectory(root, false);
  if (!location.exists) failed("The project has no .cox/workflows folder.");
  const directoryReal = await fs.realpath(location.directory);
  const main = await readProjectFile(directoryReal, file);
  if (main === null) failed(`Workflow file "${file}" was not found in .cox/workflows.`);
  const source = main.source;
  const totalBytes = Buffer.byteLength(source, "utf8");
  if (totalBytes > MAX_PROJECT_WORKFLOW_BYTES) {
    failed(`${file} is larger than ${MAX_PROJECT_WORKFLOW_BYTES} bytes.`);
  }
  chargeListingBytes(listing, totalBytes);

  const problems: Array<string> = [];
  const note = (message: string) => {
    if (!problems.includes(message)) problems.push(message);
  };
  const helpers = new Map<string, string>();
  const attempted = new Set<string>();
  const nodes = new Map<string, ProjectWorkflowNode>();
  const pending: Array<{ readonly file: string; readonly depth: number }> = [];
  let treeBytes = totalBytes;
  let queuedFiles = 1;

  const scan = async (relative: string, text: string, depth: number) => {
    let refs: Array<ImportRef>;
    try {
      refs = await scanImports(text, relative);
    } catch (error) {
      note(`${relative}: ${errorText(error)}`);
      refs = [];
    }
    const imports: Array<ResolvedImport> = [];
    for (const ref of refs) {
      let target: string;
      try {
        target = await resolveImport(directoryReal, relative, ref.specifier);
      } catch (error) {
        note(`${relative}: ${errorText(error)}`);
        continue;
      }
      if (target === file) {
        note(
          relative === file
            ? `${relative}: a workflow file cannot import itself.`
            : `${relative}: a helper cannot import the main workflow file.`,
        );
        continue;
      }
      imports.push({ ref, target });
      if (attempted.has(target)) continue;
      if (depth >= MAX_PROJECT_WORKFLOW_IMPORT_DEPTH) {
        failed(
          `${relative}: imports are nested deeper than ${MAX_PROJECT_WORKFLOW_IMPORT_DEPTH} levels.`,
        );
      }
      if (queuedFiles >= MAX_PROJECT_WORKFLOW_FILES) {
        failed(`The workflow tree has more than ${MAX_PROJECT_WORKFLOW_FILES} files.`);
      }
      queuedFiles += 1;
      chargeListingFile(listing);
      attempted.add(target);
      pending.push({ file: target, depth: depth + 1 });
    }
    nodes.set(relative, { file: relative, source: text, imports });
  };

  await scan(file, source, 0);
  while (pending.length > 0) {
    const next = pending.shift()!;
    let helper: { readonly source: string } | null;
    try {
      helper = await readProjectFile(directoryReal, next.file);
    } catch (error) {
      note(`${next.file}: ${errorText(error)}`);
      continue;
    }
    if (helper === null) {
      note(`Imported helper "${next.file}" was not found.`);
      continue;
    }
    const helperBytes = Buffer.byteLength(helper.source, "utf8");
    treeBytes += helperBytes;
    if (treeBytes > MAX_PROJECT_WORKFLOW_TREE_BYTES) {
      failed(`The workflow tree is larger than ${MAX_PROJECT_WORKFLOW_TREE_BYTES} bytes.`);
    }
    chargeListingBytes(listing, helperBytes);
    helpers.set(next.file, helper.source);
    await scan(next.file, helper.source, next.depth);
  }

  const dependencies = [...helpers]
    .map(([dependency, text]) => ({ file: dependency, source: text }))
    .toSorted((left, right) => left.file.localeCompare(right.file));
  const fingerprint = projectWorkflowFingerprint(file, source, dependencies);
  const orderedNodes: Array<ProjectWorkflowNode> = [nodes.get(file)!];
  for (const dependency of dependencies) {
    const node = nodes.get(dependency.file);
    if (node !== undefined && node !== orderedNodes[0]) orderedNodes.push(node);
  }
  return {
    file,
    source,
    fingerprint,
    dependencies,
    nodes: orderedNodes,
    ...(problems.length === 0 ? {} : { problem: problems.join("\n") }),
  };
};

export const inspectProjectWorkflow = (root: string, file: string) => inspect(root, file);

export const readProjectWorkflowTree = async (
  root: string,
  file: string,
): Promise<ProjectWorkflowTree> => {
  const inspected = await inspect(root, file);
  if (inspected.problem !== undefined) failed(inspected.problem);
  return {
    file: inspected.file,
    source: inspected.source,
    fingerprint: inspected.fingerprint,
    dependencies: inspected.dependencies,
    nodes: inspected.nodes,
  };
};

export const inspectProjectWorkflowState = async (
  root: string,
  file: string,
): Promise<ProjectWorkflowFileState> => {
  if (!isProjectWorkflowFile(file)) {
    failed(
      `"${file}" is not a workflow file name. Use letters, digits, dashes, underscores and dots, ending in .ts, .mts, .js or .mjs.`,
    );
  }
  const location = await locateDirectory(root, false);
  if (!location.exists) {
    return { exists: false, file, source: "", fingerprint: "", dependencies: [] };
  }
  const directoryReal = await fs.realpath(location.directory);
  const stats = await lstatOrNull(path.join(directoryReal, file));
  if (stats === null) {
    return { exists: false, file, source: "", fingerprint: "", dependencies: [] };
  }
  if (stats.isSymbolicLink()) {
    failed(`Symbolic links are not allowed in project workflow files: ${file}.`);
  }
  if (!stats.isFile()) failed(`${file} is not a regular file.`);
  const inspected = await inspect(root, file);
  return {
    exists: true,
    file: inspected.file,
    source: inspected.source,
    fingerprint: inspected.fingerprint,
    dependencies: inspected.dependencies,
    ...(inspected.problem === undefined ? {} : { problem: inspected.problem }),
  };
};

export const listProjectWorkflowFiles = async (
  root: string,
): Promise<Array<ProjectWorkflowListing>> => {
  const location = await locateDirectory(root, false);
  if (!location.exists) return [];
  const directoryReal = await fs.realpath(location.directory);
  const entries = (await fs.readdir(directoryReal)).toSorted();
  const files: Array<ProjectWorkflowListing> = [];
  const listing: ListingBudget = { bytes: 0, files: 0 };
  for (const name of entries) {
    if (!isProjectWorkflowFile(name)) continue;
    const stats = await lstatOrNull(path.join(directoryReal, name));
    if (stats === null || stats.isSymbolicLink() || !stats.isFile()) continue;
    try {
      const inspected = await inspect(root, name, listing);
      files.push({
        file: inspected.file,
        source: inspected.source,
        fingerprint: inspected.fingerprint,
        dependencies: inspected.dependencies,
        ...(inspected.problem === undefined ? {} : { problem: inspected.problem }),
      });
    } catch (error) {
      if (error instanceof ProjectWorkflowListingError) throw error;
      files.push({
        file: name,
        source: "",
        fingerprint: "",
        dependencies: [],
        problem: errorText(error),
      });
    }
  }
  return files;
};

export const ensureProjectWorkflowDirectory = async (root: string): Promise<string> => {
  const location = await locateDirectory(root, true);
  return await fs.realpath(location.directory);
};

export const writeProjectWorkflowSource = async (
  root: string,
  file: string,
  source: string,
): Promise<void> => {
  if (!isProjectWorkflowFile(file)) {
    failed(
      `"${file}" is not a workflow file name. Use letters, digits, dashes, underscores and dots, ending in .ts, .mts, .js or .mjs.`,
    );
  }
  if (Buffer.byteLength(source, "utf8") > MAX_PROJECT_WORKFLOW_BYTES) {
    failed(`${file} is larger than ${MAX_PROJECT_WORKFLOW_BYTES} bytes.`);
  }
  const directoryReal = await ensureProjectWorkflowDirectory(root);
  const target = path.join(directoryReal, file);
  const existing = await lstatOrNull(target);
  if (existing?.isSymbolicLink()) {
    failed(`Symbolic links are not allowed in project workflow files: ${file}.`);
  }
  if (existing !== null && !existing.isFile()) failed(`${file} is not a regular file.`);
  const temporary = path.join(directoryReal, `.${file}.tmp-${randomBytes(6).toString("hex")}`);
  try {
    await fs.writeFile(temporary, source, { encoding: "utf8", flag: "wx", mode: 0o600 });
    if (existing !== null) {
      const current = await lstatOrNull(target);
      if (current?.isSymbolicLink()) {
        failed(`Symbolic links are not allowed in project workflow files: ${file}.`);
      }
      await fs.rename(temporary, target);
    } else {
      try {
        await fs.link(temporary, target);
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        if (code === "EEXIST") failed(`${file} changed on disk. Refresh and try again.`);
        try {
          await fs.copyFile(temporary, target, constants.COPYFILE_EXCL);
        } catch (copyError) {
          const copyCode =
            typeof copyError === "object" && copyError !== null && "code" in copyError
              ? copyError.code
              : undefined;
          if (copyCode === "EEXIST") failed(`${file} changed on disk. Refresh and try again.`);
          throw copyError;
        }
      }
    }
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
};

export const managedWorkflowFileName = (
  projectId: string,
  file: string,
  fingerprint: string,
  attempt = 0,
): string => {
  const extension = path.posix.extname(file);
  if (!CODE_EXTENSIONS.includes(extension as (typeof CODE_EXTENSIONS)[number])) {
    failed(`"${file}" is not a workflow file name.`);
  }
  const token = (value: string, limit: number) => {
    const cleaned = value
      .normalize("NFKC")
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, limit);
    return cleaned === "" ? "x" : cleaned;
  };
  const stem = path.posix.basename(file, extension);
  const identity = sha256(`${projectId}\0${file}`).slice(0, 8);
  const content = sha256(fingerprint).slice(0, 12);
  const suffix = attempt > 0 ? `-${attempt}` : "";
  return `${MANAGED_WORKFLOW_PREFIX}${token(projectId, 20)}-${token(stem, 32)}-${identity}-${content}${suffix}${extension}`;
};

export const snapshotDirectoryName = (managedName: string): string => {
  if (
    managedName === "" ||
    path.posix.basename(managedName) !== managedName ||
    !PROJECT_WORKFLOW_FILE.test(managedName)
  ) {
    failed(`"${managedName}" is not a managed workflow file name.`);
  }
  const extension = path.posix.extname(managedName);
  return `${managedName.slice(0, -extension.length)}.snapshot`;
};

export interface ProjectSnapshotSources {
  readonly snapshotDirectoryName: string;
  readonly mainSource: string;
  readonly helpers: ReadonlyArray<ProjectWorkflowDependency>;
}

const rewriteNode = (
  tree: ProjectWorkflowTree,
  node: ProjectWorkflowNode,
  managedName: string,
  snapshotDirectory: string,
) => {
  const current = node.file === tree.file ? managedName : `${snapshotDirectory}/${node.file}`;
  const currentDirectory = path.posix.dirname(current);
  let source = node.source;
  const imports = [...node.imports].toSorted((left, right) => right.ref.start - left.ref.start);
  for (const { ref, target } of imports) {
    const targetPath = target === tree.file ? managedName : `${snapshotDirectory}/${target}`;
    let relative = path.posix.relative(currentDirectory, targetPath);
    if (relative === "") relative = path.posix.basename(targetPath);
    if (!relative.startsWith(".")) relative = `./${relative}`;
    source = source.slice(0, ref.start) + relative + source.slice(ref.end);
  }
  return source;
};

export const projectSnapshotSources = (
  tree: ProjectWorkflowTree,
  managedName: string,
): ProjectSnapshotSources => {
  const snapshotDirectory = snapshotDirectoryName(managedName);
  const mainNode = tree.nodes.find((node) => node.file === tree.file);
  if (mainNode === undefined) failed(`The workflow tree for ${tree.file} has no main file.`);
  const mainSource = rewriteNode(tree, mainNode, managedName, snapshotDirectory);
  const helpers = tree.nodes
    .filter((node) => node.file !== tree.file)
    .map((node) => ({
      file: node.file,
      source: rewriteNode(tree, node, managedName, snapshotDirectory),
    }))
    .toSorted((left, right) => left.file.localeCompare(right.file));
  return { snapshotDirectoryName: snapshotDirectory, mainSource, helpers };
};

const snapshotMatches = async (globalDirectory: string, sources: ProjectSnapshotSources) => {
  const finalDirectory = path.join(globalDirectory, sources.snapshotDirectoryName);
  const stats = await lstatOrNull(finalDirectory);
  if (stats === null || stats.isSymbolicLink() || !stats.isDirectory()) return false;
  const expected = new Map(sources.helpers.map((helper) => [helper.file, helper.source]));
  const seen = new Set<string>();
  const walk = async (relativeDirectory: string): Promise<boolean> => {
    const entries = await fs.readdir(
      path.join(finalDirectory, ...relativeDirectory.split("/").filter(Boolean)),
      {
        withFileTypes: true,
      },
    );
    for (const entry of entries) {
      const relative = relativeDirectory === "" ? entry.name : `${relativeDirectory}/${entry.name}`;
      const absolute = path.join(finalDirectory, ...relative.split("/"));
      const entryStats = await lstatOrNull(absolute);
      if (entryStats === null || entryStats.isSymbolicLink()) return false;
      if (entryStats.isDirectory()) {
        if (entry.name.startsWith(".")) return false;
        if (!(await walk(relative))) return false;
      } else if (entryStats.isFile()) {
        const wanted = expected.get(relative);
        if (wanted === undefined) return false;
        if ((await fs.readFile(absolute, "utf8")) !== wanted) return false;
        seen.add(relative);
      } else {
        return false;
      }
    }
    return true;
  };
  if (!(await walk(""))) return false;
  return seen.size === expected.size;
};

export interface PreparedProjectSnapshot {
  readonly snapshotDirectory: string;
  readonly snapshotDirectoryName: string;
  readonly mainSource: string;
}

export const projectSnapshotMatches = async (
  globalDirectory: string,
  managedName: string,
  tree: ProjectWorkflowTree,
): Promise<boolean> => {
  const sources = projectSnapshotSources(tree, managedName);
  return await snapshotMatches(globalDirectory, sources);
};

const removeDirectoryOrLink = async (target: string) => {
  const stats = await lstatOrNull(target);
  if (stats === null) return;
  if (stats.isSymbolicLink()) {
    await fs.unlink(target);
    return;
  }
  await fs.rm(target, { recursive: true, force: true });
};

export const prepareProjectSnapshot = async (
  globalDirectory: string,
  managedName: string,
  tree: ProjectWorkflowTree,
): Promise<PreparedProjectSnapshot> => {
  const sources = projectSnapshotSources(tree, managedName);
  const finalDirectory = path.join(globalDirectory, sources.snapshotDirectoryName);
  if (await snapshotMatches(globalDirectory, sources)) {
    return {
      snapshotDirectory: finalDirectory,
      snapshotDirectoryName: sources.snapshotDirectoryName,
      mainSource: sources.mainSource,
    };
  }
  await fs.mkdir(globalDirectory, { recursive: true });
  const temporary = path.join(
    globalDirectory,
    `.${sources.snapshotDirectoryName}.tmp-${randomBytes(6).toString("hex")}`,
  );
  try {
    await fs.mkdir(temporary, { recursive: false });
    const directories = new Set<string>();
    for (const helper of sources.helpers) {
      let current = temporary;
      for (const part of helper.file.split("/").slice(0, -1)) {
        current = path.join(current, part);
        if (!directories.has(current)) {
          await fs.mkdir(current, { recursive: false }).catch((error: unknown) => {
            if (!(
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === "EEXIST"
            )) {
              throw error;
            }
          });
          directories.add(current);
        }
      }
      const destination = path.join(temporary, ...helper.file.split("/"));
      await fs.writeFile(destination, helper.source, { encoding: "utf8", flag: "wx" });
    }
    const existing = await lstatOrNull(finalDirectory);
    if (existing !== null) await removeDirectoryOrLink(finalDirectory);
    await fs.rename(temporary, finalDirectory);
  } catch (error) {
    await fs.rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    snapshotDirectory: finalDirectory,
    snapshotDirectoryName: sources.snapshotDirectoryName,
    mainSource: sources.mainSource,
  };
};

export const removeProjectSnapshot = async (
  globalDirectory: string,
  managedName: string,
): Promise<void> => {
  const base = path.resolve(globalDirectory);
  const name = snapshotDirectoryName(managedName);
  const directory = path.join(base, name);
  if (!isWithin(base, directory)) return;
  await removeDirectoryOrLink(directory);
};
