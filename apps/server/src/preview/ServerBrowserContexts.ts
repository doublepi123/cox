// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { constVoid } from "effect/Function";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";

import { sandboxDisabled } from "./PreviewBrowserHost.ts";

// Playwright needs its files on disk. createRequire also resolves it from a Node SEA executable.
const requirePlaywright = NodeModule.createRequire(import.meta.url);
const loadPlaywright = () =>
  requirePlaywright("playwright-core") as typeof import("playwright-core");

const PASSKEYS_SCRIPT = `(() => {
  if (typeof PublicKeyCredential !== "function") return;
  const container = CredentialsContainer.prototype;
  for (const name of ["create", "get"]) {
    const native = container[name];
    const replacement = {
      async [name](options) {
        if (!options?.publicKey || options.mediation === "conditional") {
          return native.call(this, options);
        }
        // Headless Chromium has no prompt and can leave a request pending for hours. A page can't tell
        // whether a security key is plugged into the host, hence a deadline and not a refusal.
        const deadline = new AbortController();
        const timer = setTimeout(() => {
          const message =
            "No passkey or security key answered in this Cox browser tab. Choose another sign-in method, or use your own browser.";
          console.warn(message);
          deadline.abort(new DOMException(message, "NotAllowedError"));
        }, 30_000);
        try {
          const signal = AbortSignal.any(
            options.signal !== undefined ? [options.signal, deadline.signal] : [deadline.signal],
          );
          // A copy would drop inherited and non-enumerable options, which Chromium reads.
          const bounded = new Proxy(
            {},
            {
              get: (_, key) => (key === "signal" ? signal : options[key]),
            },
          );
          return await native.call(this, bounded);
        } finally {
          clearTimeout(timer);
        }
      },
    };
    container[name] = replacement[name];
  }
})();`;

interface Options {
  readonly profilesDir: string;
  readonly executable: () => Promise<string>;
  /**
   * A path that starts `executable`, such as one that moves Chrome out of the server's cgroup.
   * Released after the whole launch call, since Playwright retries the same path after a glibc race.
   */
  readonly launcher?: (
    executable: string,
  ) => Promise<{ readonly path: string; readonly release: () => Promise<void> } | undefined>;
  readonly diagnose?: (executable: string, cause: unknown) => Promise<unknown>;
  readonly env?: NodeJS.ProcessEnv;

  readonly idleBrowserMs?: number;
  readonly onContextClose?: (context: BrowserContext) => void;
}

const UA_PLATFORMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
};

/** Change user agent and Sec-CH-UA together; sites block mismatches. */
const chromeIdentity = (
  headlessUserAgent: string,
  host: { readonly platform: NodeJS.Platform; readonly arch: string; readonly release: string },
) => {
  const version = /HeadlessChrome\/((\d+)[\d.]*)/.exec(headlessUserAgent);
  const fullVersion = version?.[1];
  const major = version?.[2];
  if (!version || !fullVersion || !major) return null;
  const brands = (names: (version: string) => string) => [
    { brand: "Chromium", version: names(major) },
    { brand: "Google Chrome", version: names(major) },
    { brand: "Not A(Brand", version: names("99") },
  ];
  return {
    userAgent: headlessUserAgent.replace(version[0], `Chrome/${major}.0.0.0`),
    userAgentMetadata: {
      brands: brands((value) => value),
      fullVersionList: brands((value) => (value === major ? fullVersion : `${value}.0.0.0`)),
      platform: UA_PLATFORMS[host.platform] ?? "Unknown",
      platformVersion: host.platform === "linux" ? host.release : "",
      architecture: host.arch.startsWith("arm") ? "arm" : "x86",
      bitness: host.arch.endsWith("64") ? "64" : "32",
      model: "",
      mobile: false,
      wow64: false,
    },
  };
};

export const presentAsChrome = async (
  cdp: CDPSession,
  host: { readonly platform: NodeJS.Platform; readonly arch: string },
) => {
  const { userAgent } = await cdp.send("Browser.getVersion");
  const identity = chromeIdentity(userAgent, { ...host, release: NodeOS.release() });
  if (identity) await cdp.send("Emulation.setUserAgentOverride", identity);
};

const previewPermissions = new WeakMap<BrowserContext, Promise<void>>();

/**
 * Chromium drops a context's overrides when the session that set them detaches, and a later grant
 * replaces the whole set, so one context-long session grants both at once. Loopback only, as on
 * desktop: Playwright's `local-network-access` would also grant LAN, which the desktop denies.
 */
export const grantPreviewPermissions = (context: BrowserContext, page: Page) => {
  let granted = previewPermissions.get(context);
  if (!granted) {
    granted = setPreviewPermissions(context, page);
    previewPermissions.set(context, granted);
    void granted.catch(() => previewPermissions.delete(context));
  }
  return granted;
};

const pageBrowserContextId = async (context: BrowserContext, page: Page) => {
  const pageSession = await context.newCDPSession(page);
  try {
    const { targetInfo } = await pageSession.send("Target.getTargetInfo");
    return targetInfo.browserContextId;
  } finally {
    await pageSession.detach().catch(constVoid);
  }
};

const setPreviewPermissions = async (context: BrowserContext, page: Page) => {
  const browser = context.browser();
  if (!browser) throw new Error("The preview context has no browser.");
  const browserContextId = await pageBrowserContextId(context, page);
  // Registered before the session exists, so a close during its creation still detaches it.
  let session: CDPSession | undefined;
  let closed = false;
  context.once("close", () => {
    closed = true;
    void session?.detach().catch(constVoid);
  });
  const created = await browser.newBrowserCDPSession();
  session = created;
  try {
    if (closed) throw new Error("The preview context closed.");
    await created.send("Browser.grantPermissions", {
      ...(browserContextId ? { browserContextId } : {}),
      permissions: ["clipboardSanitizedWrite", "loopbackNetwork"],
    });
  } catch (cause) {
    await created.detach().catch(constVoid);
    throw cause;
  }
};

interface CdpSession {
  send(method: string, params?: object): Promise<unknown>;
  createChildSession(...args: ReadonlyArray<unknown>): CdpSession;
}

/** Playwright's in-process object behind a client one. A Playwright update may move what it holds. */
const implOf = <Impl>(client: Browser | BrowserContext | Page) => {
  const { _connection: connection } = client as unknown as {
    readonly _connection?: { readonly toImpl?: (client: unknown) => Impl | undefined };
  };
  return connection?.toImpl?.(client);
};

/**
 * Stops and starts the frames of a headless page by hiding it like a background tab, so its timers
 * and sockets go on. Chromium counts the focus emulation Playwright turns on for each page as
 * someone watching it, and only the session that turned it on can turn it off. Without that session
 * the page paints on.
 */
export const pagePainting = async (page: Page) => {
  const session = implOf<{
    readonly delegate?: { readonly _mainFrameSession?: { readonly _client?: CdpSession } };
  }>(page)?.delegate?._mainFrameSession?._client;
  const target = (await session?.send("Browser.getWindowForTarget").catch(constVoid)) as
    | { readonly windowId: number }
    | undefined;
  if (!session || !target) return undefined;
  const { windowId } = target;
  const emulateFocus = (enabled: boolean) =>
    session.send("Emulation.setFocusEmulationEnabled", { enabled }).catch(constVoid);
  const setWindow = (windowState: "normal" | "minimized") =>
    session.send("Browser.setWindowBounds", { windowId, bounds: { windowState } }).catch(constVoid);
  let fullscreen = false;
  // The commands leave at once, so whatever the caller sends next finds the page as it asked.
  return (painting: boolean) => {
    if (painting) {
      if (!fullscreen) void setWindow("normal");
      void emulateFocus(true);
      return;
    }
    fullscreen = false;
    void emulateFocus(false);
    void setWindow("minimized");
    // Chromium does not minimize a page in fullscreen, and "normal" would take it out of that.
    void session.send("Browser.getWindowBounds", { windowId }).then((window) => {
      const { bounds } = window as { readonly bounds: { readonly windowState?: string } };
      fullscreen = bounds.windowState === "fullscreen";
    }, constVoid);
  };
};

export class ServerBrowserContexts {
  private readonly options: Options;
  private readonly contexts = new Map<string, Promise<BrowserContext>>();
  private readonly clearing = new Map<string, Promise<void>>();
  private browser: Promise<Browser> | undefined;
  private closing: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingSharedContexts = 0;

  constructor(options: Options) {
    this.options = options;
  }

  private async launchOptions() {
    const executable = await this.options.executable();
    const env = this.options.env ?? process.env;
    return {
      executable,
      env,
      args: [
        "--disable-gpu",
        "--force-device-scale-factor=2",
        "--disable-blink-features=AutomationControlled",
      ],
      ignoreDefaultArgs: ["--enable-automation"],
      headless: true,
      // Only an explicit operator opt-out disables sandboxing. Launch errors never do.
      chromiumSandbox: !sandboxDisabled(env),
    };
  }

  private async launch<A>(executable: string, start: (executablePath: string) => Promise<A>) {
    let release: (() => Promise<void>) | undefined;
    try {
      const launcher = await this.options.launcher?.(executable);
      release = launcher?.release;
      return await start(launcher?.path ?? executable);
    } catch (cause) {
      throw (await this.options.diagnose?.(executable, cause)) ?? cause;
    } finally {
      await release?.().catch(constVoid);
    }
  }

  private sharedBrowser() {
    if (!this.browser) {
      const launched = this.launchOptions().then(async ({ executable, ...options }) => {
        const { chromium } = loadPlaywright();
        const browser = await this.launch(executable, (executablePath) =>
          chromium.launch({ ...options, executablePath }),
        );
        browser.on("disconnected", () => {
          if (this.browser === launched) this.browser = undefined;
        });
        return browser;
      });
      this.browser = launched;
      void launched.catch(() => {
        if (this.browser === launched) this.browser = undefined;
      });
    }
    return this.browser;
  }

  private async sharedContext(options?: Parameters<Browser["newContext"]>[0]) {
    clearTimeout(this.idleTimer);
    this.pendingSharedContexts++;
    const launched = this.sharedBrowser();
    try {
      const context = await (await launched).newContext(options);
      context.on("close", () => this.retireWhenIdle(launched));
      return context;
    } finally {
      this.pendingSharedContexts--;
      this.retireWhenIdle(launched);
    }
  }

  private retireWhenIdle(launched: Promise<Browser>) {
    const delay = this.options.idleBrowserMs;
    if (delay === undefined || this.closing || this.pendingSharedContexts > 0) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.retire(launched), delay);
    this.idleTimer.unref();
  }

  private async retire(launched: Promise<Browser>) {
    const browser = await launched.catch(() => undefined);
    if (!browser || this.browser !== launched || this.pendingSharedContexts > 0) return;
    if (browser.contexts().length > 0) return;
    this.browser = undefined;
    await browser.close().catch(constVoid);
  }

  contextFor(profileId: string, isolationKey?: string): Promise<BrowserContext> {
    if (this.closing) return Promise.reject(new Error("The preview browser is closed."));
    const key = JSON.stringify([profileId, isolationKey ?? null]);
    const cached = this.contexts.get(key);
    if (cached) return cached;
    const cleared = this.clearing.get(key)?.catch(constVoid) ?? Promise.resolve();
    const pending = cleared
      .then(() => {
        if (this.closing) throw new Error("The preview browser is closed.");
        return this.createContext(profileId, isolationKey);
      })
      .then(async (context) => {
        context.on("close", () => {
          if (this.contexts.get(key) === pending) this.contexts.delete(key);
          this.options.onContextClose?.(context);
        });
        for (const page of context.pages()) await page.close().catch(constVoid);
        if (this.closing) {
          await context.close().catch(constVoid);
          throw new Error("The preview browser is closed.");
        }
        await context.addInitScript(PASSKEYS_SCRIPT);
        return context;
      });
    this.contexts.set(key, pending);
    void pending.catch(() => {
      if (this.contexts.get(key) === pending) this.contexts.delete(key);
    });
    return pending;
  }

  private async createContext(profileId: string, isolationKey?: string) {
    const contextOptions = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 };
    if (isolationKey !== undefined || profileId === INCOGNITO_BROWSER_PROFILE_ID) {
      return this.sharedContext(contextOptions);
    }
    const directory = this.profileDirectory(profileId);
    await NodeFSP.mkdir(directory, { recursive: true });
    const { executable, ...options } = await this.launchOptions();
    const { chromium } = loadPlaywright();
    return this.launch(executable, (executablePath) =>
      chromium.launchPersistentContext(directory, {
        ...options,
        ...contextOptions,
        executablePath,
      }),
    );
  }

  private profileDirectory(profileId: string) {
    const encoded = encodeURIComponent(profileId);
    return NodePath.join(
      this.options.profilesDir,
      profileId === "." || profileId === ".." ? encoded.replaceAll(".", "%2E") : encoded,
    );
  }

  async scratchPage() {
    if (this.closing) throw new Error("The preview browser is closed.");
    const context = await this.sharedContext();
    try {
      const page = await context.newPage();
      page.once("close", () => void context.close().catch(constVoid));
      return page;
    } catch (cause) {
      await context.close().catch(constVoid);
      throw cause;
    }
  }

  async clearProfile(profileId: string) {
    if (profileId === INCOGNITO_BROWSER_PROFILE_ID) return;
    const key = JSON.stringify([profileId, null]);
    const existing = this.clearing.get(key);
    if (existing) return existing;
    const clearing = (async () => {
      const pending = this.contexts.get(key);
      if (pending) {
        this.contexts.delete(key);
        const context = await pending.catch(() => undefined);
        await context?.close();
      }
      await NodeFSP.rm(this.profileDirectory(profileId), { recursive: true, force: true });
    })();
    this.clearing.set(key, clearing);
    try {
      await clearing;
    } finally {
      if (this.clearing.get(key) === clearing) this.clearing.delete(key);
    }
  }

  close() {
    this.closing ??= this.dispose();
    return this.closing;
  }

  private async dispose() {
    clearTimeout(this.idleTimer);
    await Promise.allSettled([
      ...this.clearing.values(),
      ...[...this.contexts.values()].map(async (pending) => (await pending).close()),
    ]);
    const browser = await this.browser?.catch(() => undefined);
    await browser?.close().catch(constVoid);
    this.contexts.clear();
  }
}
