import type {
  DesktopComputerAction,
  DesktopComputerImage,
  DesktopNativeCommand,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const { createHmac, randomBytes, randomUUID } = process.getBuiltinModule("node:crypto");

export const PROGRAM_LIMITS = {
  maxSteps: 40,
  maxExecuted: 256,
  maxBackJumps: 16,
  maxVariables: 16,
  maxWaitMs: 5000,
  defaultTimeoutMs: 30000,
  maxTimeoutMs: 60000,
  checkpointLifetimeMs: 15 * 60_000,
  maxCheckpoints: 64,
} as const;

export const ProgramFailure = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  recovery: Schema.optional(Schema.String),
});
export type ProgramFailure = typeof ProgramFailure.Type;

export const ProgramContinuationToken = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
);

const ProgramStatus = Schema.Literals(["verified", "uncertain", "blocked"]);
type ProgramStatus = typeof ProgramStatus.Type;

export const ProgramReceipt = Schema.Struct({
  step: Schema.Number,
  op: Schema.String,
  status: Schema.Literals(["verified", "uncertain"]),
  scope: Schema.String,
});
type ProgramReceipt = typeof ProgramReceipt.Type;

export const ProgramArtifact = Schema.Struct({
  step: Schema.Number,
  status: Schema.Literals(["saved", "failed"]),
  artifactId: Schema.optional(Schema.String),
  sha256: Schema.optional(Schema.String),
  screenshotPath: Schema.optional(Schema.String),
  saveError: Schema.optional(Schema.String),
});
type ProgramArtifact = typeof ProgramArtifact.Type;

export const ProgramOutcome = Schema.Struct({
  status: ProgramStatus,
  executed: Schema.Number,
  receipts: Schema.Array(ProgramReceipt),
  artifacts: Schema.Array(ProgramArtifact),
  continuationToken: Schema.optional(ProgramContinuationToken),
  failure: Schema.optional(ProgramFailure),
});
export type ProgramOutcome = typeof ProgramOutcome.Type;

const VarName = Schema.String.check(Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/));
const ShortText = Schema.String.check(Schema.isMaxLength(512));
const Text = Schema.String.check(Schema.isMaxLength(2048));
const StringRef = Schema.Union([Text, Schema.Struct({ var: VarName })]);
type StringRef = typeof StringRef.Type;
const NumberRef = Schema.Union([
  Schema.Number.check(Schema.isFinite()),
  Schema.Struct({ var: VarName }),
]);
type NumberRef = typeof NumberRef.Type;
const Scalar = Schema.Union([
  Schema.String.check(Schema.isMaxLength(2048)),
  Schema.Number,
  Schema.Boolean,
]);
const ScalarRef = Schema.Union([Scalar, Schema.Struct({ var: VarName })]);
type ScalarRef = typeof ScalarRef.Type;
const StepIndex = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(63),
);
const WaitTimeout = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(PROGRAM_LIMITS.maxWaitMs),
);
const Delivery = Schema.Literals(["background", "foreground"]);
const Button = Schema.Literals(["left", "right", "middle"]);

const WindowRef = Schema.Union([
  Schema.Struct({ window_id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)) }),
  Schema.Struct({ window_var: VarName }),
]);
type WindowRef = typeof WindowRef.Type;

const ControlQuery = Schema.Struct({
  window: WindowRef,
  role: Schema.optional(ShortText),
  title: Schema.optional(ShortText),
  native_id: Schema.optional(ShortText),
  value: Schema.optional(StringRef),
}).check(
  Schema.makeFilter(
    (query) =>
      query.role !== undefined ||
      query.title !== undefined ||
      query.native_id !== undefined ||
      query.value !== undefined,
  ),
);
type ControlQuery = typeof ControlQuery.Type;
const ControlRef = Schema.Union([Schema.Struct({ control_var: VarName }), ControlQuery]);
type ControlRef = typeof ControlRef.Type;

const Condition = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("window_exists"),
    app: Schema.optional(StringRef),
    title: Schema.optional(StringRef),
  }),
  Schema.Struct({ kind: Schema.Literal("window_identity"), window: WindowRef }),
  Schema.Struct({ kind: Schema.Literal("control_exists"), control: ControlRef }),
  Schema.Struct({ kind: Schema.Literal("var_equals"), var: VarName, value: ScalarRef }),
  Schema.Struct({ kind: Schema.Literal("var_contains"), var: VarName, value: ScalarRef }),
  Schema.Struct({
    kind: Schema.Literal("window_title"),
    window: WindowRef,
    title: StringRef,
  }),
]);
type Condition = typeof Condition.Type;

const FormField = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  role: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  value: StringRef,
});
const FormFields = Schema.Array(FormField).check(Schema.isMinLength(1), Schema.isMaxLength(6));

const nonEmpty = Schema.makeFilter(
  (value: {
    readonly text?: StringRef | undefined;
    readonly html?: StringRef | undefined;
    readonly artifact_id?: StringRef | undefined;
  }) => value.text !== undefined || value.html !== undefined || value.artifact_id !== undefined,
);

export const ProgramStep = Schema.Union([
  Schema.Struct({ op: Schema.Literal("set"), var: VarName, value: ScalarRef }),
  Schema.Struct({
    op: Schema.Literal("windows"),
    var: Schema.optional(VarName),
    app: Schema.optional(StringRef),
    title: Schema.optional(StringRef),
  }),
  Schema.Struct({
    op: Schema.Literal("window"),
    var: VarName,
    app: Schema.optional(StringRef),
    title: Schema.optional(StringRef),
  }).check(Schema.makeFilter((step) => step.app !== undefined || step.title !== undefined)),
  Schema.Struct({ op: Schema.Literal("control"), var: VarName, query: ControlQuery }),
  Schema.Struct({ op: Schema.Literal("assert"), condition: Condition }),
  Schema.Struct({
    op: Schema.Literal("wait"),
    condition: Condition,
    timeout_ms: WaitTimeout,
  }),
  Schema.Struct({
    op: Schema.Literal("wait_change"),
    window: WindowRef,
    timeout_ms: WaitTimeout,
    role: Schema.optional(StringRef),
    title: Schema.optional(StringRef),
    value: Schema.optional(StringRef),
  }),
  Schema.Struct({ op: Schema.Literal("branch"), when: Condition, to: StepIndex }),
  Schema.Struct({ op: Schema.Literal("goto"), to: StepIndex }),
  Schema.Struct({
    op: Schema.Literal("scroll"),
    window: Schema.Struct({ window_var: VarName }),
    x: NumberRef,
    y: NumberRef,
    dx: NumberRef,
    dy: NumberRef,
    delivery: Schema.optional(Delivery),
    expect: Schema.Struct({ kind: Schema.Literal("control_exists"), control: ControlQuery }),
  }).check(
    Schema.makeFilter(
      (step) =>
        "window_var" in step.expect.control.window &&
        step.expect.control.window.window_var === step.window.window_var,
    ),
  ),
  Schema.Struct({
    op: Schema.Literal("click"),
    window: WindowRef,
    x: NumberRef,
    y: NumberRef,
    frame_id: Schema.optional(StringRef),
    button: Schema.optional(Button),
    count: Schema.optional(
      Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(3)),
    ),
    delivery: Schema.optional(Delivery),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("type"),
    window: WindowRef,
    text: StringRef,
    delivery: Schema.optional(Delivery),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("key"),
    window: WindowRef,
    keys: Schema.Array(StringRef).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    delivery: Schema.optional(Delivery),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("drag"),
    window: WindowRef,
    x: NumberRef,
    y: NumberRef,
    to_x: NumberRef,
    to_y: NumberRef,
    frame_id: StringRef,
    button: Schema.optional(Button),
    duration_ms: Schema.optional(
      Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(5000)),
    ),
    delivery: Schema.optional(Delivery),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("hold_keys"),
    window: WindowRef,
    keys: Schema.Array(StringRef).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    duration_ms: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(5000)),
    delivery: Schema.optional(Delivery),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("element"),
    control: ControlRef,
    action: Schema.Literals(["press", "click", "focus", "setValue", "typeText"]),
    value: Schema.optional(StringRef),
    delivery: Schema.optional(Delivery),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("form"),
    window: WindowRef,
    fields: FormFields,
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("menu"),
    delivery: Schema.Literal("foreground"),
    window: WindowRef,
    path: Schema.Array(StringRef).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("apps"),
    var: Schema.optional(VarName),
    query: Schema.optional(StringRef),
  }),
  Schema.Struct({
    op: Schema.Literal("launch"),
    delivery: Schema.Literal("foreground"),
    app: StringRef,
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("window_action"),
    delivery: Schema.Literal("foreground"),
    window: WindowRef,
    action: Schema.Literals([
      "activate",
      "minimize",
      "maximize",
      "restore",
      "move",
      "resize",
      "close",
    ]),
    x: Schema.optional(NumberRef),
    y: Schema.optional(NumberRef),
    width: Schema.optional(NumberRef),
    height: Schema.optional(NumberRef),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({ op: Schema.Literal("displays"), var: Schema.optional(VarName) }),
  Schema.Struct({ op: Schema.Literal("clipboard_read"), var: VarName }),
  Schema.Struct({
    op: Schema.Literal("clipboard_write"),
    text: Schema.optional(StringRef),
    html: Schema.optional(StringRef),
    artifact_id: Schema.optional(StringRef),
    expect: Schema.optional(Condition),
  }).check(nonEmpty),
  Schema.Struct({
    op: Schema.Literal("paste"),
    delivery: Schema.Literal("foreground"),
    window: WindowRef,
    text: Schema.optional(StringRef),
    html: Schema.optional(StringRef),
    artifact_id: Schema.optional(StringRef),
    expect: Schema.optional(Condition),
  }).check(nonEmpty),
  Schema.Struct({
    op: Schema.Literal("file_dialog"),
    delivery: Schema.Literal("foreground"),
    window: WindowRef,
    mode: Schema.Literals(["open", "save", "folder"]),
    name: Schema.optional(StringRef),
    expect: Schema.optional(Condition),
  }),
  Schema.Struct({
    op: Schema.Literal("screenshot"),
    window: WindowRef,
    save: Schema.optional(Schema.Boolean),
    var: Schema.optional(VarName),
  }),
]);
export type ProgramStep = typeof ProgramStep.Type;

export const ComputerProgramInput = Schema.Struct({
  program: Schema.Array(ProgramStep).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PROGRAM_LIMITS.maxSteps),
    Schema.makeFilter((steps) =>
      steps.every((step, index) =>
        step.op === "branch" || step.op === "goto"
          ? step.to < steps.length && step.to !== index
          : true,
      ),
    ),
  ),
  timeout_ms: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(PROGRAM_LIMITS.maxTimeoutMs),
    ),
  ),
  resume_token: Schema.optional(ProgramContinuationToken),
});
export type ComputerProgramInput = typeof ComputerProgramInput.Type;

export interface ProgramStepReply {
  readonly result: unknown;
  readonly image?: DesktopComputerImage;
}

export interface SavedScreenshot {
  readonly artifactId?: string;
  readonly sha256?: string;
  readonly screenshotPath?: string;
  readonly saveError?: string;
}

export interface ProgramDeps<RA = never, RN = never, RS = never> {
  readonly threadId: string;
  readonly action: (
    action: DesktopComputerAction,
  ) => Effect.Effect<ProgramStepReply, ProgramFailure, RA>;
  readonly native: (
    command: DesktopNativeCommand,
  ) => Effect.Effect<ProgramStepReply, ProgramFailure, RN>;
  readonly saveScreenshot: (
    image: DesktopComputerImage,
  ) => Effect.Effect<SavedScreenshot, ProgramFailure, RS>;
}

type Runtime<R> = ProgramDeps<R, R, R> & { settleWindows: boolean };

interface TraceEntry {
  readonly scrollTarget?: WindowBinding;
  readonly step: number;
  readonly op: string;
  state: "verified" | "uncertain";
}

interface CheckpointEntry {
  readonly token: string;
  readonly threadId: string;
  readonly digest: string;
  readonly scope: string;
  readonly trace: ReadonlyArray<TraceEntry>;
  readonly status: "blocked" | "uncertain";
  readonly createdAt: number;
  readonly expiresAt: number;
}

const tokenEntries = new Map<string, CheckpointEntry>();
const latestByThread = new Map<string, CheckpointEntry>();
const activeThreads = new Set<string>();
const checkpointKey = randomBytes(32);

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return "[" + value.map((item) => canonical(item)).join(",") + "]";
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return (
      "{" +
      entries.map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") +
      "}"
    );
  }
  return JSON.stringify(value) ?? "null";
};

const digestProgram = (threadId: string, program: ReadonlyArray<ProgramStep>, timeoutMs: number) =>
  createHmac("sha256", checkpointKey)
    .update(canonical([threadId, program, timeoutMs]))
    .digest("hex");

const scopeOf = (digest: string) => `program:${digest.slice(0, 16)}`;

const failure = (code: string, message: string, recovery?: string): ProgramFailure => ({
  code,
  message,
  ...(recovery === undefined ? {} : { recovery }),
});

type Outcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly failure: ProgramFailure };

const ok = <A>(value: A): Outcome<A> => ({ ok: true, value });
const bad = <A = never>(value: ProgramFailure): Outcome<A> => ({ ok: false, failure: value });
const attempt = <A>(outcome: Outcome<A>): Effect.Effect<A, ProgramFailure> =>
  outcome.ok ? Effect.succeed(outcome.value) : Effect.fail(outcome.failure);

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const normalizeRole = (role: string) => role.toLowerCase().replace(/^ax/, "").replace(/[ _-]/g, "");

const titleStatus = String.raw`(?:saving(?:\s+changes)?(?:\s*(?:\.\.\.|…))?|saved(?:\s+changes)?|unsaved(?:\s+changes)?|modified|edited|dirty|not\s+saved|changes\s+not\s+saved|all\s+changes\s+saved|(?:正在)?保存中(?:\s*(?:\.\.\.|…))?|正在保存(?:\s*(?:\.\.\.|…))?|已保存|保存完成|未保存(?:的?(?:更改|修改))?|已修改|已编辑|修改未保存|有未保存的更改)`;
const titleDecorations: ReadonlyArray<RegExp> = [
  /^\s*[＊*•●✱◆]\s*(?<rest>.+)$/u,
  /^(?<rest>.+?)\s*[＊*•●✱◆]\s*$/u,
  /^(?<rest>.+?)\s*[＊*•●✱◆]\s+[-—–|]\s+.+$/u,
  new RegExp(String.raw`^(?<rest>.+?)\s*[(\[（【]\s*${titleStatus}\s*[)\]）】]\s*$`, "iu"),
  new RegExp(String.raw`^\s*[(\[（【]\s*${titleStatus}\s*[)\]）】]\s*(?<rest>.+)$`, "iu"),
  new RegExp(String.raw`^(?<rest>.+?)\s+[-—–|]\s+${titleStatus}\s*$`, "iu"),
  new RegExp(String.raw`^${titleStatus}\s+[-—–|]\s+(?<rest>.+)$`, "iu"),
];

const normalizeWindowTitle = (title: string) => {
  let current = title;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = titleDecorations.flatMap((pattern) => {
      const match = pattern.exec(current);
      const rest = match?.groups?.rest;
      return rest !== undefined && rest.trim().length > 0 && rest !== current ? [rest] : [];
    })[0];
    if (next === undefined) break;
    current = next;
  }
  return current;
};

const isProtectedNode = (node: Record<string, unknown>) =>
  node.secure === true ||
  node.password === true ||
  [node.role, node.nativeRole].some(
    (part) => typeof part === "string" && /secure|password/i.test(part),
  );

const controlLabel = (node: Record<string, unknown>) => {
  const parts = [node.title, node.description];
  const found = parts.find(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return found?.trim();
};

const controlNativeId = (node: Record<string, unknown>) => {
  const ids = [node.nativeId, node.identifier, node.automationId].filter(
    (value): value is string =>
      typeof value === "string" &&
      value.length >= 1 &&
      value.length <= 160 &&
      value.trim() === value,
  );
  return ids.length > 0 && ids.every((value) => value === ids[0]) ? ids[0] : undefined;
};

const readableValue = (node: Record<string, unknown>) => record(node.evidence)?.value !== "unknown";

const valueMatches = (node: Record<string, unknown>, expected: string) => {
  if (!readableValue(node)) return false;
  if (typeof node.value === "string") return node.value === expected;
  if (node.value === null) return expected === "";
  return false;
};

interface ParsedWindow {
  readonly id: string;
  readonly app: string;
  readonly title: string;
  readonly pid: number;
  readonly processStart: number;
}

interface WindowBinding extends ParsedWindow {
  readonly kind: "window";
}

interface ResolvedControlQuery {
  readonly role?: string;
  readonly title?: string;
  readonly nativeId?: string;
  readonly value?: string;
}

interface ControlBinding {
  readonly kind: "control";
  readonly window: WindowBinding;
  readonly query: ResolvedControlQuery;
}

const parseWindow = (value: unknown): ParsedWindow | undefined => {
  const window = record(value);
  if (!window) return undefined;
  const id = window.id;
  const app = window.app;
  const title = window.title;
  const pid = window.pid;
  const identity = record(window.identity);
  const processStart = window.processStart ?? identity?.processStart;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof app !== "string" ||
    app.trim().length === 0 ||
    typeof title !== "string" ||
    typeof pid !== "number" ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof processStart !== "number" ||
    !Number.isFinite(processStart) ||
    processStart <= 0
  )
    return undefined;
  if (identity?.pid !== undefined && identity.pid !== pid) return undefined;
  if (identity?.windowNumber !== undefined && identity.windowNumber !== id) return undefined;
  return { id, app, title, pid, processStart };
};

const toWindowBinding = (window: ParsedWindow): WindowBinding => ({ kind: "window", ...window });

const parseWindowBinding = (value: unknown): WindowBinding | undefined => {
  const window = parseWindow(value);
  if (!window || record(value)?.kind !== "window") return undefined;
  return toWindowBinding(window);
};

const parseControlBinding = (value: unknown): ControlBinding | undefined => {
  const binding = record(value);
  if (!binding || binding.kind !== "control") return undefined;
  const window = parseWindowBinding(binding.window);
  const query = record(binding.query);
  if (!window || !query) return undefined;
  const role = typeof query.role === "string" ? query.role : undefined;
  const title = typeof query.title === "string" ? query.title : undefined;
  const nativeId = typeof query.nativeId === "string" ? query.nativeId : undefined;
  const queryValue = typeof query.value === "string" ? query.value : undefined;
  if (query.role !== undefined && role === undefined) return undefined;
  if (query.title !== undefined && title === undefined) return undefined;
  if (query.nativeId !== undefined && nativeId === undefined) return undefined;
  if (query.value !== undefined && queryValue === undefined) return undefined;
  if (
    role === undefined &&
    title === undefined &&
    nativeId === undefined &&
    queryValue === undefined
  )
    return undefined;
  return {
    kind: "control",
    window,
    query: {
      ...(role === undefined ? {} : { role }),
      ...(title === undefined ? {} : { title }),
      ...(nativeId === undefined ? {} : { nativeId }),
      ...(queryValue === undefined ? {} : { value: queryValue }),
    },
  };
};

const resolveStringRef = (ref: StringRef, vars: ReadonlyMap<string, unknown>): Outcome<string> => {
  if (typeof ref === "string") return ok(ref);
  const value = vars.get(ref.var);
  if (typeof value !== "string")
    return bad(failure("invalid", `Variable '${ref.var}' is not a string.`));
  if (value.length > 2048) return bad(failure("invalid", `Variable '${ref.var}' is too long.`));
  return ok(value);
};

const resolveNumberRef = (ref: NumberRef, vars: ReadonlyMap<string, unknown>): Outcome<number> => {
  if (typeof ref === "number")
    return Number.isFinite(ref) ? ok(ref) : bad(failure("invalid", "A number is not finite."));
  const value = vars.get(ref.var);
  if (typeof value !== "number" || !Number.isFinite(value))
    return bad(failure("invalid", `Variable '${ref.var}' is not a finite number.`));
  return ok(value);
};

const resolveScalarRef = (
  ref: ScalarRef,
  vars: ReadonlyMap<string, unknown>,
): Outcome<string | number | boolean> => {
  if (typeof ref === "string" || typeof ref === "number" || typeof ref === "boolean")
    return ok(ref);
  const value = vars.get(ref.var);
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return ok(value);
  return bad(failure("invalid", `Variable '${ref.var}' is not a scalar.`));
};

const setVariable = (vars: Map<string, unknown>, name: string, value: unknown): Outcome<void> => {
  if (!vars.has(name) && vars.size >= PROGRAM_LIMITS.maxVariables)
    return bad(failure("invalid", "The program uses too many variables."));
  vars.set(name, value);
  return ok(undefined);
};

const matchesWindowFilter = (window: ParsedWindow, app?: string, title?: string) =>
  (app === undefined || window.app.toLowerCase().includes(app.toLowerCase())) &&
  (title === undefined || window.title.toLowerCase().includes(title.toLowerCase()));

const fetchWindows = <R>(
  deps: Runtime<R>,
  boundId?: string,
): Effect.Effect<{ readonly parsed: ReadonlyArray<ParsedWindow> }, ProgramFailure, R> =>
  Effect.gen(function* () {
    // Always enumerate live windows. Only discovery and the first read after a write
    // need the extra macOS settling delay.
    const reply = yield* deps.action(
      boundId !== undefined && !deps.settleWindows
        ? { kind: "windows", recheckWindowId: boundId }
        : { kind: "windows" },
    );
    deps.settleWindows = false;
    if (!Array.isArray(reply.result))
      return yield* Effect.fail(failure("invalid", "The window list was not available."));
    return {
      parsed: reply.result
        .map(parseWindow)
        .filter((window): window is ParsedWindow => window !== undefined),
    };
  });

const currentWindow = <R>(
  id: string,
  expected: WindowBinding | undefined,
  deps: Runtime<R>,
): Effect.Effect<WindowBinding, ProgramFailure, R> =>
  Effect.gen(function* () {
    const { parsed } = yield* fetchWindows(deps, expected?.id);
    const matches = parsed.filter((window) => window.id === id);
    if (matches.length !== 1)
      return yield* Effect.fail(
        failure(
          expected === undefined ? "not-found" : "stale-ref",
          "The selected window is no longer available. Locate it again.",
          "Call computer_windows or re-run the program with a fresh window locator.",
        ),
      );
    const current = matches[0]!;
    if (
      expected !== undefined &&
      (current.app !== expected.app ||
        current.pid !== expected.pid ||
        current.processStart !== expected.processStart ||
        normalizeWindowTitle(current.title) !== normalizeWindowTitle(expected.title))
    )
      return yield* Effect.fail(
        failure(
          "stale-ref",
          "The window identity changed. No action was sent to the new window.",
          "Locate the window again before continuing.",
        ),
      );
    return toWindowBinding(current);
  });

const resolveWindowRef = <R>(
  ref: WindowRef,
  vars: ReadonlyMap<string, unknown>,
  deps: Runtime<R>,
): Effect.Effect<WindowBinding, ProgramFailure, R> =>
  Effect.gen(function* () {
    if ("window_id" in ref) return yield* currentWindow(ref.window_id, undefined, deps);
    const binding = parseWindowBinding(vars.get(ref.window_var));
    if (!binding)
      return yield* Effect.fail(
        failure("invalid", `Variable '${ref.window_var}' is not a window.`),
      );
    return yield* currentWindow(binding.id, binding, deps);
  });

interface ResolvedControl {
  readonly window: WindowBinding;
  readonly query: ResolvedControlQuery;
  readonly ref: string;
  readonly node: Record<string, unknown>;
}

const controlMatches = (node: Record<string, unknown>, query: ResolvedControlQuery) => {
  const role = query.role;
  if (
    role !== undefined &&
    ![node.role, node.nativeRole].some(
      (part) => typeof part === "string" && normalizeRole(part) === normalizeRole(role),
    )
  )
    return false;
  if (query.title !== undefined && controlLabel(node) !== query.title.trim()) return false;
  if (query.nativeId !== undefined && controlNativeId(node) !== query.nativeId) return false;
  if (query.value !== undefined && !valueMatches(node, query.value)) return false;
  return true;
};

const findControl = <R>(
  window: WindowBinding,
  query: ResolvedControlQuery,
  deps: Runtime<R>,
): Effect.Effect<ResolvedControl | undefined, ProgramFailure, R> =>
  Effect.gen(function* () {
    const limit = query.nativeId === undefined ? 20 : 12;
    const action: DesktopComputerAction = {
      kind: "uiTree",
      windowId: window.id,
      ...(query.role === undefined ? {} : { role: query.role }),
      ...(query.title === undefined ? {} : { title: query.title }),
      // Native substring filtering drops null AX values even for an empty needle.
      // Let controlMatches check empty values and reject unknown evidence locally.
      ...(query.value === undefined || query.value === "" ? {} : { value: query.value }),
      ...(query.nativeId === undefined ? {} : { includeNativeId: true }),
      limit,
    };
    const reply = yield* deps.action(action);
    if (!Array.isArray(reply.result))
      return yield* Effect.fail(
        failure("ax-not-found", "The window's accessibility tree could not be read."),
      );
    if (reply.result.length >= limit)
      return yield* Effect.fail(
        failure(
          "ax-not-found",
          "The control query has too many matches to prove uniqueness.",
          "Narrow the control selector.",
        ),
      );
    const matches: Array<{ readonly ref: string; readonly node: Record<string, unknown> }> = [];
    for (const raw of reply.result) {
      const node = record(raw);
      if (!node || !controlMatches(node, query)) continue;
      if (isProtectedNode(node))
        return yield* Effect.fail(failure("protected", "The selected control is protected."));
      const ref = node.ref;
      if (typeof ref !== "string" || ref.length === 0)
        return yield* Effect.fail(
          failure("stale-ref", "The selected control has no fresh reference."),
        );
      matches.push({ ref, node });
    }
    if (matches.length === 0) return undefined;
    if (matches.length > 1)
      return yield* Effect.fail(
        failure(
          "ax-not-found",
          "The control selector matched more than one element.",
          "Narrow the control selector.",
        ),
      );
    return { window, query, ...matches[0]! };
  });

const resolveControl = <R>(
  controlRef: ControlRef,
  vars: ReadonlyMap<string, unknown>,
  deps: Runtime<R>,
): Effect.Effect<ResolvedControl | undefined, ProgramFailure, R> =>
  Effect.gen(function* () {
    if ("control_var" in controlRef) {
      const binding = parseControlBinding(vars.get(controlRef.control_var));
      if (!binding)
        return yield* Effect.fail(
          failure("invalid", `Variable '${controlRef.control_var}' is not a control.`),
        );
      const window = yield* currentWindow(binding.window.id, binding.window, deps);
      return yield* findControl(window, binding.query, deps);
    }
    const window = yield* resolveWindowRef(controlRef.window, vars, deps);
    const role =
      controlRef.role === undefined
        ? undefined
        : yield* attempt(resolveStringRef(controlRef.role, vars));
    const title =
      controlRef.title === undefined
        ? undefined
        : yield* attempt(resolveStringRef(controlRef.title, vars));
    const nativeId =
      controlRef.native_id === undefined
        ? undefined
        : yield* attempt(resolveStringRef(controlRef.native_id, vars));
    const value =
      controlRef.value === undefined
        ? undefined
        : yield* attempt(resolveStringRef(controlRef.value, vars));
    return yield* findControl(
      window,
      {
        ...(role === undefined ? {} : { role }),
        ...(title === undefined ? {} : { title }),
        ...(nativeId === undefined ? {} : { nativeId }),
        ...(value === undefined ? {} : { value }),
      },
      deps,
    );
  });

const evaluateCondition = <R>(
  condition: Condition,
  vars: ReadonlyMap<string, unknown>,
  deps: Runtime<R>,
): Effect.Effect<boolean, ProgramFailure, R> =>
  Effect.gen(function* () {
    switch (condition.kind) {
      case "window_exists": {
        const app =
          condition.app === undefined
            ? undefined
            : yield* attempt(resolveStringRef(condition.app, vars));
        const title =
          condition.title === undefined
            ? undefined
            : yield* attempt(resolveStringRef(condition.title, vars));
        const { parsed } = yield* fetchWindows(deps);
        return parsed.some((window) => matchesWindowFilter(window, app, title));
      }
      case "window_identity": {
        yield* resolveWindowRef(condition.window, vars, deps);
        return true;
      }
      case "control_exists": {
        const control = yield* resolveControl(condition.control, vars, deps);
        return control !== undefined;
      }
      case "var_equals": {
        const expected = yield* attempt(resolveScalarRef(condition.value, vars));
        const actual = vars.get(condition.var);
        return actual === expected;
      }
      case "var_contains": {
        const expected = yield* attempt(resolveScalarRef(condition.value, vars));
        const actual = vars.get(condition.var);
        if (typeof actual === "string") return actual.includes(String(expected));
        if (Array.isArray(actual))
          return actual.some((item) => {
            const entry = record(item);
            if (!entry) return item === expected;
            return Object.values(entry).some((value) => value === expected);
          });
        return false;
      }
      case "window_title": {
        const expected = yield* attempt(resolveStringRef(condition.title, vars));
        const window = yield* resolveWindowRef(condition.window, vars, deps);
        return normalizeWindowTitle(window.title.trim()) === normalizeWindowTitle(expected.trim());
      }
    }
  });

const WRITE_OPS = new Set<ProgramStep["op"]>([
  "scroll",
  "click",
  "type",
  "key",
  "drag",
  "hold_keys",
  "element",
  "form",
  "menu",
  "launch",
  "window_action",
  "clipboard_write",
  "paste",
  "file_dialog",
]);

type WriteStep = Extract<
  ProgramStep,
  {
    readonly op:
      | "scroll"
      | "click"
      | "type"
      | "key"
      | "drag"
      | "hold_keys"
      | "element"
      | "form"
      | "menu"
      | "launch"
      | "window_action"
      | "clipboard_write"
      | "paste"
      | "file_dialog";
  }
>;

const isWriteStep = (step: ProgramStep): step is WriteStep => WRITE_OPS.has(step.op);

const CERTAIN_NO_EFFECT = new Set([
  "not-found",
  "stale-frame",
  "stale-ref",
  "invalid",
  "permission",
  "disabled",
  "declined",
  "background-unavailable",
  "control-required",
  "unavailable",
  "protected",
  "capture-failed",
  "ax-not-found",
  "ax-unsupported",
  "busy",
  "screen-locked",
  "capability_denied",
  "invalid_request",
]);

const uncertainFailure = (code: string) => !CERTAIN_NO_EFFECT.has(code);

const markVerified = (trace: Array<TraceEntry>) => {
  for (const entry of trace) if (entry.state === "uncertain") entry.state = "verified";
};

const observesTarget = (condition: Condition) =>
  condition.kind !== "var_equals" && condition.kind !== "var_contains";

const receiptsOf = (trace: ReadonlyArray<TraceEntry>, scope: string): Array<ProgramReceipt> =>
  trace.map((entry) => ({
    step: entry.step,
    op: entry.op,
    status: entry.state,
    scope,
  }));

const removeToken = (token: string) => {
  const entry = tokenEntries.get(token);
  if (!entry) return;
  tokenEntries.delete(token);
  if (latestByThread.get(entry.threadId) === entry) latestByThread.delete(entry.threadId);
};

const cleanupCheckpoints = (now: number) => {
  for (const [token, entry] of tokenEntries) {
    if (entry.expiresAt <= now) removeToken(token);
  }
};

const evictOldest = () => {
  let oldest: CheckpointEntry | undefined;
  for (const entry of tokenEntries.values()) {
    if (!oldest || entry.createdAt < oldest.createdAt) oldest = entry;
  }
  if (oldest) removeToken(oldest.token);
};

type StepDecision =
  | { readonly kind: "continue" }
  | { readonly kind: "jump"; readonly to: number }
  | { readonly kind: "stop"; readonly failure: ProgramFailure };

const continueStep: StepDecision = { kind: "continue" };
const stopStep = (value: ProgramFailure): StepDecision => ({ kind: "stop", failure: value });

export const executeProgram = <RA = never, RN = never, RS = never>(
  input: ComputerProgramInput,
  deps: ProgramDeps<RA, RN, RS>,
): Effect.Effect<ProgramOutcome, never, RA | RN | RS> =>
  Effect.gen(function* () {
    const runtime: Runtime<RA | RN | RS> = { ...deps, settleWindows: true };
    const timeoutMs = input.timeout_ms ?? PROGRAM_LIMITS.defaultTimeoutMs;
    const digest = digestProgram(deps.threadId, input.program, timeoutMs);
    const scope = scopeOf(digest);
    const startedAt = yield* Clock.currentTimeMillis;
    const deadline = startedAt + timeoutMs;
    cleanupCheckpoints(startedAt);

    if (activeThreads.has(deps.threadId))
      return {
        status: "blocked",
        executed: 0,
        receipts: [],
        artifacts: [],
        failure: failure(
          "busy",
          "This thread already has a computer program running. Wait for it to finish.",
        ),
      };

    let resumedToken: string | undefined;
    let initialTrace: Array<TraceEntry> = [];
    let traceScope = scope;

    if (input.resume_token !== undefined) {
      const token = input.resume_token;
      const found = tokenEntries.get(token);
      if (!found)
        return {
          status: "blocked",
          executed: 0,
          receipts: [],
          artifacts: [],
          failure: failure(
            "stale-ref",
            "This continuation token is not available for this program.",
            "Inspect the target. If no action was dispatched, start the program again without a token.",
          ),
        };
      if (found.expiresAt <= startedAt) {
        removeToken(token);
        return {
          status: "blocked",
          executed: 0,
          receipts: [],
          artifacts: [],
          failure: failure(
            "stale-ref",
            "This continuation token has expired.",
            "Inspect the target before starting over; do not repeat dispatched actions.",
          ),
        };
      }
      if (found.threadId !== deps.threadId || found.digest !== digest)
        return {
          status: "blocked",
          executed: 0,
          receipts: [],
          artifacts: [],
          failure: failure(
            "stale-ref",
            "This continuation token belongs to a different thread, program, or timeout.",
            "Pass the exact original program and thread with its continuation token.",
          ),
        };
      resumedToken = token;
      initialTrace = found.trace.map((entry) => ({ ...entry }));
      traceScope = found.scope;
    } else {
      const prior = latestByThread.get(deps.threadId);
      if (prior) {
        if (prior.trace.length > 0)
          return {
            status: prior.status,
            executed: 0,
            receipts: receiptsOf(prior.trace, prior.scope),
            artifacts: [],
            continuationToken: prior.token,
            failure: failure(
              "stale-ref",
              "This thread has an interrupted program. Pass its continuation token instead of starting over.",
              "Inspect the target, then resume with the same program and continuation token.",
            ),
          };
        removeToken(prior.token);
      }
    }

    activeThreads.add(deps.threadId);
    return yield* Effect.gen(function* () {
      const vars = new Map<string, unknown>();
      let frame: { window: WindowBinding; id: string; width: number; height: number } | undefined;
      const trace = initialTrace;
      const replayTotal = trace.length;
      let replayIndex = 0;
      const artifacts: Array<ProgramArtifact> = [];
      const backJumps = new Map<number, number>();
      let executed = 0;
      let pc = 0;

      const persistFailure = Effect.fn("persistFailure")(function* (value: ProgramFailure) {
        const status: "blocked" | "uncertain" = trace.some((entry) => entry.state === "uncertain")
          ? "uncertain"
          : "blocked";
        const now = yield* Clock.currentTimeMillis;
        if (resumedToken !== undefined) removeToken(resumedToken);
        cleanupCheckpoints(now);
        if (tokenEntries.size >= PROGRAM_LIMITS.maxCheckpoints) evictOldest();
        const token = randomUUID();
        const entry: CheckpointEntry = {
          token,
          threadId: deps.threadId,
          digest,
          scope,
          trace: trace.map((item) => ({ ...item })),
          status,
          createdAt: now,
          expiresAt: now + PROGRAM_LIMITS.checkpointLifetimeMs,
        };
        tokenEntries.set(token, entry);
        latestByThread.set(deps.threadId, entry);
        return {
          status,
          executed,
          receipts: receiptsOf(trace, scope),
          artifacts,
          continuationToken: token,
          failure: value,
        } satisfies ProgramOutcome;
      });

      const checkLimits = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (now > deadline)
          return yield* Effect.fail(
            failure(
              "timeout",
              "The program deadline was exceeded. No further actions were sent.",
              "Inspect the target before continuing with a continuation token.",
            ),
          );
        if (executed >= PROGRAM_LIMITS.maxExecuted)
          return yield* Effect.fail(
            failure(
              "invalid",
              "The program exceeded its execution limit.",
              "Split the work into smaller programs with explicit assertions.",
            ),
          );
      });

      const dispatchWrite = (
        step: WriteStep,
        stepIndex: number,
        effect: Effect.Effect<ProgramStepReply, ProgramFailure, RA | RN | RS>,
      ): Effect.Effect<StepDecision, ProgramFailure, RA | RN | RS> =>
        Effect.gen(function* () {
          const scrollTarget =
            step.op === "scroll" ? parseWindowBinding(vars.get(step.window.window_var)) : undefined;
          const receipt: TraceEntry = {
            step: stepIndex,
            op: step.op,
            state: "uncertain",
            ...(scrollTarget ? { scrollTarget } : {}),
          };
          runtime.settleWindows = true;
          const result = yield* Effect.result(effect);
          if (result._tag === "Failure") {
            if (uncertainFailure(result.failure.code)) trace.push(receipt);
            return stopStep(result.failure);
          }
          const reply = result.success;
          if (step.op === "form") {
            const formResult = record(reply.result);
            if (formResult?.status === "blocked") {
              const rawFailure = record(formResult.failure);
              const reported = failure(
                typeof rawFailure?.code === "string" ? rawFailure.code : "ax-action-failed",
                typeof rawFailure?.message === "string"
                  ? rawFailure.message
                  : "The form could not be completed.",
                typeof rawFailure?.recovery === "string" ? rawFailure.recovery : undefined,
              );
              if (formResult.mayHaveChanged === true) trace.push(receipt);
              return stopStep(reported);
            }
            if (formResult !== undefined && formResult.status !== "completed")
              return yield* Effect.fail(failure("invalid", "The form result was not recognized."));
          }
          const report = record(reply.result);
          const disposition = record(report?.disposition);
          const delivery =
            typeof disposition?.delivery === "string" ? disposition.delivery : undefined;
          if (delivery === "not_delivered")
            return stopStep(
              failure(
                "background-unavailable",
                "The action was not delivered to the target.",
                "Use a background-safe action or stop. Never escalate automatically.",
              ),
            );
          if (delivery === "delivery_uncertain" || delivery === "unknown") {
            trace.push(receipt);
            return stopStep(
              failure(
                "input-failed",
                "The action may have reached the target, but delivery could not be confirmed.",
                "Inspect the target before continuing; do not automatically repeat the action.",
              ),
            );
          }
          trace.push(receipt);
          if (step.expect !== undefined) {
            let verified = yield* evaluateCondition(step.expect, vars, runtime);
            if (
              !verified &&
              step.op === "scroll" &&
              (yield* Clock.currentTimeMillis) + 150 < deadline
            ) {
              yield* Effect.sleep(150);
              yield* checkLimits;
              verified = yield* evaluateCondition(step.expect, vars, runtime);
            }
            if (!verified)
              return yield* Effect.fail(
                failure(
                  "stale-ref",
                  "The postcondition was not verified after the action.",
                  "Inspect the target before continuing; do not repeat the action blindly.",
                ),
              );
            if (observesTarget(step.expect)) receipt.state = "verified";
          }
          return continueStep;
        });

      const runStep = (
        step: ProgramStep,
        stepIndex: number,
      ): Effect.Effect<StepDecision, ProgramFailure, RA | RN | RS> =>
        Effect.gen(function* () {
          const previousFrame = frame;
          frame = undefined;
          if (isWriteStep(step) && replayIndex < replayTotal) {
            const expected = trace[replayIndex]!;
            replayIndex += 1;
            if (expected.step !== stepIndex || expected.op !== step.op)
              return yield* Effect.fail(
                failure(
                  "stale-ref",
                  "The program path changed; no further actions were sent.",
                  "Re-read the target and start only with actions that can be verified.",
                ),
              );
            if (step.op === "scroll") {
              const binding = parseWindowBinding(vars.get(step.window.window_var));
              if (!binding || !expected.scrollTarget || binding.id !== expected.scrollTarget.id)
                return yield* Effect.fail(
                  failure("stale-ref", "The original scroll window changed."),
                );
              yield* currentWindow(binding.id, expected.scrollTarget, runtime);
            }
            if (expected.state === "uncertain" && step.expect !== undefined) {
              const verified = yield* evaluateCondition(step.expect, vars, runtime);
              if (!verified)
                return yield* Effect.fail(
                  failure(
                    "stale-ref",
                    "The interrupted action's postcondition was not verified; it was not repeated.",
                    "Inspect the target and assert the expected state before continuing.",
                  ),
                );
              if (observesTarget(step.expect)) expected.state = "verified";
            }
            return continueStep;
          }
          if (
            isWriteStep(step) &&
            trace.slice(0, replayTotal).some((entry) => entry.state === "uncertain")
          )
            return yield* Effect.fail(
              failure(
                "stale-ref",
                "A previously interrupted action still needs verification before another action can be sent.",
                "Inspect the target and assert the postcondition first.",
              ),
            );

          const resolveText = (ref: StringRef) => attempt(resolveStringRef(ref, vars));
          const putVariable = (name: string, value: unknown) =>
            attempt(setVariable(vars, name, value));

          switch (step.op) {
            case "set": {
              const value = yield* attempt(resolveScalarRef(step.value, vars));
              yield* putVariable(step.var, value);
              return continueStep;
            }
            case "windows": {
              const app = step.app === undefined ? undefined : yield* resolveText(step.app);
              const title = step.title === undefined ? undefined : yield* resolveText(step.title);
              const { parsed } = yield* fetchWindows(runtime);
              const matches = parsed
                .filter((window) => matchesWindowFilter(window, app, title))
                .map(toWindowBinding);
              if (step.var !== undefined) yield* putVariable(step.var, matches);
              return continueStep;
            }
            case "window": {
              const app = step.app === undefined ? undefined : yield* resolveText(step.app);
              const title = step.title === undefined ? undefined : yield* resolveText(step.title);
              const { parsed } = yield* fetchWindows(runtime);
              const matches = parsed.filter((window) => matchesWindowFilter(window, app, title));
              if (matches.length === 0)
                return yield* Effect.fail(
                  failure(
                    "not-found",
                    "No window matched the program's window selector.",
                    "Call computer_windows or widen the selector.",
                  ),
                );
              if (matches.length > 1)
                return yield* Effect.fail(
                  failure(
                    "stale-ref",
                    "More than one window matched the program's window selector.",
                    "Narrow the selector to one unique window.",
                  ),
                );
              yield* putVariable(step.var, toWindowBinding(matches[0]!));
              return continueStep;
            }
            case "control": {
              const control = yield* resolveControl(step.query, vars, runtime);
              if (!control)
                return yield* Effect.fail(
                  failure("ax-not-found", "The selected control was not found."),
                );
              yield* putVariable(step.var, {
                kind: "control",
                window: control.window,
                query: control.query,
              } satisfies ControlBinding);
              return continueStep;
            }
            case "assert": {
              const verified = yield* evaluateCondition(step.condition, vars, runtime);
              if (!verified)
                return yield* Effect.fail(
                  failure(
                    "stale-ref",
                    "The expected postcondition was not verified.",
                    "Inspect the target before continuing.",
                  ),
                );
              if (observesTarget(step.condition)) markVerified(trace);
              return continueStep;
            }
            case "wait": {
              const waitEnd = Math.min(
                deadline,
                (yield* Clock.currentTimeMillis) + step.timeout_ms,
              );
              let verified = false;
              while (true) {
                if (yield* evaluateCondition(step.condition, vars, runtime)) {
                  verified = true;
                  break;
                }
                const now = yield* Clock.currentTimeMillis;
                if (now > deadline)
                  return yield* Effect.fail(
                    failure(
                      "timeout",
                      "The program deadline was exceeded while waiting.",
                      "Inspect the target before continuing.",
                    ),
                  );
                const left = waitEnd - now;
                if (left <= 0) break;
                yield* Effect.sleep(Math.min(100, left));
              }
              if (!verified)
                return yield* Effect.fail(
                  failure(
                    "timeout",
                    "The expected condition was not met before the wait timeout.",
                    "Inspect the target before retrying.",
                  ),
                );
              if (observesTarget(step.condition)) markVerified(trace);
              return continueStep;
            }
            case "wait_change": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const role = step.role === undefined ? undefined : yield* resolveText(step.role);
              const title = step.title === undefined ? undefined : yield* resolveText(step.title);
              const value = step.value === undefined ? undefined : yield* resolveText(step.value);
              const now = yield* Clock.currentTimeMillis;
              const remaining = deadline - now;
              if (remaining <= 0)
                return yield* Effect.fail(
                  failure("timeout", "The program deadline was exceeded before waiting."),
                );
              yield* runtime.native({
                op: "wait_change",
                windowId: window.id,
                timeoutMs: Math.min(step.timeout_ms, Math.max(1, remaining)),
                ...(role === undefined ? {} : { role }),
                ...(title === undefined ? {} : { title }),
                ...(value === undefined ? {} : { value }),
              });
              markVerified(trace);
              return continueStep;
            }
            case "branch": {
              const taken = yield* evaluateCondition(step.when, vars, runtime);
              return taken ? { kind: "jump", to: step.to } : continueStep;
            }
            case "goto": {
              return { kind: "jump", to: step.to };
            }
            case "scroll": {
              const binding = parseWindowBinding(vars.get(step.window.window_var));
              if (!previousFrame || !binding || binding.id !== previousFrame.window.id)
                return yield* Effect.fail(
                  failure(
                    "stale-frame",
                    "Scroll requires a full screenshot of this window immediately before it.",
                  ),
                );
              const x = yield* attempt(resolveNumberRef(step.x, vars));
              const y = yield* attempt(resolveNumberRef(step.y, vars));
              const dx = yield* attempt(resolveNumberRef(step.dx, vars));
              const dy = yield* attempt(resolveNumberRef(step.dy, vars));
              if (
                x < 0 ||
                y < 0 ||
                x >= previousFrame.width ||
                y >= previousFrame.height ||
                (!dx && !dy) ||
                Math.max(Math.abs(dx), Math.abs(dy)) > 10000
              )
                return yield* Effect.fail(failure("invalid", "Invalid scroll point or delta."));
              if (yield* evaluateCondition(step.expect, vars, runtime))
                return yield* Effect.fail(
                  failure(
                    "stale-ref",
                    "The expected control already matches before scrolling. No scroll was sent.",
                  ),
                );
              const window = yield* currentWindow(binding.id, previousFrame.window, runtime);
              yield* checkLimits;
              return yield* dispatchWrite(
                step,
                stepIndex,
                runtime.action({
                  kind: "scroll",
                  windowId: window.id,
                  x,
                  y,
                  dx,
                  dy,
                  frameId: previousFrame.id,
                  ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
                }),
              );
            }
            case "click": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const x = yield* attempt(resolveNumberRef(step.x, vars));
              const y = yield* attempt(resolveNumberRef(step.y, vars));
              const frameId =
                step.frame_id === undefined ? undefined : yield* resolveText(step.frame_id);
              const action: Extract<DesktopComputerAction, { readonly kind: "click" }> = {
                kind: "click",
                windowId: window.id,
                x,
                y,
                ...(frameId === undefined ? {} : { frameId }),
                ...(step.button === undefined ? {} : { button: step.button }),
                ...(step.count === undefined ? {} : { count: step.count }),
                ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.action(action));
            }
            case "type": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const text = yield* resolveText(step.text);
              const action: Extract<DesktopComputerAction, { readonly kind: "type" }> = {
                kind: "type",
                windowId: window.id,
                text,
                ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.action(action));
            }
            case "key": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const keys: Array<string> = [];
              for (const key of step.keys) keys.push(yield* resolveText(key));
              const action: Extract<DesktopComputerAction, { readonly kind: "press" }> = {
                kind: "press",
                windowId: window.id,
                keys,
                ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.action(action));
            }
            case "drag": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const x = yield* attempt(resolveNumberRef(step.x, vars));
              const y = yield* attempt(resolveNumberRef(step.y, vars));
              const toX = yield* attempt(resolveNumberRef(step.to_x, vars));
              const toY = yield* attempt(resolveNumberRef(step.to_y, vars));
              const frameId = yield* resolveText(step.frame_id);
              const command: DesktopNativeCommand = {
                op: "drag",
                windowId: window.id,
                x,
                y,
                frameId,
                toX,
                toY,
                ...(step.button === undefined ? {} : { button: step.button }),
                ...(step.duration_ms === undefined ? {} : { durationMs: step.duration_ms }),
                ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "hold_keys": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const keys: Array<string> = [];
              for (const key of step.keys) keys.push(yield* resolveText(key));
              const command: DesktopNativeCommand = {
                op: "hold_keys",
                windowId: window.id,
                keys,
                durationMs: step.duration_ms,
                ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "element": {
              const control = yield* resolveControl(step.control, vars, runtime);
              if (!control)
                return yield* Effect.fail(
                  failure("ax-not-found", "The selected control was not found."),
                );
              if (
                control.node.enabled !== true ||
                record(control.node.evidence)?.enabled === "unknown"
              )
                return yield* Effect.fail(
                  failure("ax-unsupported", "The selected control is not enabled."),
                );
              const value = step.value === undefined ? undefined : yield* resolveText(step.value);
              if ((step.action === "setValue" || step.action === "typeText") && value === undefined)
                return yield* Effect.fail(
                  failure("invalid", "This element action requires a value."),
                );
              const action: Extract<DesktopComputerAction, { readonly kind: "element" }> = {
                kind: "element",
                ref: control.ref,
                action: step.action,
                ...(value === undefined ? {} : { value }),
                ...(step.delivery === undefined ? {} : { delivery: step.delivery }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.action(action));
            }
            case "form": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const fields: Array<{
                readonly title: string;
                readonly role?: string;
                readonly value: string;
              }> = [];
              for (const field of step.fields) {
                const value = yield* resolveText(field.value);
                fields.push({
                  title: field.title,
                  ...(field.role === undefined ? {} : { role: field.role }),
                  value,
                });
              }
              const action: Extract<DesktopComputerAction, { readonly kind: "fillForm" }> = {
                kind: "fillForm",
                windowId: window.id,
                fields,
              };
              return yield* dispatchWrite(step, stepIndex, runtime.action(action));
            }
            case "menu": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const path: Array<string> = [];
              for (const part of step.path) path.push(yield* resolveText(part));
              const command: DesktopNativeCommand = {
                op: "menu",
                delivery: step.delivery,
                windowId: window.id,
                path,
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "apps": {
              const query = step.query === undefined ? undefined : yield* resolveText(step.query);
              const reply = yield* runtime.native({
                op: "apps",
                ...(query === undefined ? {} : { query }),
              });
              if (step.var !== undefined) yield* putVariable(step.var, reply.result);
              return continueStep;
            }
            case "launch": {
              const app = yield* resolveText(step.app);
              const command: DesktopNativeCommand = { op: "launch", app, delivery: step.delivery };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "window_action": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const x =
                step.x === undefined ? undefined : yield* attempt(resolveNumberRef(step.x, vars));
              const y =
                step.y === undefined ? undefined : yield* attempt(resolveNumberRef(step.y, vars));
              const width =
                step.width === undefined
                  ? undefined
                  : yield* attempt(resolveNumberRef(step.width, vars));
              const height =
                step.height === undefined
                  ? undefined
                  : yield* attempt(resolveNumberRef(step.height, vars));
              if (step.action === "move" && (x === undefined || y === undefined))
                return yield* Effect.fail(failure("invalid", "Moving a window requires x and y."));
              if (step.action === "resize" && (width === undefined || height === undefined))
                return yield* Effect.fail(
                  failure("invalid", "Resizing a window requires width and height."),
                );
              if ((width !== undefined && width <= 0) || (height !== undefined && height <= 0))
                return yield* Effect.fail(
                  failure("invalid", "Window width and height must be positive."),
                );
              const command: DesktopNativeCommand = {
                op: "window",
                delivery: step.delivery,
                windowId: window.id,
                action: step.action,
                ...(x === undefined ? {} : { x }),
                ...(y === undefined ? {} : { y }),
                ...(width === undefined ? {} : { width }),
                ...(height === undefined ? {} : { height }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "displays": {
              const reply = yield* runtime.native({ op: "displays" });
              if (step.var !== undefined) yield* putVariable(step.var, reply.result);
              return continueStep;
            }
            case "clipboard_read": {
              const reply = yield* runtime.native({ op: "clipboard_read" });
              let text: string | undefined;
              if (typeof reply.result === "string") text = reply.result;
              else {
                const replyRecord = record(reply.result);
                if (replyRecord && typeof replyRecord.text === "string") text = replyRecord.text;
              }
              if (text === undefined)
                return yield* Effect.fail(failure("invalid", "Clipboard text was not returned."));
              yield* putVariable(step.var, text);
              return continueStep;
            }
            case "clipboard_write": {
              const text = step.text === undefined ? undefined : yield* resolveText(step.text);
              const html = step.html === undefined ? undefined : yield* resolveText(step.html);
              const artifactId =
                step.artifact_id === undefined ? undefined : yield* resolveText(step.artifact_id);
              if (text === undefined && html === undefined && artifactId === undefined)
                return yield* Effect.fail(failure("invalid", "Clipboard write requires content."));
              const command: DesktopNativeCommand = {
                op: "clipboard_write",
                ...(text === undefined ? {} : { text }),
                ...(html === undefined ? {} : { html }),
                ...(artifactId === undefined ? {} : { artifactId }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "paste": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const text = step.text === undefined ? undefined : yield* resolveText(step.text);
              const html = step.html === undefined ? undefined : yield* resolveText(step.html);
              const artifactId =
                step.artifact_id === undefined ? undefined : yield* resolveText(step.artifact_id);
              if (text === undefined && html === undefined && artifactId === undefined)
                return yield* Effect.fail(failure("invalid", "Paste requires content."));
              const command: DesktopNativeCommand = {
                op: "paste",
                delivery: step.delivery,
                windowId: window.id,
                ...(text === undefined ? {} : { text }),
                ...(html === undefined ? {} : { html }),
                ...(artifactId === undefined ? {} : { artifactId }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "file_dialog": {
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const name = step.name === undefined ? undefined : yield* resolveText(step.name);
              const command: DesktopNativeCommand = {
                op: "file_dialog",
                delivery: step.delivery,
                windowId: window.id,
                mode: step.mode,
                ...(name === undefined ? {} : { name }),
              };
              return yield* dispatchWrite(step, stepIndex, runtime.native(command));
            }
            case "screenshot": {
              if (step.save === false && step.var !== undefined)
                return yield* Effect.fail(
                  failure("invalid", "A screenshot variable requires saving an artifact."),
                );
              const window = yield* resolveWindowRef(step.window, vars, runtime);
              const reply = yield* runtime.action({ kind: "screenshot", windowId: window.id });
              const image = reply.image;
              if (!image || image.mimeType !== "image/png")
                return yield* Effect.fail(
                  failure(
                    "capture-failed",
                    "The window could not be captured.",
                    "Call computer_windows again; the window may be minimized or closed.",
                  ),
                );
              if (image.frameId)
                frame = { window, id: image.frameId, width: image.width, height: image.height };
              if (step.save !== false) {
                const saved = yield* runtime.saveScreenshot(image);
                const artifactId = saved.artifactId;
                if (saved.saveError !== undefined || artifactId === undefined) {
                  artifacts.push({
                    step: stepIndex,
                    status: "failed",
                    ...(saved.saveError === undefined ? {} : { saveError: saved.saveError }),
                  });
                  return yield* Effect.fail(
                    failure(
                      "capture-failed",
                      "The screenshot could not be saved to a private artifact.",
                    ),
                  );
                }
                artifacts.push({
                  step: stepIndex,
                  status: "saved",
                  artifactId,
                  ...(saved.sha256 === undefined ? {} : { sha256: saved.sha256 }),
                  ...(saved.screenshotPath === undefined
                    ? {}
                    : { screenshotPath: saved.screenshotPath }),
                });
                if (step.var !== undefined) yield* putVariable(step.var, artifactId);
              }
              return continueStep;
            }
          }
          const unreachable: never = step;
          return unreachable;
        });

      while (pc < input.program.length) {
        const limits = yield* Effect.result(checkLimits);
        if (limits._tag === "Failure") return yield* persistFailure(limits.failure);
        const step = input.program[pc]!;
        executed += 1;
        const result = yield* Effect.result(runStep(step, pc));
        if (result._tag === "Failure") return yield* persistFailure(result.failure);
        const decision = result.success;
        if (decision.kind === "stop") return yield* persistFailure(decision.failure);
        if (decision.kind === "jump") {
          if (decision.to <= pc) {
            const count = (backJumps.get(decision.to) ?? 0) + 1;
            if (count > PROGRAM_LIMITS.maxBackJumps)
              return yield* persistFailure(
                failure(
                  "invalid",
                  "The program exceeded its loop limit.",
                  "Use a bounded program with an explicit assertion that exits the loop.",
                ),
              );
            backJumps.set(decision.to, count);
          }
          pc = decision.to;
        } else pc += 1;
      }
      if (replayIndex < replayTotal)
        return yield* persistFailure(
          failure(
            "stale-ref",
            "The program path changed; no further actions were sent.",
            "Re-read the target before continuing.",
          ),
        );
      if (trace.some((entry) => entry.state === "uncertain"))
        return yield* persistFailure(
          failure(
            "stale-ref",
            "The program ended with unverified writes. Assert each postcondition before treating them as verified.",
            "Inspect the target and assert the expected state; do not repeat the writes.",
          ),
        );
      if (resumedToken !== undefined) removeToken(resumedToken);
      return {
        status: "verified",
        executed,
        receipts: receiptsOf(trace, traceScope),
        artifacts,
      } satisfies ProgramOutcome;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          activeThreads.delete(deps.threadId);
        }),
      ),
    );
  });
