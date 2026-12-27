import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type {
  DesktopBrowserLinkOperation,
  DesktopBrowserLinkSetup,
  DesktopBrowserLinkStatus,
} from "@t3tools/contracts";

const extension = "chrome-extension://eoiilhchjnbhafmfkgbejigahafenakd";
const prefix = "/cox-browser-link";
const pairDuration = 5 * 60_000;
const grantDuration = 30 * 60_000;
const heartbeatDuration = 16_000;
const requestLimit = 64 * 1024;
const screenshotBytes = 8 * 1024 * 1024;
const maxScreenshotBase64 = Math.ceil(screenshotBytes / 3) * 4;
const screenshotRequestLimit = maxScreenshotBase64 + requestLimit;
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const approvalTimeout = 110_000;
const approvalOperations = new Set<DesktopBrowserLinkOperation["operation"]>([
  "click",
  "upload",
  "key",
  "drag",
  "download",
  "screenshot",
  "upload_artifact",
]);

type LinkErrorCode = "unavailable" | "timeout" | "cancelled";

class LinkError extends Error {
  readonly code: LinkErrorCode;

  constructor(code: LinkErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "LinkError";
  }
}

type Pending = {
  readonly id: string;
  readonly operation: DesktopBrowserLinkOperation;
  readonly pngBase64: string | undefined;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanup: () => void;
  delivered: boolean;
};

type TabSet = {
  readonly origin: string;
  active: string;
  readonly tabs: Set<string>;
};

type Link = {
  readonly threadId: string;
  readonly server: Server;
  readonly code: string;
  readonly expiry: number;
  token: string | null;
  grant: { id: string; origin: string; expiry: number } | null;
  tabs: TabSet | null;
  heartbeat: number;
  pending: Pending | null;
};

function sameSecret(expected: string | null, input: unknown): boolean {
  return (
    expected !== null &&
    typeof input === "string" &&
    input.length === expected.length &&
    Buffer.byteLength(input) === expected.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(input))
  );
}

function allowedOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (url.origin !== value || url.username || url.password) return null;
    if (url.protocol === "https:") return value;
    if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      return value;
  } catch {
    return null;
  }
  return null;
}

function pngBytes(value: unknown, maxBytes: number): number | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    value.length > Math.ceil(maxBytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const bytes = (value.length / 4) * 3 - padding;
  if (bytes < pngHeader.length || bytes > maxBytes) return null;
  const header = Buffer.from(value.slice(0, 12), "base64");
  if (!header.subarray(0, pngHeader.length).equals(pngHeader)) return null;
  return bytes;
}

function tabsFromResult(result: unknown, origin: string): TabSet | null {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const value = result as Record<string, unknown>;
  if (value.origin !== origin || typeof value.active !== "string" || !Array.isArray(value.tabs))
    return null;
  const tabs = new Set<string>();
  for (const entry of value.tabs) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const tab = entry as Record<string, unknown>;
    const tabId = typeof tab.tab === "string" ? tab.tab : tab.id;
    if (typeof tabId !== "string" || tabId.length === 0 || tabId.length > 80) return null;
    tabs.add(tabId);
  }
  if (!tabs.has(value.active)) return null;
  return { origin, active: value.active, tabs };
}

function send(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

async function body(request: IncomingMessage, limit = requestLimit) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new Error("Browser link request is too large.");
    chunks.push(bytes);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid browser link request.");
  return value as Record<string, unknown>;
}

export class BrowserLink {
  private readonly links = new Map<string, Link>();

  pending(threadId: string, setup: DesktopBrowserLinkSetup) {
    const link = this.links.get(threadId);
    return (
      !!link && !link.token && link.code === setup.pairingCode && link.expiry > performance.now()
    );
  }

  async start({ threadId }: { readonly threadId: string }): Promise<DesktopBrowserLinkSetup> {
    this.revoke(threadId);
    const server = createServer((request, response) => {
      void this.handle(link, request, response).catch(() => {
        if (!response.headersSent) send(response, 400, { error: "Invalid browser link request." });
      });
    });
    server.headersTimeout = 5_000;
    server.requestTimeout = 10_000;
    server.maxConnections = 8;
    const link: Link = {
      threadId,
      server,
      code: randomBytes(24).toString("base64url"),
      expiry: performance.now() + pairDuration,
      token: null,
      grant: null,
      tabs: null,
      heartbeat: 0,
      pending: null,
    };
    this.links.set(threadId, link);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      if (this.links.get(threadId) !== link || !address || typeof address === "string")
        throw new Error("Browser link setup was cancelled.");
      return { endpoint: `http://127.0.0.1:${address.port}${prefix}`, pairingCode: link.code };
    } catch (error) {
      if (this.links.get(threadId) === link) this.revoke(threadId);
      else {
        server.close();
        server.closeAllConnections();
      }
      throw error;
    }
  }

  status(threadId: string): DesktopBrowserLinkStatus {
    const link = this.links.get(threadId);
    if (!link) return { paired: false, origin: null, connected: false };
    this.refresh(link);
    if (this.links.get(threadId) !== link) return { paired: false, origin: null, connected: false };
    return {
      paired: link.token !== null,
      origin: link.grant?.origin ?? null,
      connected: link.token !== null && link.grant !== null,
    };
  }

  revoke(threadId?: string) {
    if (threadId !== undefined) {
      const link = this.links.get(threadId);
      if (!link) return;
      this.links.delete(threadId);
      this.dispose(link);
      return;
    }
    const links = [...this.links.values()];
    this.links.clear();
    for (const link of links) this.dispose(link);
  }

  async execute(
    threadId: string,
    operation: DesktopBrowserLinkOperation,
    signal?: AbortSignal,
    pngBase64?: string,
  ): Promise<unknown> {
    if (signal?.aborted) throw new LinkError("cancelled", "Browser operation was cancelled.");
    const status = this.status(threadId);
    if (operation.operation === "status") return status;
    const link = this.links.get(threadId);
    if (!link || !status.origin)
      throw new Error("No Chrome tab shared with this thread. Open Linked Chrome in the thread.");
    if (operation.operation === "upload_artifact") {
      if (typeof pngBase64 !== "string" || pngBytes(pngBase64, screenshotBytes) === null)
        throw new Error("The approved upload artifact is not a supported PNG.");
    } else if (pngBase64 !== undefined) {
      throw new Error("An approved PNG upload is only valid for upload_artifact.");
    }
    if (operation.operation === "switch") {
      const tabs = link.tabs;
      if (!tabs) throw new Error("List the shared Chrome tabs before switching.");
      if (tabs.origin !== status.origin || !tabs.tabs.has(operation.tab))
        throw new Error("Select a listed Chrome tab in the shared origin.");
      if (tabs.active === operation.tab) throw new Error("That Chrome tab is already shared.");
    }
    if (link.pending) throw new Error("Another linked browser operation is still running.");
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const id = randomBytes(18).toString("base64url");
    let pending: Pending | null = null;
    const abort = () => {
      if (!pending || link.pending !== pending) return;
      this.settle(link, pending, new LinkError("cancelled", "Browser operation was cancelled."));
    };
    const timeout = approvalOperations.has(operation.operation)
      ? approvalTimeout
      : operation.operation === "wait"
        ? operation.timeoutMs + 5_000
        : 10_000;
    const timer = setTimeout(() => {
      if (!pending || link.pending !== pending) return;
      this.clearGrant(link, "Browser operation timed out. Share the tab again.", "timeout");
    }, timeout);
    timer.unref();
    pending = {
      id,
      operation,
      pngBase64,
      resolve,
      reject,
      timer,
      cleanup: () => signal?.removeEventListener("abort", abort),
      delivered: false,
    };
    link.pending = pending;
    if (signal) {
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    }
    return promise;
  }

  private dispose(link: Link) {
    this.clearGrant(link, "Browser link revoked.");
    link.server.close();
    link.server.closeAllConnections();
  }

  private settle(link: Link, pending: Pending, error?: Error, result?: unknown) {
    if (link.pending !== pending) return;
    link.pending = null;
    clearTimeout(pending.timer);
    pending.cleanup();
    if (error) pending.reject(error);
    else pending.resolve(result);
  }

  private clearGrant(link: Link, reason: string, code: LinkErrorCode = "unavailable") {
    link.grant = null;
    link.tabs = null;
    const pending = link.pending;
    if (pending) this.settle(link, pending, new LinkError(code, reason));
  }

  private refresh(link: Link) {
    if (
      link.grant &&
      (link.grant.expiry <= performance.now() || link.heartbeat <= performance.now())
    )
      this.clearGrant(link, "The shared Chrome tab expired or disconnected.");
    if (!link.token && link.expiry <= performance.now() && this.links.get(link.threadId) === link)
      this.revoke(link.threadId);
  }

  private validateResult(link: Link, command: Pending, input: Record<string, unknown>): unknown {
    const result = input.result;
    if (command.operation.operation === "screenshot") {
      if (typeof result !== "object" || result === null || Array.isArray(result))
        throw new Error("The Chrome screenshot result is invalid.");
      const value = result as Record<string, unknown>;
      if (
        typeof value.width !== "number" ||
        !Number.isInteger(value.width) ||
        value.width <= 0 ||
        value.width > 32768 ||
        typeof value.height !== "number" ||
        !Number.isInteger(value.height) ||
        value.height <= 0 ||
        value.height > 32768 ||
        pngBytes(value.pngBase64, screenshotBytes) === null
      )
        throw new Error("The Chrome screenshot result is invalid or too large.");
      return { pngBase64: value.pngBase64, width: value.width, height: value.height };
    }
    if (command.operation.operation === "tabs") {
      const origin = link.grant?.origin;
      const tabs = origin ? tabsFromResult(result, origin) : null;
      if (!tabs) throw new Error("The Chrome tab list is invalid or changed origin.");
      link.tabs = tabs;
      return result;
    }
    if (command.operation.operation === "switch") {
      if (typeof result !== "object" || result === null || Array.isArray(result))
        throw new Error("The Chrome tab switch result is invalid.");
      const value = result as Record<string, unknown>;
      const origin = link.grant?.origin;
      if (!origin || value.origin !== origin)
        throw new Error("The Chrome tab switch left the shared origin.");
      const tabs = link.tabs;
      if (!tabs || !tabs.tabs.has(command.operation.tab) || tabs.origin !== origin)
        throw new Error("The Chrome tab switch left the shared origin.");
      if (value.active !== command.operation.tab)
        throw new Error("The Chrome tab switch did not select the requested tab.");
      tabs.active = command.operation.tab;
      return result;
    }
    return result;
  }

  private async handle(link: Link, request: IncomingMessage, response: ServerResponse) {
    const port = link.server.address();
    if (
      this.links.get(link.threadId) !== link ||
      request.socket.remoteAddress !== "127.0.0.1" ||
      !port ||
      typeof port === "string" ||
      request.headers.host !== `127.0.0.1:${port.port}` ||
      request.headers.origin !== extension
    ) {
      send(response, 403, { error: "Invalid browser link origin." });
      return;
    }
    response.setHeader("Access-Control-Allow-Origin", extension);
    response.setHeader("Vary", "Origin");
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Headers", "content-type");
      response.setHeader("Access-Control-Allow-Methods", "POST");
      response.setHeader("Access-Control-Allow-Private-Network", "true");
      response.writeHead(204).end();
      return;
    }
    if (request.method !== "POST" || request.headers["content-type"] !== "application/json") {
      send(response, 405, { error: "Invalid browser link method." });
      return;
    }
    const screenshotResult =
      request.url === `${prefix}/result` && link.pending?.operation.operation === "screenshot";
    const input = await body(
      request,
      screenshotResult ? screenshotRequestLimit : requestLimit,
    ).catch((error: unknown) => {
      if (screenshotResult && link.pending)
        this.settle(
          link,
          link.pending,
          new LinkError("unavailable", "The Chrome screenshot result is invalid or too large."),
        );
      throw error;
    });
    this.refresh(link);
    if (this.links.get(link.threadId) !== link)
      return send(response, 403, { error: "Browser link expired." });
    if (request.url === `${prefix}/pair`) {
      if (link.token || !sameSecret(link.code, input.code))
        return send(response, 403, { error: "Pairing code is invalid, used or expired." });
      link.token = randomBytes(32).toString("base64url");
      return send(response, 200, { token: link.token });
    }
    if (!sameSecret(link.token, input.token))
      return send(response, 403, { error: "Browser link was revoked." });
    if (request.url === `${prefix}/session`) return send(response, 200, {});
    if (request.url === `${prefix}/share`) {
      const origin = allowedOrigin(input.origin);
      if (!origin || typeof input.grant !== "string" || !/^[a-f\d-]{36}$/.test(input.grant))
        return send(response, 400, { error: "Invalid tab share." });
      this.clearGrant(link, "A different Chrome tab was shared.");
      link.tabs = null;
      link.grant = { id: input.grant, origin, expiry: performance.now() + grantDuration };
      link.heartbeat = performance.now() + heartbeatDuration;
      return send(response, 200, {});
    }
    if (!link.grant || input.grant !== link.grant.id)
      return send(response, 409, { error: "This Chrome tab is no longer shared." });
    link.heartbeat = performance.now() + heartbeatDuration;
    switch (request.url) {
      case `${prefix}/revoke`:
        this.clearGrant(link, "This Chrome tab was unshared or navigated.");
        return send(response, 200, {});
      case `${prefix}/next`: {
        const command = link.pending;
        if (!command || command.delivered) return send(response, 200, { command: null });
        command.delivered = true;
        return send(response, 200, {
          command: {
            ...command.operation,
            id: command.id,
            ...(command.pngBase64 === undefined ? {} : { pngBase64: command.pngBase64 }),
          },
        });
      }
      case `${prefix}/permit`: {
        const command = link.pending;
        if (!command || !command.delivered || command.id !== input.id)
          return send(response, 409, { error: "Stale Chrome operation." });
        return send(response, 200, {});
      }
      case `${prefix}/result`: {
        const command = link.pending;
        if (!command || !command.delivered || command.id !== input.id)
          return send(response, 409, { error: "Stale Chrome operation." });
        if (input.ok !== true)
          return (
            this.settle(
              link,
              command,
              new LinkError(
                "unavailable",
                typeof input.error === "string"
                  ? input.error.slice(0, 300)
                  : "The Chrome operation did not complete.",
              ),
            ),
            send(response, 200, {})
          );
        let result: unknown;
        try {
          result = this.validateResult(link, command, input);
        } catch (error) {
          this.settle(
            link,
            command,
            new LinkError(
              "unavailable",
              error instanceof Error ? error.message : "The Chrome result is invalid.",
            ),
          );
          return send(response, 200, {});
        }
        this.settle(link, command, undefined, result);
        return send(response, 200, {});
      }
      default:
        return send(response, 404, { error: "Unknown browser link route." });
    }
  }
}
