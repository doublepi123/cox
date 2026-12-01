import type {
  DesktopComputerAction,
  DesktopComputerError,
  DesktopComputerWorkflowIdentity,
} from "@t3tools/contracts";

type Action = Extract<DesktopComputerAction, { kind: "workflow" }>;
type Step = Action["steps"][number];
type Condition = Extract<Step, { kind: "assert" }>["expected"];
type Failure = Pick<DesktopComputerError, "code" | "message" | "recovery">;
type Node = Record<string, unknown> & { ref: string };

const limit = 60;
const pollMs = 200;
const textRoles = new Set(["textfield", "textarea", "edit"]);
const checkboxRoles = new Set(["checkbox", "checkbutton"]);
const popupRoles = new Set(["popupbutton", "popupcontrol", "dropdown"]);
const menuButtonRoles = new Set(["menubutton"]);
const menuRoles = new Set(["menu", "menulist", "popupmenu"]);

export function asComputerRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readComputerTarget(windows: unknown, windowId: string) {
  if (!Array.isArray(windows)) return undefined;
  const matches = windows.map(asComputerRecord).filter((item) => item?.id === windowId);
  const window = matches.length === 1 ? matches[0] : undefined;
  const identity = asComputerRecord(window?.identity);
  const processStart = identity?.processStart;
  if (
    typeof window?.app !== "string" ||
    !window.app.trim() ||
    typeof window.title !== "string" ||
    typeof window.pid !== "number" ||
    !Number.isSafeInteger(window.pid) ||
    window.pid <= 0 ||
    (identity?.pid !== undefined && identity.pid !== window.pid) ||
    (identity?.windowNumber !== undefined && identity.windowNumber !== windowId) ||
    typeof processStart !== "number" ||
    !Number.isFinite(processStart) ||
    processStart <= 0
  )
    return undefined;
  return { app: window.app, title: window.title, pid: window.pid, processStart };
}

export function sameComputerTarget(
  current: DesktopComputerWorkflowIdentity | undefined,
  expected: DesktopComputerWorkflowIdentity,
) {
  return (
    current !== undefined &&
    current.app === expected.app &&
    current.title === expected.title &&
    current.pid === expected.pid &&
    current.processStart === expected.processStart
  );
}

const stop = (code: Failure["code"], message: string, recovery?: string): never => {
  throw { code, message, ...(recovery ? { recovery } : {}) } satisfies Failure;
};

const label = (node: Record<string, unknown>) =>
  [node.title, node.description]
    .find((part): part is string => typeof part === "string" && part.trim().length > 0)
    ?.trim();
const normalizedRole = (role: unknown) =>
  typeof role === "string" ? role.toLowerCase().replace(/^ax/, "").replace(/[ _-]/g, "") : "";
const roleMatches = (node: Record<string, unknown>, roles: ReadonlySet<string>) =>
  [node.role, node.nativeRole].some((role) => roles.has(normalizedRole(role)));
const isProtected = (node: Record<string, unknown>) =>
  node.secure === true ||
  [node.role, node.nativeRole].some(
    (part) => typeof part === "string" && /secure|password/i.test(part),
  );
const readable = (node: Node): boolean => asComputerRecord(node.evidence)?.value !== "unknown";
const supports = (node: Node, action: string): boolean =>
  Array.isArray(node.actions) &&
  node.actions.some((item) => normalizedRole(item) === normalizedRole(action));

function valueIs(node: Node, expected: string) {
  return (
    readable(node) &&
    (typeof node.value === "string"
      ? node.value === expected
      : node.value === null && expected === "")
  );
}

function checked(node: Node): boolean | undefined {
  if (!readable(node)) return undefined;
  if (node.value === true || node.value === 1 || node.value === "1" || node.value === "true")
    return true;
  if (node.value === false || node.value === 0 || node.value === "0" || node.value === "false")
    return false;
  return undefined;
}

export async function executeComputerWorkflow(
  action: Action,
  options: {
    guard(): void;
    rpc(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
    authorize(target: DesktopComputerWorkflowIdentity): Promise<void>;
    failure(error: unknown): Failure;
    progress(completed: number, total: number): void;
    wait(ms: number): Promise<void>;
    now?(): number;
  },
) {
  const total = action.steps.length;
  let completed = 0;
  let mayHaveChanged = false;
  const now = options.now ?? (() => performance.now());
  let waitDeadline: number | undefined;
  const step = (method: string, params: unknown) => {
    options.guard();
    const remaining = waitDeadline === undefined ? undefined : waitDeadline - now();
    if (remaining !== undefined && remaining <= 0)
      return stop("timeout", "The expected UI was not verified in time.");
    return remaining === undefined
      ? options.rpc(method, params)
      : options.rpc(method, params, remaining);
  };
  const verifyTarget = async () => {
    const target = readComputerTarget(await step("windows", {}), action.windowId);
    if (!target || !sameComputerTarget(target, action.identity))
      return stop(
        "stale-ref",
        "The selected window or process changed.",
        "Refresh computer_windows and inspect the current UI.",
      );
    return target;
  };
  const search = async (title: string, roles: ReadonlySet<string>): Promise<Node | undefined> => {
    await verifyTarget();
    const result = await step("ax.query", { target: action.windowId, query: { title, limit } });
    if (!Array.isArray(result) || result.length >= limit)
      return stop("ax-not-found", "The selector has too many matches to verify.");
    const matches = result
      .map(asComputerRecord)
      .filter((node) => node && label(node) === title && roleMatches(node, roles));
    if (matches.length > 1)
      return stop("ax-not-found", "The selector matched more than one element.");
    const node = matches[0];
    if (!node) return undefined;
    if (isProtected(node)) return stop("protected", "The selected element is protected.");
    if (typeof node.ref !== "string" || !node.ref)
      return stop("stale-ref", "The selected element has no fresh reference.");
    return { ...node, ref: node.ref };
  };
  const condition = async (expected: Condition, constrainedRoles?: ReadonlySet<string>) => {
    const role = normalizedRole(expected.role);
    if (constrainedRoles && !constrainedRoles.has(role))
      return stop("invalid", "An open_menu step must expect a menu element.");
    const node = await search(expected.title, new Set([role]));
    return node !== undefined && (expected.value === undefined || valueIs(node, expected.value));
  };
  const waitFor = async (expected: Condition, timeoutMs: number, roles?: ReadonlySet<string>) => {
    const end = now() + timeoutMs;
    waitDeadline = end;
    try {
      for (let attempt = 0; attempt <= Math.ceil(timeoutMs / pollMs); attempt += 1) {
        if ((await condition(expected, roles)) && now() <= end) return;
        const left = end - now();
        if (left <= 0) break;
        options.guard();
        await options.wait(Math.min(pollMs, left));
      }
      stop(
        "timeout",
        "The expected UI was not verified in time.",
        "Inspect the window before retrying.",
      );
    } finally {
      waitDeadline = undefined;
    }
  };
  const requireControl = async (title: string, roles: ReadonlySet<string>) => {
    const node = await search(title, roles);
    if (!node) return stop("ax-not-found", "The expected control was not found.");
    if (node.enabled !== true)
      return stop("ax-unsupported", "The selected control is not enabled.");
    return node;
  };
  const change = async (node: Node, method: "ax.setValue" | "ax.perform", params: object) => {
    await verifyTarget();
    const latest = asComputerRecord(await step("ax.node", { ref: node.ref }));
    if (
      !latest ||
      latest.ref !== node.ref ||
      latest.enabled !== true ||
      isProtected(latest) ||
      label(latest) !== label(node) ||
      latest.role !== node.role ||
      latest.nativeRole !== node.nativeRole ||
      latest.value !== node.value ||
      asComputerRecord(latest.evidence)?.value === "unknown"
    )
      stop("stale-ref", "The control changed after inspection. No action was attempted.");
    options.guard();
    mayHaveChanged = true;
    await step(method, { ...params, ref: node.ref });
  };

  try {
    if (total < 1 || total > 8) stop("invalid", "A workflow must contain one to eight steps.");
    for (const entry of action.steps) {
      if (
        ("title" in entry && (!entry.title || entry.title !== entry.title.trim())) ||
        ("expected" in entry &&
          (!entry.expected.title ||
            entry.expected.title !== entry.expected.title.trim() ||
            !normalizedRole(entry.expected.role)))
      )
        stop("invalid", "Provide trimmed, non-empty exact accessibility labels and roles.");
    }
    const target = await verifyTarget();
    await options.authorize(target);
    await verifyTarget();
    options.progress(completed, total);
    for (const entry of action.steps) {
      switch (entry.kind) {
        case "assert":
          if (!(await condition(entry.expected)))
            stop("stale-ref", "The expected UI is not present.");
          break;
        case "wait":
          await waitFor(entry.expected, entry.timeout_ms);
          break;
        case "set_text":
        case "select_option": {
          const roles = entry.kind === "set_text" ? textRoles : popupRoles;
          const node = await requireControl(entry.title, roles);
          if (valueIs(node, entry.value)) break;
          if (!valueIs(node, entry.from))
            stop("stale-ref", "The control did not have the expected starting value.");
          await change(node, "ax.setValue", { value: entry.value });
          const result = await requireControl(entry.title, roles);
          if (!valueIs(result, entry.value))
            stop("ax-action-failed", "The app did not reflect the requested value.");
          break;
        }
        case "set_checkbox": {
          const node = await requireControl(entry.title, checkboxRoles);
          const before = checked(node);
          if (before === undefined)
            stop("ax-unsupported", "The checkbox has no readable two-state value.");
          if (before === entry.checked) break;
          await change(node, "ax.perform", { action: "press" });
          const result = await requireControl(entry.title, checkboxRoles);
          if (checked(result) !== entry.checked)
            stop("ax-action-failed", "The checkbox did not reflect the requested state.");
          break;
        }
        case "open_menu": {
          if (await condition(entry.expected, menuRoles)) break;
          const node = await requireControl(entry.title, menuButtonRoles);
          if (!supports(node, "showMenu"))
            stop(
              "ax-unsupported",
              "The menu button does not advertise a dedicated show-menu action.",
            );
          await change(node, "ax.perform", { action: "showMenu" });
          await waitFor(entry.expected, 1000, menuRoles);
          break;
        }
      }
      mayHaveChanged = false;
      completed += 1;
      options.progress(completed, total);
    }
    await verifyTarget();
    options.guard();
    return { status: "completed" as const, completed, remaining: 0 };
  } catch (error) {
    return {
      status: "blocked" as const,
      completed,
      remaining: total - completed,
      failure: options.failure(error),
      ...(mayHaveChanged ? { mayHaveChanged: true } : {}),
    };
  }
}
