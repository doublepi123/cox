import {
  ClientCapabilities,
  PlatformConnectionSource,
  Persistence,
} from "@t3tools/client-runtime/platform";
import {
  Connectivity,
  Wakeups,
  type ConnectionAttemptError,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
  mapRemoteEnvironmentError,
} from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { APP_VERSION } from "../branding";
import * as PrimaryEnvironmentHttpLayer from "../environments/primary/httpLayer";
import {
  readPrimaryEnvironmentTarget,
  type PrimaryEnvironmentTarget,
} from "../environments/primary/target";
import { clearComposerDraftsEnvironment } from "../composerDraftStore";

import * as ConnectionStorage from "./storage";
import { browserThreadTriageOutboxStore } from "./threadTriageOutboxStore";
import { clientPresentationMetadata } from "./clientMetadata";

const RECONNECT_EVENT = "cox:connection-retry";

export function requestApplicationReconnect(): void {
  window.dispatchEvent(new Event(RECONNECT_EVENT));
}

function currentNetworkStatus(): "unknown" | "offline" | "online" {
  if (typeof navigator === "undefined") {
    return "unknown";
  }
  return navigator.onLine ? "online" : "offline";
}

function connectionPhysicalType(connection: EventTarget): string | undefined {
  const type = (connection as EventTarget & { readonly type?: unknown }).type;
  if (typeof type !== "string") return undefined;
  const normalized = type.trim().toLowerCase();
  if (normalized === "" || normalized === "unknown" || normalized === "other") {
    return undefined;
  }
  return normalized;
}

const layerConnectivity = Connectivity.layer({
  status: Effect.sync(currentNetworkStatus),
  changes: Stream.callback((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const online = () => Queue.offerUnsafe(queue, "online");
        const offline = () => Queue.offerUnsafe(queue, "offline");
        window.addEventListener("online", online);
        window.addEventListener("offline", offline);
        return { online, offline };
      }),
      ({ online, offline }) =>
        Effect.sync(() => {
          window.removeEventListener("online", online);
          window.removeEventListener("offline", offline);
        }),
    ).pipe(Effect.asVoid),
  ),
});

export function subscribeToApplicationWakeups(
  onWakeup: (reason: Wakeups.ConnectionWakeup) => void,
): () => void {
  const deviceType = currentClientMetadata().deviceType;
  const mobileOrTablet = deviceType === "mobile" || deviceType === "tablet";
  let hiddenAt = document.visibilityState === "hidden" ? Date.now() : undefined;
  let resumedWhileHidden = false;
  let lastWakeupAt = -Infinity;
  let lastWakeupWasLong = false;
  let lastNetworkWakeupAt = -Infinity;
  let networkChangedWhileHidden = false;
  let networkWakeupTimer: ReturnType<typeof setTimeout> | undefined;
  const clearNetworkWakeupTimer = () => {
    if (networkWakeupTimer !== undefined) {
      clearTimeout(networkWakeupTimer);
      networkWakeupTimer = undefined;
    }
  };
  const deliverNetworkWakeup = () => {
    networkChangedWhileHidden = false;
    lastNetworkWakeupAt = Date.now();
    onWakeup("network-changed");
  };
  const scheduleNetworkWakeup = () => {
    if (networkWakeupTimer !== undefined) return;
    const delay = Math.max(0, 500 - (Date.now() - lastNetworkWakeupAt));
    networkWakeupTimer = setTimeout(() => {
      networkWakeupTimer = undefined;
      if (document.visibilityState !== "visible") {
        networkChangedWhileHidden = true;
        return;
      }
      deliverNetworkWakeup();
    }, delay);
  };
  const listener = (event: Event) => {
    if (event.type === "freeze") {
      hiddenAt ??= Date.now();
      resumedWhileHidden = false;
      return;
    }
    if (event.type === "pagehide") {
      hiddenAt ??= Date.now();
      return;
    }
    if (document.visibilityState !== "visible") {
      hiddenAt ??= Date.now();
      if (event.type === "resume") resumedWhileHidden = true;
      return;
    }
    const now = Date.now();
    const backgroundReturn = hiddenAt !== undefined || resumedWhileHidden;
    const longResume =
      (hiddenAt !== undefined && now - hiddenAt >= 30_000) ||
      (event.type === "pageshow" && "persisted" in event && event.persisted === true) ||
      event.type === "resume" ||
      resumedWhileHidden;
    hiddenAt = undefined;
    resumedWhileHidden = false;
    if (
      now - lastWakeupAt < 500 &&
      !networkChangedWhileHidden &&
      (!longResume || lastWakeupWasLong)
    )
      return;
    lastWakeupAt = now;
    lastWakeupWasLong = longResume;
    const reason = longResume
      ? "application-active-long"
      : networkChangedWhileHidden
        ? "network-changed"
        : mobileOrTablet && backgroundReturn
          ? "application-active-probe"
          : "application-active";
    networkChangedWhileHidden = false;
    onWakeup(reason);
  };
  const networkChanged = () => {
    if (document.visibilityState !== "visible") {
      networkChangedWhileHidden = true;
      return;
    }
    const now = Date.now();
    if (now - lastNetworkWakeupAt < 500) {
      scheduleNetworkWakeup();
      return;
    }
    clearNetworkWakeupTimer();
    deliverNetworkWakeup();
  };
  const retryNow = () => {
    clearNetworkWakeupTimer();
    onWakeup("network-changed");
  };
  const connection =
    "connection" in navigator && navigator.connection instanceof EventTarget
      ? navigator.connection
      : undefined;
  let connectionType = connection ? connectionPhysicalType(connection) : undefined;
  const connectionChanged = () => {
    if (connection) {
      const nextType = connectionPhysicalType(connection);
      if (connectionType !== undefined && nextType === connectionType) return;
      connectionType = nextType;
    }
    networkChanged();
  };
  document.addEventListener("visibilitychange", listener);
  document.addEventListener("freeze", listener);
  document.addEventListener("resume", listener);
  const unsubscribeResume = window.coxDesktop?.onSystemResume?.(() =>
    listener(new Event("resume")),
  );
  window.addEventListener("focus", listener);
  window.addEventListener("pageshow", listener);
  window.addEventListener("pagehide", listener);
  window.addEventListener("online", networkChanged);
  window.addEventListener(RECONNECT_EVENT, retryNow);
  connection?.addEventListener("change", connectionChanged);
  return () => {
    clearNetworkWakeupTimer();
    document.removeEventListener("visibilitychange", listener);
    document.removeEventListener("freeze", listener);
    unsubscribeResume?.();
    document.removeEventListener("resume", listener);
    window.removeEventListener("focus", listener);
    window.removeEventListener("pageshow", listener);
    window.removeEventListener("pagehide", listener);
    window.removeEventListener("online", networkChanged);
    window.removeEventListener(RECONNECT_EVENT, retryNow);
    connection?.removeEventListener("change", connectionChanged);
  };
}

const layerWakeups = Wakeups.layer({
  changes: Stream.callback<Wakeups.ConnectionWakeup>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        subscribeToApplicationWakeups((reason) => Queue.offerUnsafe(queue, reason)),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    ).pipe(Effect.asVoid),
  ),
});

export function currentClientMetadata() {
  return clientPresentationMetadata({
    appVersion: APP_VERSION,
    identity: {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
    },
  });
}

const layerCapabilities = Layer.succeed(
  ClientCapabilities.ClientPresentation,
  ClientCapabilities.ClientPresentation.of({ metadata: currentClientMetadata() }),
);

const loadPrimaryConnectionRegistration = Effect.fn(
  "web.connectionPlatform.loadPrimaryConnectionRegistration",
)(function* (resolved: PrimaryEnvironmentTarget) {
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: resolved.target.httpBaseUrl,
  }).pipe(
    Effect.provide(PrimaryEnvironmentHttpLayer.layer),
    Effect.mapError(mapRemoteEnvironmentError),
  );
  return new PrimaryConnectionRegistration({
    target: new PrimaryConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl: resolved.target.httpBaseUrl,
      wsBaseUrl: resolved.target.wsBaseUrl,
    }),
  });
});

export const layerPlatformConnectionSource = Layer.effect(
  PlatformConnectionSource.PlatformConnectionSource,
  Effect.gen(function* () {
    const retries = yield* Queue.unbounded<void>();
    const discoveryError = yield* SubscriptionRef.make<ConnectionAttemptError | null>(null);
    return PlatformConnectionSource.PlatformConnectionSource.of({
      discoveryError,
      retry: Queue.offer(retries, undefined).pipe(Effect.asVoid),
      registrations: Stream.tick("2 seconds").pipe(
        Stream.merge(Stream.fromQueue(retries)),
        Stream.mapEffect(() =>
          loadPrimaryConnectionRegistration(readPrimaryEnvironmentTarget()).pipe(
            Effect.map((registration) => ({
              registrations: [registration] as ReadonlyArray<PrimaryConnectionRegistration>,
              error: null,
            })),
            Effect.catch((error) =>
              Effect.logWarning("Could not discover the local server.", { error }).pipe(
                Effect.as({
                  registrations: [] as ReadonlyArray<PrimaryConnectionRegistration>,
                  error,
                }),
              ),
            ),
          ),
        ),
      ),
    });
  }),
);

const layerEnvironmentOwnedDataCleanup = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(function (environmentId) {
      return Effect.sync(() => {
        clearComposerDraftsEnvironment(environmentId);
      }).pipe(
        Effect.andThen(
          Effect.ignore(browserThreadTriageOutboxStore.clearEnvironment(environmentId)),
        ),
      );
    }),
  }),
);

export const layer = Layer.mergeAll(
  ConnectionStorage.layer,
  layerConnectivity,
  layerWakeups,
  layerCapabilities,
  layerPlatformConnectionSource,
  layerEnvironmentOwnedDataCleanup,
);
