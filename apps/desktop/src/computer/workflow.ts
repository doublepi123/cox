import type {
  DesktopComputerAction,
  DesktopComputerError,
  DesktopComputerWorkflowIdentity,
  DesktopComputerWorkflowSelector,
} from "@t3tools/contracts";
import type { WorkflowCheckpoint } from "./workflowCheckpoint.ts";

type Action = Extract<DesktopComputerAction, { kind: "workflow" }>;
type Step = Action["steps"][number];
type Condition = Extract<Step, { kind: "assert" }>["expected"];
type Target = {
  title?: string | undefined;
  selector?: DesktopComputerWorkflowSelector | undefined;
};
type Failure = Pick<DesktopComputerError, "code" | "message" | "recovery">;
type Node = Record<string, unknown> & { ref: string };

const limit = 60;
const pollMs = 200;
const textRoles = new Set(["textfield", "textarea", "edit"]);
const checkboxRoles = new Set(["checkbox", "checkbutton"]);
const popupRoles = new Set(["popupbutton", "popupcontrol", "dropdown"]);
const menuButtonRoles = new Set(["menubutton"]);
const menuRoles = new Set(["menu", "menulist", "popupmenu"]);
const ancestorDepth = 16;
const ancestorBudget = 120;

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

function stripComputerTitleDecoration(title: string): string | undefined {
  for (const pattern of titleDecorations) {
    const match = pattern.exec(title);
    if (!match) continue;
    const { rest } = match.groups ?? {};
    if (rest === undefined) continue;
    if (rest.trim().length > 0 && rest !== title) return rest;
  }
  return undefined;
}

export function normalizeComputerTitle(title: string): string {
  let current = title;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = stripComputerTitleDecoration(current);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

export function sameComputerTarget(
  current: DesktopComputerWorkflowIdentity | undefined,
  expected: DesktopComputerWorkflowIdentity,
) {
  return (
    current !== undefined &&
    current.app === expected.app &&
    normalizeComputerTitle(current.title) === normalizeComputerTitle(expected.title) &&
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
export function isProtectedComputerNode(node: Record<string, unknown>): boolean {
  return (
    node.secure === true ||
    node.password === true ||
    [node.role, node.nativeRole].some(
      (part) => typeof part === "string" && /secure|password/i.test(part),
    )
  );
}
const readable = (node: Node): boolean => asComputerRecord(node.evidence)?.value !== "unknown";
const enabled = (node: Record<string, unknown>): boolean =>
  node.enabled === true && asComputerRecord(node.evidence)?.enabled !== "unknown";
const nativeId = (node: Record<string, unknown>) => {
  const ids = [node.nativeId, node.identifier, node.automationId].filter(
    (value): value is string => typeof value === "string" && validToken(value),
  );
  return ids.length && ids.every((value) => value === ids[0]) ? ids[0] : undefined;
};
export async function readStableComputerNativeId(
  node: Record<string, unknown>,
  read: (ref: string) => Promise<unknown>,
): Promise<string | undefined> {
  if (isProtectedComputerNode(node)) return undefined;
  const direct = nativeId(node);
  if (direct !== undefined) return direct;
  if (typeof node.ref !== "string" || !node.ref || !asComputerRecord(node.evidence))
    return undefined;
  const attributes = await read(node.ref);
  if (!Array.isArray(attributes)) return undefined;
  const ids = attributes.flatMap((item): string[] =>
    Array.isArray(item) &&
    ["AXIdentifier", "AutomationId"].includes(item[0]) &&
    typeof item[1] === "string" &&
    validToken(item[1]) &&
    item[1] !== "<no value>"
      ? [item[1]]
      : [],
  );
  return ids.length && ids.every((value) => value === ids[0]) ? ids[0] : undefined;
}
const validToken = (text: string | undefined) =>
  text === undefined || (text.length >= 1 && text.length <= 160 && text.trim() === text);
const validSelector = ({
  title,
  nativeId,
  role,
  ancestors,
}: DesktopComputerWorkflowSelector): boolean =>
  Boolean(title || nativeId) &&
  validToken(title) &&
  validToken(nativeId) &&
  validToken(role) &&
  Boolean(normalizedRole(role)) &&
  (ancestors === undefined ||
    (ancestors.length <= 4 && ancestors.every((ancestor) => validSelector(ancestor))));
const validTarget = ({ title, selector }: Target) =>
  selector === undefined
    ? title !== undefined && validToken(title)
    : title === undefined && validSelector(selector);

function bounds(value: unknown) {
  const source = asComputerRecord(value);
  if (!source) return undefined;
  const { x, y, width, height } = source;
  return typeof x === "number" &&
    Number.isFinite(x) &&
    typeof y === "number" &&
    Number.isFinite(y) &&
    typeof width === "number" &&
    Number.isFinite(width) &&
    width > 0 &&
    typeof height === "number" &&
    Number.isFinite(height) &&
    height > 0
    ? { x, y, width, height }
    : undefined;
}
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
    prepareTarget(target: DesktopComputerWorkflowIdentity): Promise<void>;
    requireForeground?(): Promise<void>;
    textWriteMayFocus?: boolean;
    failure(error: unknown): Failure;
    progress(completed: number, total: number): void;
    wait(ms: number): Promise<void>;
    checkpoint?: WorkflowCheckpoint;
    now?(): number;
  },
) {
  const total = action.steps.length;
  let completed = options.checkpoint?.completed ?? 0;
  let mayHaveChanged = options.checkpoint?.inFlight === true;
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
  let windowBounds: ReturnType<typeof bounds>;
  const verifyTarget = async () => {
    const windows = await step("windows", {});
    const target = readComputerTarget(windows, action.windowId);
    if (!target || !sameComputerTarget(target, action.identity))
      return stop(
        "stale-ref",
        "The selected window or process changed.",
        "Refresh computer_windows and inspect the current UI.",
      );
    const window = Array.isArray(windows)
      ? windows.map(asComputerRecord).find((item) => item?.id === action.windowId)
      : undefined;
    windowBounds = window?.isOnScreen === false ? undefined : bounds(window?.bounds ?? window);
    return target;
  };
  const stableId = (node: Record<string, unknown>) =>
    readStableComputerNativeId(node, (ref) => step("ax.attributes", { ref }));
  const locatorMatches = async (
    node: Record<string, unknown>,
    locator: { title?: string | undefined; nativeId?: string | undefined },
  ) =>
    (locator.title === undefined || label(node) === locator.title) &&
    (locator.nativeId === undefined || (await stableId(node)) === locator.nativeId);
  const inAncestorScope = async (
    node: Record<string, unknown>,
    selector: DesktopComputerWorkflowSelector | undefined,
    take: () => void = () => {},
  ) => {
    const ancestors = selector?.ancestors ?? [];
    if (!ancestors.length) return true;
    const seen = new Set<string>();
    let current = node;
    let index = 0;
    for (let depth = 0; depth < ancestorDepth; depth += 1) {
      const ref = current.ref;
      if (typeof ref !== "string" || !ref || seen.has(ref))
        return stop("stale-ref", "The control's ancestry could not be verified.");
      seen.add(ref);
      take();
      const parent = asComputerRecord(await step("ax.parent", { ref }));
      if (!parent) return false;
      const expected = ancestors[index]!;
      if (
        roleMatches(parent, new Set([normalizedRole(expected.role)])) &&
        (await locatorMatches(parent, expected))
      ) {
        index += 1;
        if (index === ancestors.length) return true;
      }
      if (roleMatches(parent, new Set(["window", "application", "desktop"]))) return false;
      current = parent;
    }
    return stop("ax-not-found", "The control's ancestry exceeded the safe inspection limit.");
  };
  const search = async (target: Target, roles: ReadonlySet<string>): Promise<Node | undefined> => {
    const selector = target.selector;
    const locator = selector ?? target;
    const title = locator.title;
    const role = selector && normalizedRole(selector.role);
    if (role && !roles.has(role))
      return stop("invalid", "The selector role does not match this operation.");
    await verifyTarget();
    if (selector) {
      const remaining = waitDeadline === undefined ? 2500 : Math.floor(waitDeadline - now());
      const snapshot = asComputerRecord(
        await step("ax.snapshot", {
          target: action.windowId,
          opts: {
            maxNodes: 5_000,
            maxDepth: 24,
            timeoutMs: Math.max(1, Math.min(2500, remaining)),
          },
        }),
      );
      if (
        !snapshot ||
        snapshot.complete !== true ||
        snapshot.truncated !== false ||
        typeof snapshot.text !== "string" ||
        /skipped \d+ unreadable nodes/.test(snapshot.text)
      )
        return stop(
          "ax-not-found",
          "The accessibility tree is incomplete; the structured selector cannot prove uniqueness.",
          "Inspect the window or narrow it to a smaller view without changing focus.",
        );
      await verifyTarget();
    }
    const result = await step("ax.query", {
      target: action.windowId,
      query: { ...(title === undefined ? {} : { title }), limit },
    });
    if (!Array.isArray(result) || result.length >= limit)
      return stop("ax-not-found", "The selector has too many matches to verify.");
    let node: Record<string, unknown> | undefined;
    let parentLookups = 0;
    for (const candidate of result.map(asComputerRecord)) {
      if (
        !candidate ||
        !roleMatches(candidate, role ? new Set([role]) : roles) ||
        !(await locatorMatches(candidate, locator)) ||
        !(await inAncestorScope(candidate, selector, () => {
          if (++parentLookups > ancestorBudget)
            stop("ax-not-found", "Too many ancestor lookups to verify a unique control.");
        }))
      )
        continue;
      if (node) return stop("ax-not-found", "The selector matched more than one element.");
      node = candidate;
    }
    if (!node) return undefined;
    if (isProtectedComputerNode(node))
      return stop("protected", "The selected element is protected.");
    if (typeof node.ref !== "string" || !node.ref)
      return stop("stale-ref", "The selected element has no fresh reference.");
    return { ...node, ref: node.ref };
  };
  const condition = async (expected: Condition, constrainedRoles?: ReadonlySet<string>) => {
    const role = normalizedRole(expected.selector?.role ?? expected.role);
    if (constrainedRoles && !constrainedRoles.has(role))
      return stop("invalid", "An open_menu step must expect a menu element.");
    const node = await search(expected, new Set([role]));
    return node !== undefined && (expected.value === undefined || valueIs(node, expected.value));
  };
  const waitUntil = async (test: () => Promise<boolean>, timeoutMs: number) => {
    const end = now() + timeoutMs;
    waitDeadline = end;
    try {
      for (let attempt = 0; attempt <= Math.ceil(timeoutMs / pollMs); attempt += 1) {
        if ((await test()) && now() <= end) return;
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
  const waitFor = (expected: Condition, timeoutMs: number, roles?: ReadonlySet<string>) =>
    waitUntil(() => condition(expected, roles), timeoutMs);
  const requireControl = async (target: Target, roles: ReadonlySet<string>) => {
    const node = await search(target, roles);
    if (!node) return stop("ax-not-found", "The expected control was not found.");
    if (!enabled(node)) return stop("ax-unsupported", "The selected control is not enabled.");
    return node;
  };
  const change = async (
    node: Node,
    target: Target,
    method: "ax.setValue" | "ax.perform",
    params: object,
    foreground = false,
  ) => {
    if (foreground && (action.delivery !== "foreground" || !options.requireForeground))
      return stop(
        "background-unavailable",
        "This action could take focus and is not allowed in a background workflow.",
        "Use an explicit foreground workflow only if the user wants to give up focus.",
      );
    await verifyTarget();
    const latest = asComputerRecord(await step("ax.node", { ref: node.ref }));
    if (
      !latest ||
      latest.ref !== node.ref ||
      !enabled(latest) ||
      isProtectedComputerNode(latest) ||
      label(latest) !== label(node) ||
      latest.role !== node.role ||
      latest.nativeRole !== node.nativeRole ||
      nativeId(latest) !== nativeId(node) ||
      latest.value !== node.value ||
      asComputerRecord(latest.evidence)?.value === "unknown" ||
      !(await locatorMatches(latest, target.selector ?? target)) ||
      !(await inAncestorScope(latest, target.selector))
    )
      stop("stale-ref", "The control changed after inspection. No action was attempted.");
    if (foreground) await options.requireForeground?.();
    options.guard();
    options.checkpoint?.beforeDispatch(completed);
    mayHaveChanged = true;
    await step(method, { ...params, ref: node.ref });
  };
  const waitActionable = async (selector: DesktopComputerWorkflowSelector, timeoutMs: number) => {
    let previous: string | undefined;
    await waitUntil(async () => {
      const node = await search({ selector }, new Set([normalizedRole(selector.role)]));
      const frame = bounds(node);
      if (
        !node ||
        !frame ||
        !windowBounds ||
        !enabled(node) ||
        node.offscreen === true ||
        node.visible === false ||
        asComputerRecord(node.evidence)?.bounds === "unknown" ||
        asComputerRecord(node.evidence)?.enabled === "absent" ||
        frame.x >= windowBounds.x + windowBounds.width ||
        frame.x + frame.width <= windowBounds.x ||
        frame.y >= windowBounds.y + windowBounds.height ||
        frame.y + frame.height <= windowBounds.y
      ) {
        previous = undefined;
        return false;
      }
      const current = JSON.stringify([
        selector.nativeId ?? nativeId(node) ?? label(node),
        normalizedRole(node.role),
        normalizedRole(node.nativeRole),
        frame,
      ]);
      const stable = current === previous;
      previous = current;
      return stable;
    }, timeoutMs);
  };

  const verifyInterruptedStep = async (entry: Step): Promise<boolean> => {
    switch (entry.kind) {
      case "set_text":
      case "select_option": {
        const node = await search(entry, entry.kind === "set_text" ? textRoles : popupRoles);
        return node !== undefined && valueIs(node, entry.value);
      }
      case "set_checkbox": {
        const node = await search(entry, checkboxRoles);
        return node !== undefined && checked(node) === entry.checked;
      }
      case "open_menu":
        return condition(entry.expected, menuRoles);
      default:
        return false;
    }
  };

  try {
    if (total < 1 || total > 8) stop("invalid", "A workflow must contain one to eight steps.");
    for (const entry of action.steps) {
      if (
        (!(entry.kind === "assert" || entry.kind === "wait") && !validTarget(entry)) ||
        ("expected" in entry &&
          (!validTarget(entry.expected) ||
            (entry.expected.selector
              ? entry.expected.role !== undefined
              : !normalizedRole(entry.expected.role))))
      )
        stop("invalid", "Provide trimmed, non-empty exact accessibility labels and roles.");
    }
    const target = await verifyTarget();
    await options.prepareTarget(target);
    await verifyTarget();
    if (options.checkpoint && completed > 0 && completed < total) {
      const previous = action.steps
        .slice(0, completed)
        .findLast(
          (entry) =>
            entry.kind === "set_text" ||
            entry.kind === "select_option" ||
            entry.kind === "set_checkbox",
        );
      const interrupted = mayHaveChanged ? action.steps[completed] : undefined;
      const sameTarget =
        (previous !== undefined &&
          interrupted !== undefined &&
          "title" in previous &&
          "title" in interrupted &&
          previous.title !== undefined &&
          previous.title === interrupted.title) ||
        (previous !== undefined &&
          interrupted !== undefined &&
          "selector" in previous &&
          "selector" in interrupted &&
          previous.selector !== undefined &&
          JSON.stringify(previous.selector) === JSON.stringify(interrupted.selector));
      if (previous && !sameTarget && !(await verifyInterruptedStep(previous)))
        stop(
          "stale-ref",
          "A previously verified value changed after the interruption. Cox did not send another action.",
          "Inspect the current app state before continuing.",
        );
    }
    options.progress(completed, total);
    for (const entry of action.steps.slice(completed)) {
      if (mayHaveChanged) {
        if (!(await verifyInterruptedStep(entry)))
          stop(
            "stale-ref",
            "The interrupted step could not be verified. Cox did not send it again.",
            "Inspect the app manually before choosing what to do next.",
          );
        options.guard();
        options.checkpoint?.complete(completed, "recovered");
        mayHaveChanged = false;
        completed += 1;
        options.progress(completed, total);
        continue;
      }
      switch (entry.kind) {
        case "assert":
          if (!(await condition(entry.expected)))
            stop("stale-ref", "The expected UI is not present.");
          break;
        case "wait":
          await waitFor(entry.expected, entry.timeout_ms);
          break;
        case "wait_actionable":
          await waitActionable(entry.selector, entry.timeout_ms);
          break;
        case "set_text":
        case "select_option": {
          const roles = entry.kind === "set_text" ? textRoles : popupRoles;
          const node = await requireControl(entry, roles);
          if (valueIs(node, entry.value)) break;
          if (!valueIs(node, entry.from))
            stop("stale-ref", "The control did not have the expected starting value.");
          if (
            entry.kind === "set_text" &&
            !textRoles.has(normalizedRole(node.nativeRole ?? node.role))
          )
            stop("ax-unsupported", "The native control is not an ordinary text field.");
          await change(
            node,
            entry,
            "ax.setValue",
            { value: entry.value },
            entry.kind === "select_option" || options.textWriteMayFocus === true,
          );
          const readResult = async () => {
            const result = await requireControl(entry, roles);
            if (
              entry.kind === "set_text" &&
              (result.role !== node.role ||
                result.nativeRole !== node.nativeRole ||
                nativeId(result) !== nativeId(node) ||
                label(result) !== label(node))
            )
              stop("stale-ref", "The text field changed during verification.");
            return result;
          };
          let result = await readResult();
          // Chrome can briefly return the old blank AXValue after accepting a write.
          // Only re-read a previously empty field. Never replay the mutation.
          if (
            entry.kind === "set_text" &&
            entry.from === "" &&
            entry.value !== "" &&
            valueIs(result, "")
          ) {
            options.guard();
            await options.wait(pollMs);
            options.guard();
            result = await readResult();
          }
          if (!valueIs(result, entry.value))
            stop("ax-action-failed", "The app did not reflect the requested value.");
          break;
        }
        case "set_checkbox": {
          const node = await requireControl(entry, checkboxRoles);
          const before = checked(node);
          if (before === undefined)
            stop("ax-unsupported", "The checkbox has no readable two-state value.");
          if (before === entry.checked) break;
          await change(node, entry, "ax.perform", { action: "press" }, true);
          const result = await requireControl(entry, checkboxRoles);
          if (checked(result) !== entry.checked)
            stop("ax-action-failed", "The checkbox did not reflect the requested state.");
          break;
        }
        case "open_menu": {
          if (await condition(entry.expected, menuRoles)) break;
          const node = await requireControl(entry, menuButtonRoles);
          if (!supports(node, "showMenu"))
            stop(
              "ax-unsupported",
              "The menu button does not advertise a dedicated show-menu action.",
            );
          await change(node, entry, "ax.perform", { action: "showMenu" }, true);
          await waitFor(entry.expected, 1000, menuRoles);
          break;
        }
      }
      options.guard();
      options.checkpoint?.complete(completed, "verified");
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
