// @effect-diagnostics nodeBuiltinImport:off
import type { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  PiRpcError,
  type PiAdapterV2RuntimePlan,
  type PiRpcConnection,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import { constants as NodeFsConstants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import * as NodePath from "node:path";

export const OMP_PLAN_APPROVE_OPTION = "Approve and execute";
export const OMP_PLAN_REFINE_OPTION = "Refine plan";
const OMP_PLAN_FILE_MAX_BYTES = 256 * 1024;

function record(value: unknown): PiRpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PiRpcRecord)
    : {};
}

export function isOmpPlanApproval(event: PiRpcRecord): boolean {
  if (event.method !== "select" || typeof event.planFilePath !== "string") return false;
  if (event.planFilePath.length === 0) return false;
  const options = Array.isArray(event.options) ? event.options : [];
  return (
    event.approval === true &&
    options.includes(OMP_PLAN_APPROVE_OPTION) &&
    options.includes(OMP_PLAN_REFINE_OPTION)
  );
}

function ompPlanTitlePreview(title: string): { readonly title: string; readonly markdown: string } {
  const match = /^Approve plan "([^\r\n]*)" and start implementation\?\r?\n\r?\n([\s\S]*)$/.exec(
    title,
  );
  if (match !== null) {
    const parsedTitle = match[1]?.trim() ?? "";
    const preview = match[2]?.trimEnd() ?? "";
    return {
      title: parsedTitle.length > 0 ? parsedTitle : "Plan",
      markdown: preview.length > 0 ? preview : title.trim(),
    };
  }
  const trimmed = title.trim();
  return { title: trimmed.length > 0 ? trimmed : "Plan", markdown: trimmed };
}

async function canonicalOmpLocalRoot(
  sessionFile: string | undefined,
  cwd: string | null,
): Promise<string | undefined> {
  if (sessionFile === undefined || sessionFile.length === 0) return undefined;
  let sessionPath = NodePath.resolve(cwd ?? process.cwd(), sessionFile);
  if (!sessionPath.endsWith(".jsonl")) return undefined;
  try {
    sessionPath = await realpath(sessionPath);
  } catch {
    return undefined;
  }
  if (!sessionPath.endsWith(".jsonl")) return undefined;
  const artifactPath = sessionPath.slice(0, -".jsonl".length);
  try {
    const artifactStat = await lstat(artifactPath);
    if (artifactStat.isSymbolicLink() || !artifactStat.isDirectory()) return undefined;
    const sessionDir = await realpath(artifactPath);
    const localPath = NodePath.join(sessionDir, "local");
    const localStat = await lstat(localPath);
    if (localStat.isSymbolicLink() || !localStat.isDirectory()) return undefined;
    const localReal = await realpath(localPath);
    const relative = NodePath.relative(sessionDir, localReal);
    if (
      relative.length === 0 ||
      relative === ".." ||
      relative.startsWith(`..${NodePath.sep}`) ||
      NodePath.isAbsolute(relative) ||
      NodePath.resolve(localReal) !== NodePath.resolve(localPath)
    ) {
      return undefined;
    }
    return localReal;
  } catch {
    return undefined;
  }
}

export async function readContainedOmpPlanFile(
  planFilePath: string,
  input: {
    readonly sessionFile: string | undefined;
    readonly cwd: string | null;
    readonly beforeOpen?: (canonicalTarget: string) => Promise<void> | void;
  },
): Promise<string | undefined> {
  if (planFilePath.length === 0 || !NodePath.isAbsolute(planFilePath)) return undefined;
  const localRoot = await canonicalOmpLocalRoot(input.sessionFile, input.cwd);
  if (localRoot === undefined) return undefined;
  const targetResolved = NodePath.resolve(planFilePath);
  const targetName = NodePath.basename(targetResolved);
  const targetParent = NodePath.dirname(targetResolved);
  try {
    const parentReal = await realpath(targetParent);
    const targetCanonical = NodePath.join(parentReal, targetName);
    const relative = NodePath.relative(localRoot, targetCanonical);
    if (
      relative.length === 0 ||
      relative === ".." ||
      relative.startsWith(`..${NodePath.sep}`) ||
      NodePath.isAbsolute(relative)
    ) {
      return undefined;
    }
    const parentStatBefore = await stat(parentReal);
    if (!parentStatBefore.isDirectory()) return undefined;
    const linkStat = await lstat(targetCanonical);
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) return undefined;
    if (linkStat.size > OMP_PLAN_FILE_MAX_BYTES) return undefined;
    await input.beforeOpen?.(targetCanonical);
    const noFollow = NodeFsConstants.O_NOFOLLOW ?? 0;
    const handle = await open(targetCanonical, NodeFsConstants.O_RDONLY | noFollow);
    try {
      const descriptorStat = await handle.stat();
      if (!descriptorStat.isFile() || descriptorStat.size > OMP_PLAN_FILE_MAX_BYTES)
        return undefined;
      const parentRealAfter = await realpath(parentReal);
      if (NodePath.resolve(parentRealAfter) !== NodePath.resolve(parentReal)) return undefined;
      const parentStatAfter = await stat(parentRealAfter);
      if (
        !parentStatAfter.isDirectory() ||
        parentStatAfter.dev !== parentStatBefore.dev ||
        parentStatAfter.ino !== parentStatBefore.ino
      ) {
        return undefined;
      }
      const targetCanonicalAfter = NodePath.join(parentRealAfter, targetName);
      const relativeAfter = NodePath.relative(localRoot, targetCanonicalAfter);
      if (
        relativeAfter.length === 0 ||
        relativeAfter === ".." ||
        relativeAfter.startsWith(`..${NodePath.sep}`) ||
        NodePath.isAbsolute(relativeAfter)
      ) {
        return undefined;
      }
      const linkAfter = await lstat(targetCanonicalAfter);
      if (linkAfter.isSymbolicLink() || !linkAfter.isFile()) return undefined;
      if (descriptorStat.dev !== linkAfter.dev || descriptorStat.ino !== linkAfter.ino)
        return undefined;
      const buffer = Buffer.allocUnsafe(OMP_PLAN_FILE_MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, OMP_PLAN_FILE_MAX_BYTES + 1, 0);
      if (bytesRead > OMP_PLAN_FILE_MAX_BYTES) return undefined;
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

export const ompPlanApproval: PiAdapterV2RuntimePlan["approval"] = (event, input) =>
  Effect.promise(async () => {
    if (!isOmpPlanApproval(event)) return undefined;
    const preview = ompPlanTitlePreview(typeof event.title === "string" ? event.title : "");
    const markdown = await readContainedOmpPlanFile(
      typeof event.planFilePath === "string" ? event.planFilePath : "",
      { sessionFile: input.sessionFile, cwd: input.cwd },
    );
    return { title: preview.title, markdown: markdown ?? preview.markdown };
  });

export const ompPlanSupported: PiAdapterV2RuntimePlan["supported"] = Effect.fn("ompPlanSupported")(
  function* (connection) {
    const state = record(yield* connection.request({ type: "get_state" }));
    return typeof state.planModeEnabled === "boolean";
  },
);

export const ompPlanRuntime: PiAdapterV2RuntimePlan = {
  supported: ompPlanSupported,
  approval: ompPlanApproval,
  approveLabel: OMP_PLAN_APPROVE_OPTION,
  refineLabel: OMP_PLAN_REFINE_OPTION,
  followUp: (connection, message) =>
    connection.request({ type: "follow_up", message }).pipe(Effect.asVoid),
};

export const applyOmpRuntimePolicy = Effect.fn("OmpRuntime.applyPolicy")(function* (
  connection: PiRpcConnection,
  policy: ProviderAdapterV2RuntimePolicy,
  context?: { readonly continuation?: boolean },
) {
  if (context?.continuation === true) return;
  const wantsPlan = policy.interactionMode === "plan";
  const before = record(yield* connection.request({ type: "get_state" }));
  const planEnabled = before.planModeEnabled;
  if (typeof planEnabled !== "boolean") {
    if (wantsPlan)
      return yield* new PiRpcError({
        operation: "plan",
        detail: "Oh My Pi does not support dedicated Plan mode.",
      });
    return;
  }
  if (
    before.isStreaming === true ||
    before.isCompacting === true ||
    (typeof before.pendingMessageCount === "number" && before.pendingMessageCount > 0)
  ) {
    if (planEnabled !== wantsPlan)
      return yield* new PiRpcError({
        operation: "plan",
        detail:
          "Oh My Pi is busy, so Cox could not verify or switch its plan mode. Wait for the current work to finish and try again.",
      });
    return;
  }
  if (planEnabled === wantsPlan) return;
  const result = record(
    yield* connection.request({
      type: "prompt",
      message: wantsPlan ? "/plan on" : "/plan off",
    }),
  );
  if (result.agentInvoked !== false)
    return yield* new PiRpcError({
      operation: "plan",
      detail: "Oh My Pi did not handle the plan mode switch as a command.",
    });
  const after = record(yield* connection.request({ type: "get_state" }));
  if (after.planModeEnabled !== wantsPlan)
    return yield* new PiRpcError({
      operation: "plan",
      detail: "Oh My Pi did not apply the requested plan mode.",
    });
});
