import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import { PlatformConnectionSource } from "@t3tools/client-runtime/platform";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { afterEach, vi } from "vite-plus/test";
import {
  currentClientMetadata,
  layerPlatformConnectionSource,
  subscribeToApplicationWakeups,
} from "./platform";
const desktopNavigator = {
  userAgent:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  platform: "Linux x86_64",
  maxTouchPoints: 0,
};
const androidPhoneNavigator = {
  userAgent:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
  platform: "Linux armv8l",
  maxTouchPoints: 5,
};
const androidTabletNavigator = {
  userAgent:
    "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  platform: "Linux armv8l",
  maxTouchPoints: 5,
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("identifies the local browser without a native bridge", () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0", platform: "Linux", maxTouchPoints: 0 });
  expect(currentClientMetadata()).toMatchObject({ surface: "web" });
});

it("coalesces focus, page restoration and visibility events for one foreground return", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  browser.dispatchEvent(new Event("focus"));
  browser.dispatchEvent(new Event("pageshow"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup).toHaveBeenCalledOnce();
  expect(wakeup).toHaveBeenCalledWith("application-active");
  vi.advanceTimersByTime(501);
  browser.dispatchEvent(new Event("focus"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  unsubscribe();
  browser.dispatchEvent(new Event("focus"));
  browser.dispatchEvent(new Event("pageshow"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup).toHaveBeenCalledTimes(2);
});

it("probes on desktop resume without waiting for a visibility change", () => {
  const browser = new EventTarget();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal(
    "window",
    Object.assign(browser, {
      coxDesktop: {
        onSystemResume(listener: () => void) {
          browser.addEventListener("resume", listener);
          return () => browser.removeEventListener("resume", listener);
        },
      },
    }),
  );
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  browser.dispatchEvent(new Event("resume"));
  browser.dispatchEvent(new Event("focus"));
  expect(wakeup).toHaveBeenCalledExactlyOnceWith("application-active-long");
  unsubscribe();
  expect(browser.dispatchEvent(new Event("resume"))).toBe(true);
  expect(wakeup).toHaveBeenCalledOnce();
});

it("uses the fast long-resume probe after a long background suspension", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  browser.dispatchEvent(new Event("pagehide"));
  vi.advanceTimersByTime(30_000);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  browser.dispatchEvent(new Event("focus"));
  browser.dispatchEvent(new Event("pageshow"));
  expect(wakeup.mock.calls).toEqual([["application-active-long"]]);
  unsubscribe();
});

it("probes a short return even when the desktop page started hidden", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  vi.advanceTimersByTime(1000);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup).toHaveBeenCalledExactlyOnceWith("application-active-probe");
  unsubscribe();
});

it.each(["pageshow", "resume"])("uses a fast probe on browser %s restoration", (type) => {
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  const event = Object.assign(new Event(type), { persisted: true });
  (type === "resume" ? document : browser).dispatchEvent(event);
  expect(wakeup).toHaveBeenCalledWith("application-active-long");
  unsubscribe();
});

it("coalesces repeated full-resume events without delaying the first fast probe", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.dispatchEvent(new Event("resume"));
  browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  browser.dispatchEvent(new Event("focus"));
  expect(wakeup.mock.calls).toEqual([["application-active-long"]]);
  unsubscribe();
});

it("checks a visible page on Wi-Fi or cellular changes and unsubscribes all listeners", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.dispatchEvent(new Event("change"));
  browser.dispatchEvent(new Event("online"));
  expect(wakeup.mock.calls).toEqual([["network-changed"]]);
  vi.advanceTimersByTime(501);
  browser.dispatchEvent(new Event("online"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  document.visibilityState = "hidden";
  vi.advanceTimersByTime(501);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  unsubscribe();
  document.visibilityState = "visible";
  vi.advanceTimersByTime(501);
  connection.dispatchEvent(new Event("change"));
  browser.dispatchEvent(new Event("online"));
  document.dispatchEvent(new Event("resume"));
  expect(wakeup).toHaveBeenCalledTimes(2);
});

it("does not wake connections for a hidden page", () => {
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  browser.dispatchEvent(new Event("focus"));
  browser.dispatchEvent(new Event("pageshow"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup).not.toHaveBeenCalled();
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup).toHaveBeenCalledOnce();
  unsubscribe();
});

it("defers a background network-change probe until the app becomes visible", () => {
  const browser = new EventTarget();
  const connection = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.dispatchEvent(new Event("change"));
  browser.dispatchEvent(new Event("online"));
  expect(wakeup).not.toHaveBeenCalled();
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup.mock.calls).toEqual([["network-changed"]]);
  unsubscribe();
});

it("does not drop a new network change during a rapid background-and-return", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  browser.dispatchEvent(new Event("focus"));
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  connection.dispatchEvent(new Event("change"));
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup.mock.calls).toEqual([["application-active"], ["network-changed"]]);
  unsubscribe();
});

it.each([
  ["desktop", desktopNavigator],
  ["phone", androidPhoneNavigator],
  ["tablet", androidTabletNavigator],
])("uses a fast speculative probe for a short %s background return", (_kind, identity) => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", identity);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(1000);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  browser.dispatchEvent(new Event("focus"));
  browser.dispatchEvent(new Event("pageshow"));
  expect(wakeup.mock.calls).toEqual([["application-active-probe"]]);
  unsubscribe();
});

it("uses the long-resume probe after a long mobile background suspension", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", androidPhoneNavigator);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(30_000);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  browser.dispatchEvent(new Event("focus"));
  expect(wakeup.mock.calls).toEqual([["application-active-long"]]);
  unsubscribe();
});

it("does not treat generic focus on a mobile device as a background probe", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", androidPhoneNavigator);
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  browser.dispatchEvent(new Event("focus"));
  expect(wakeup.mock.calls).toEqual([["application-active"]]);
  unsubscribe();
});

it("keeps a hidden page asleep across freeze and resume until it becomes visible", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(5000);
  document.dispatchEvent(new Event("freeze"));
  vi.advanceTimersByTime(1000);
  document.dispatchEvent(new Event("resume"));
  expect(wakeup).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup.mock.calls).toEqual([["application-active-long"]]);
  unsubscribe();
});

it("measures a long suspension from the hide time across freeze events", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(20_000);
  document.dispatchEvent(new Event("freeze"));
  vi.advanceTimersByTime(10_000);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup.mock.calls).toEqual([["application-active-long"]]);
  unsubscribe();
});

it("ignores quality-only connection changes while retaining online and retry wakes", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.dispatchEvent(new Event("change"));
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).not.toHaveBeenCalled();
  browser.dispatchEvent(new Event("online"));
  browser.dispatchEvent(new Event("cox:connection-retry"));
  expect(wakeup.mock.calls).toEqual([["network-changed"], ["network-changed"]]);
  vi.advanceTimersByTime(501);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  unsubscribe();
});

it("wakes for a real Wi-Fi or cellular switch but not its quality changes", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.dispatchEvent(new Event("change"));
  connection.type = "cellular";
  connection.dispatchEvent(new Event("change"));
  expect(wakeup.mock.calls).toEqual([["network-changed"]]);
  vi.advanceTimersByTime(501);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledOnce();
  connection.type = "wifi";
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  unsubscribe();
});

it("ignores hidden quality changes but defers a real hidden switch", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  connection.dispatchEvent(new Event("change"));
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup.mock.calls).toEqual([["application-active-probe"]]);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  connection.type = "cellular";
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledOnce();
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(wakeup.mock.calls).toEqual([["application-active-probe"], ["network-changed"]]);
  unsubscribe();
});

it.each([
  ["unknown", { type: "unknown" }],
  ["missing", {}],
])("keeps the fallback wake for a %s connection type", (_kind, properties) => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), properties);
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup.mock.calls).toEqual([["network-changed"]]);
  vi.advanceTimersByTime(501);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  unsubscribe();
});

it("falls back to waking when a known connection type becomes unknown", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).not.toHaveBeenCalled();
  connection.type = "unknown";
  connection.dispatchEvent(new Event("change"));
  expect(wakeup.mock.calls).toEqual([["network-changed"]]);
  vi.advanceTimersByTime(501);
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledTimes(2);
  unsubscribe();
});

it("coalesces a rapid real switch into a trailing wake", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.type = "cellular";
  connection.dispatchEvent(new Event("change"));
  expect(wakeup.mock.calls).toEqual([["network-changed"]]);
  vi.advanceTimersByTime(100);
  connection.type = "wifi";
  connection.dispatchEvent(new Event("change"));
  expect(wakeup).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(399);
  expect(wakeup).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(wakeup.mock.calls).toEqual([["network-changed"], ["network-changed"]]);
  unsubscribe();
});

it("drops a pending coalesced network wake on unsubscribe", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const browser = new EventTarget();
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", { ...desktopNavigator, onLine: true, connection });
  const wakeup = vi.fn();
  const unsubscribe = subscribeToApplicationWakeups(wakeup);
  connection.type = "cellular";
  connection.dispatchEvent(new Event("change"));
  vi.advanceTimersByTime(100);
  connection.type = "wifi";
  connection.dispatchEvent(new Event("change"));
  unsubscribe();
  vi.advanceTimersByTime(1000);
  expect(wakeup).toHaveBeenCalledOnce();
});

describe("primary connection discovery", () => {
  it.effect("retains the initial failure and recovers when retry is requested", () =>
    Effect.scoped(
      Effect.gen(function* () {
        vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:4773" } });
        const fetchDescriptor = vi
          .fn()
          .mockResolvedValueOnce(new Response("Unavailable", { status: 500 }))
          .mockResolvedValue(
            Response.json({
              environmentId: "local",
              label: "Local server",
              platform: { os: "linux", arch: "x64" },
              serverVersion: "0.1.0",
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
              capabilities: { repositoryIdentity: true },
            }),
          );
        vi.stubGlobal("fetch", fetchDescriptor);
        const context = yield* Layer.build(layerPlatformConnectionSource);
        const source = Context.get(context, PlatformConnectionSource.PlatformConnectionSource);

        const initial = Option.getOrNull(yield* Stream.runHead(source.registrations));
        expect(initial).toMatchObject({
          registrations: [],
          error: { _tag: "ConnectionTransientError" },
        });

        yield* source.retry;
        const recovered = Option.getOrNull(yield* Stream.runHead(source.registrations));
        expect(recovered).toMatchObject({
          registrations: [{ target: { environmentId: "local", label: "Local server" } }],
          error: null,
        });
      }),
    ),
  );
});
