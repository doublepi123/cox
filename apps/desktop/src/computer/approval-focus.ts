import { isBackendNavigation } from "../config.ts";
import type { WindowAccess } from "../window-access.ts";

export type ApprovalFocusError = {
  readonly code: "timeout" | "cancelled";
  readonly message: string;
};

type ApprovalPageKind = "settings" | "usage";

export type ApprovalFocusHost<W> = {
  currentMain(): W | undefined;
  isDestroyed(target: W): boolean;
  access(target: W): WindowAccess | undefined;
  owner(target: W): W | undefined;
  pageKind(target: W): ApprovalPageKind | undefined;
  url(target: W): string;
  focusedWindow(): W | undefined;
  subscribeFocus(listener: (target: W) => void): () => void;
  subscribeClosed(target: W, listener: () => void): () => void;
  timeoutMs?: number;
};

function approvalRoute(kind: "main" | ApprovalPageKind, url: string, origin: string): boolean {
  if (!isBackendNavigation(url, origin)) return false;
  if (kind === "main") return true;
  try {
    const { pathname } = new URL(url);
    return kind === "settings"
      ? pathname === "/settings" || pathname.startsWith("/settings/")
      : pathname === "/usage";
  } catch {
    return false;
  }
}

function trustedLocalMain<W>(host: ApprovalFocusHost<W>, parent: W): WindowAccess | undefined {
  if (host.currentMain() !== parent || host.isDestroyed(parent)) return undefined;
  const access = host.access(parent);
  if (!access || access.kind !== "local") return undefined;
  return approvalRoute("main", host.url(parent), access.origin) ? access : undefined;
}

export function isTrustedApprovalWindow<W>(
  host: ApprovalFocusHost<W>,
  parent: W,
  target: W,
): boolean {
  const parentAccess = trustedLocalMain(host, parent);
  if (!parentAccess) return false;
  if (target === parent) return true;
  if (host.isDestroyed(target)) return false;
  const kind = host.pageKind(target);
  if (kind !== "settings" && kind !== "usage") return false;
  if (host.owner(target) !== parent) return false;
  const access = host.access(target);
  if (!access || access.kind !== "local" || access.origin !== parentAccess.origin) return false;
  return approvalRoute(kind, host.url(target), access.origin);
}

export function focusedTrustedApprovalWindow<W>(
  host: ApprovalFocusHost<W>,
  parent: W,
): W | undefined {
  const target = host.focusedWindow();
  return target !== undefined && isTrustedApprovalWindow(host, parent, target) ? target : undefined;
}

function cancelledError(): ApprovalFocusError {
  return { code: "cancelled", message: "The computer approval request was cancelled." };
}

export async function waitForTrustedApprovalWindow<W>(
  host: ApprovalFocusHost<W>,
  parent: W,
  signal: AbortSignal,
  onWaiting?: () => void,
): Promise<W> {
  if (signal.aborted || !isTrustedApprovalWindow(host, parent, parent)) throw cancelledError();
  const focused = focusedTrustedApprovalWindow(host, parent);
  if (focused !== undefined) return focused;
  onWaiting?.();
  if (signal.aborted || !isTrustedApprovalWindow(host, parent, parent)) throw cancelledError();
  const { promise, resolve, reject } = Promise.withResolvers<W>();
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeFocus: (() => void) | undefined;
  let unsubscribeClosed: (() => void) | undefined;
  const finish = (error?: ApprovalFocusError, target?: W) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    timer = undefined;
    unsubscribeFocus?.();
    unsubscribeFocus = undefined;
    unsubscribeClosed?.();
    unsubscribeClosed = undefined;
    signal.removeEventListener("abort", aborted);
    if (error) reject(error);
    else resolve(target!);
  };
  const aborted = () => finish(cancelledError());
  const closed = () => finish(cancelledError());
  const onFocus = (target: W) => {
    if (settled) return;
    if (!isTrustedApprovalWindow(host, parent, parent)) {
      finish(cancelledError());
      return;
    }
    if (!isTrustedApprovalWindow(host, parent, target)) return;
    finish(undefined, target);
  };
  unsubscribeFocus = host.subscribeFocus(onFocus);
  unsubscribeClosed = host.subscribeClosed(parent, closed);
  signal.addEventListener("abort", aborted, { once: true });
  timer = setTimeout(
    () =>
      finish({
        code: "timeout",
        message: "The computer approval request expired.",
      }),
    host.timeoutMs ?? 25_000,
  );
  return promise;
}
