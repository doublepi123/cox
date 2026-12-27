import type { DesktopComputerAction, DesktopComputerError } from "@t3tools/contracts";
import { isProtectedComputerNode, normalizeComputerTitle } from "./workflow.ts";

type FormAction = Extract<DesktopComputerAction, { kind: "fillForm" }>;
type Field = FormAction["fields"][number];
type Failure = Pick<DesktopComputerError, "code" | "message" | "recovery">;
type Window = {
  id: string;
  pid: number;
  app: string;
  title: string;
  focused: boolean;
  processStart: number | null;
};
type Node = {
  ref: string;
  role: string;
  nativeRole: string;
  label: string;
  value: string;
};

const fieldRoles = new Set(["textfield", "textarea", "edit", "axtextfield", "axtextarea"]);
const maxFormFields = 10;
const maxQueryMatches = 60;
const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function readWindow(windows: unknown, id: string): Window | null {
  if (!Array.isArray(windows)) return null;
  const matches = windows.map(object).filter((entry) => entry?.id === id);
  const w = matches.length === 1 ? matches[0] : undefined;
  if (
    !w ||
    typeof w.pid !== "number" ||
    !Number.isSafeInteger(w.pid) ||
    w.pid < 1 ||
    typeof w.app !== "string" ||
    typeof w.title !== "string"
  )
    return null;
  const processStart = object(w.identity)?.processStart;
  return {
    id,
    pid: w.pid,
    app: w.app,
    title: w.title,
    focused: w.focused === true,
    processStart: typeof processStart === "number" ? processStart : null,
  };
}

const labelOf = (node: Record<string, unknown>) =>
  [node.title, node.description]
    .find((label): label is string => typeof label === "string" && label.trim().length > 0)
    ?.trim();

const sameField = (node: Record<string, unknown>, field: Field) => {
  const role = field.role?.toLowerCase().trim();
  return (
    labelOf(node) === field.title.trim() &&
    (role === undefined ||
      [node.role, node.nativeRole].some(
        (part) => typeof part === "string" && part.toLowerCase() === role,
      ))
  );
};

const stop = (code: Failure["code"], message: string, recovery?: string): never => {
  throw { code, message, ...(recovery ? { recovery } : {}) } satisfies Failure;
};

function readField(raw: unknown, field: Field): Node {
  const n = object(raw);
  if (!n || !sameField(n, field)) return stop("stale-ref", "The form field changed.");
  const role = typeof n.role === "string" ? n.role : "";
  const nativeRole = typeof n.nativeRole === "string" ? n.nativeRole : "";
  if (isProtectedComputerNode(n) || object(n.evidence)?.value === "unknown")
    return stop("protected", "Cox cannot safely verify this field.");
  if (!fieldRoles.has(role.toLowerCase()) && !fieldRoles.has(nativeRole.toLowerCase()))
    return stop("ax-unsupported", "Only editable text fields are supported by this tool.");
  if (n.enabled !== true || typeof n.ref !== "string" || !n.ref)
    return stop(
      "ax-unsupported",
      "The form field is not enabled or has no accessibility reference.",
    );
  if (n.value !== null && typeof n.value !== "string")
    return stop("ax-unsupported", "The form field value is not readable.");
  return { ref: n.ref, role, nativeRole, label: labelOf(n)!, value: n.value ?? "" };
}

export async function fillComputerForm(
  action: FormAction,
  options: {
    guard(): void;
    wait(ms: number): Promise<void>;
    rpc(method: string, params: unknown): Promise<unknown>;
    failure(error: unknown): Failure;
    progress(completed: number, total: number): void;
  },
) {
  let completed = 0;
  let mayHaveChanged = false;
  let window: Window | null = null;
  const step = (method: string, params: unknown) => {
    options.guard();
    return options.rpc(method, params);
  };
  const verifyWindow = async (requireSameFocus = false) => {
    const current = readWindow(await step("windows", {}), action.windowId);
    const previous = window;
    window = current;
    if (!current) stop("not-found", "The selected window is no longer available.");
    if (
      previous &&
      current &&
      ((requireSameFocus && previous.focused !== current.focused) ||
        previous.pid !== current.pid ||
        previous.app !== current.app ||
        normalizeComputerTitle(previous.title) !== normalizeComputerTitle(current.title) ||
        previous.processStart !== current.processStart)
    )
      stop("not-found", "The selected window or page changed. No further fields were touched.");
  };
  const queryField = async (field: Field) => {
    const result = await step("ax.query", {
      target: action.windowId,
      query: { title: field.title.trim(), limit: maxQueryMatches },
    });
    if (!Array.isArray(result) || result.length >= maxQueryMatches)
      return stop("ax-not-found", "Could not uniquely locate the requested form field.");
    const matches = result.map(object).filter((node) => node && sameField(node, field));
    if (matches.length !== 1)
      return stop(
        "ax-not-found",
        "The form field was missing or ambiguous. Check the latest UI tree.",
      );
    return readField(matches[0], field);
  };

  try {
    if (action.fields.length < 1 || action.fields.length > maxFormFields)
      stop("invalid", "Provide between 1 and 10 form fields.");
    const titles = action.fields.map((field) => field.title.trim());
    if (titles.some((title) => !title) || new Set(titles).size !== titles.length)
      stop("invalid", "Provide distinct, non-empty form field labels.");
    await verifyWindow();
    const before: Node[] = [];
    for (const field of action.fields) before.push(await queryField(field));
    if (new Set(before.map((node) => node.ref)).size !== before.length)
      stop("invalid", "Two field selectors resolved to the same element.");

    options.progress(0, action.fields.length);
    for (const [index, field] of action.fields.entries()) {
      await verifyWindow();
      const current = await queryField(field);
      const expected = before[index]!;
      if (
        current.label !== expected.label ||
        current.role !== expected.role ||
        current.nativeRole !== expected.nativeRole ||
        current.value !== expected.value
      )
        stop(
          "stale-ref",
          "The form was changed after preflight. Inspect the current window before resuming.",
        );
      options.guard();
      if (current.value !== field.value) {
        mayHaveChanged = true;
        await step("ax.setValue", { ref: current.ref, value: field.value });
        const readBack = async () => {
          const node = readField(await step("ax.node", { ref: current.ref }), field);
          if (
            node.ref !== current.ref ||
            node.role !== current.role ||
            node.nativeRole !== current.nativeRole
          )
            stop("stale-ref", "The form field changed during verification.");
          return node;
        };
        let verified = await readBack();
        // Chrome can expose the original blank value briefly after a successful AX write.
        if (current.value === "" && field.value !== "" && verified.value === "") {
          options.guard();
          await options.wait(200);
          await verifyWindow(true);
          verified = await readBack();
        }
        if (verified.value !== field.value)
          stop(
            "ax-action-failed",
            "The app did not reflect the requested value; inspect the field before retrying.",
          );
        mayHaveChanged = false;
      }
      completed += 1;
      options.progress(completed, action.fields.length);
    }
    await verifyWindow();
    const capture = action.screenshot
      ? await step("capture", { target: action.windowId })
      : undefined;
    options.guard();
    if (action.screenshot && typeof object(capture)?.data !== "string")
      stop("capture-failed", "The fields were filled, but the screenshot could not be captured.");
    return { window, completed, remaining: 0, status: "completed" as const, capture };
  } catch (error) {
    return {
      window,
      completed,
      remaining: action.fields.length - completed,
      status: "blocked" as const,
      failure: options.failure(error),
      ...(mayHaveChanged ? { mayHaveChanged: true } : {}),
    };
  }
}
