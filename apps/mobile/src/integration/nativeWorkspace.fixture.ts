import type { InstalledClient as InstalledClientInfo } from "../updates/native";
import type {
  GatewaySignInRequest,
  ProfileUrlRequest,
  ProfileUrlResponse,
} from "../workspace/workspacePlugin";

type LocationListener = (location: { readonly profileId: string; readonly path: string }) => void;

export const native = (() => {
  const locationListeners = new Set<LocationListener>();
  let requestHandler: ((request: ProfileUrlRequest) => Promise<ProfileUrlResponse>) | undefined;
  let gatewaySignInHandler: ((request: GatewaySignInRequest) => Promise<void>) | undefined;
  let openWorkspaceHandler: ((profile: unknown) => Promise<void>) | undefined;
  const calls = {
    savePassword: new Array<unknown>(),
    unlockAndAutofillPassword: new Array<unknown>(),
    deletePassword: new Array<unknown>(),
    requestProfileUrl: new Array<ProfileUrlRequest>(),
    signInToGateway: new Array<GatewaySignInRequest>(),
    openWorkspace: new Array<unknown>(),
    forgetProfile: new Array<unknown>(),
    getInstalledClient: new Array<unknown>(),
    fetchClientManifest: new Array<unknown>(),
    openClientRelease: new Array<unknown>(),
    openPrivacyPolicy: new Array<unknown>(),
  };
  let installedClient: InstalledClientInfo = { channel: "unknown", version: "0.1.16", build: "16" };
  let clientManifest: unknown = { schema: 1, channels: {} };
  let openReleaseHandler: (() => Promise<void>) | undefined;
  let openPrivacyHandler: (() => Promise<void>) | undefined;
  const reset = () => {
    calls.savePassword = [];
    calls.unlockAndAutofillPassword = [];
    calls.deletePassword = [];
    calls.requestProfileUrl = [];
    calls.signInToGateway = [];
    calls.openWorkspace = [];
    calls.forgetProfile = [];
    calls.getInstalledClient = [];
    calls.fetchClientManifest = [];
    calls.openClientRelease = [];
    calls.openPrivacyPolicy = [];
    installedClient = { channel: "unknown", version: "0.1.16", build: "16" };
    clientManifest = { schema: 1, channels: {} };
    openReleaseHandler = undefined;
    openPrivacyHandler = undefined;
    requestHandler = undefined;
    gatewaySignInHandler = undefined;
    openWorkspaceHandler = undefined;
    locationListeners.clear();
  };
  const setUpdateHandlers = (handlers: {
    readonly installed?: {
      readonly channel: "android" | "testflight" | "sideload" | "unknown";
      readonly version: string;
      readonly build: string;
    };
    readonly manifest?: unknown;
    readonly openRelease?: () => Promise<void>;
    readonly openPrivacy?: () => Promise<void>;
  }) => {
    if (handlers.installed) installedClient = handlers.installed;
    if ("manifest" in handlers) clientManifest = handlers.manifest;
    openReleaseHandler = handlers.openRelease;
    openPrivacyHandler = handlers.openPrivacy;
  };
  const updates = {
    getInstalledClient: () => {
      calls.getInstalledClient.push(undefined);
      return Promise.resolve(installedClient);
    },
    fetchClientManifest: () => {
      calls.fetchClientManifest.push(undefined);
      return Promise.resolve({ manifest: clientManifest });
    },
    openPrivacyPolicy: () => {
      calls.openPrivacyPolicy.push(undefined);
      return openPrivacyHandler ? openPrivacyHandler() : Promise.resolve();
    },
    openClientRelease: (options: unknown) => {
      calls.openClientRelease.push(options);
      return openReleaseHandler ? openReleaseHandler() : Promise.resolve();
    },
  };
  const setHandlers = (handlers: {
    readonly requestProfileUrl?: (request: ProfileUrlRequest) => Promise<ProfileUrlResponse>;
    readonly signInToGateway?: (request: GatewaySignInRequest) => Promise<void>;
    readonly openWorkspace?: (profile: unknown) => Promise<void>;
  }) => {
    requestHandler = handlers.requestProfileUrl;
    gatewaySignInHandler = handlers.signInToGateway;
    openWorkspaceHandler = handlers.openWorkspace;
  };
  const emitLocation = (profileId: string, path: string) => {
    for (const listener of locationListeners) listener({ profileId, path });
  };
  const vault = {
    savePassword: (options: unknown) => {
      calls.savePassword.push(options);
      return Promise.resolve();
    },
    unlockAndAutofillPassword: (options: unknown) => {
      calls.unlockAndAutofillPassword.push(options);
      return Promise.resolve();
    },
    deletePassword: (options: unknown) => {
      calls.deletePassword.push(options);
      return Promise.resolve();
    },
  };
  const workspace = {
    requestProfileUrl: (request: ProfileUrlRequest) => {
      calls.requestProfileUrl.push(request);
      if (!requestHandler) {
        return Promise.reject(
          Object.assign(new Error("Unmocked request"), { code: "network_error" }),
        );
      }
      return requestHandler(request);
    },
    signInToGateway: (request: GatewaySignInRequest) => {
      calls.signInToGateway.push(request);
      if (!gatewaySignInHandler) return Promise.resolve();
      return gatewaySignInHandler(request);
    },
    openWorkspace: (profile: unknown) => {
      calls.openWorkspace.push(profile);
      return openWorkspaceHandler ? openWorkspaceHandler(profile) : Promise.resolve();
    },
    closeWorkspace: () => Promise.resolve(),
    forgetProfile: (profile: unknown) => {
      calls.forgetProfile.push(profile);
      return Promise.resolve();
    },
    addListener: (event: string, listener: LocationListener) => {
      if (event === "workspaceLocation") locationListeners.add(listener);
      return Promise.resolve({
        remove: () => {
          locationListeners.delete(listener);
          return Promise.resolve();
        },
      });
    },
  };
  return { calls, emitLocation, reset, setHandlers, setUpdateHandlers, vault, workspace, updates };
})();
