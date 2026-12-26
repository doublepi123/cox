import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { RemoteGatewayRequiredError } from "@t3tools/shared/remoteServerAdmission";
import { ServerEditorSheet } from "./components/ServerEditorSheet";
import { ServerList } from "./components/ServerList";
import { Sheet } from "./components/Sheet";
import type { SavedServerProfile, ServerDraft } from "./connections/store";
import { ConnectionStore } from "./connections/store";
import {
  applyLocale,
  formatConnectionError,
  readInitialLocale,
  translator,
  type Locale,
} from "./i18n";
import { applyThemePreference, readThemePreference, type ThemePreference } from "./theme";
import {
  getInstalledClient,
  fetchClientManifest,
  openClientRelease,
  openPrivacyPolicy,
  privacyPolicyUrl,
} from "./updates/native";
import {
  checkClientUpdate,
  snoozeClientRelease,
  type ClientRelease,
  type InstalledClient,
} from "./updates/clientUpdate";
import {
  forgetWorkspaceProfile,
  hasNativeWorkspace,
  openWorkspace,
  subscribeWorkspaceLocation,
} from "./workspace/workspacePlugin";

type ActiveSheet =
  | {
      readonly kind: "editor";
      readonly profile: SavedServerProfile | null;
      readonly origin: string;
    }
  | { readonly kind: "forget"; readonly profile: SavedServerProfile }
  | {
      readonly kind: "update";
      readonly installed: InstalledClient;
      readonly release: ClientRelease;
    }
  | null;

interface AppProps {
  readonly store: ConnectionStore;
}

export function App({ store }: AppProps) {
  const { profiles } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [autoRestoreId] = useState<string | null>(() =>
    hasNativeWorkspace() ? store.getSnapshot().lastOpenedProfileId : null,
  );
  const [locale, setLocale] = useState<Locale>(readInitialLocale);
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference);
  const [sheet, setSheet] = useState<ActiveSheet>(null);
  const [busyId, setBusyId] = useState<string | null>(autoRestoreId);
  const connectingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<{
    readonly profile: SavedServerProfile;
    readonly index: number;
  } | null>(null);
  const [update, setUpdate] = useState<{
    readonly installed: InstalledClient;
    readonly release: ClientRelease;
  } | null>(null);
  const [installedClient, setInstalledClient] = useState<InstalledClient | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [privacyOpenFailed, setPrivacyOpenFailed] = useState(false);
  const t = translator(locale);

  useEffect(() => {
    applyLocale(locale);
    document.title = `${translator(locale)("appTitle")} - Cox Mobile`;
  }, [locale]);

  useEffect(() => applyThemePreference(theme), [theme]);

  useEffect(() => {
    if (!hasNativeWorkspace()) return;
    let active = true;
    let checking = false;
    const check = async (manual = false) => {
      if (checking || (!manual && (document.visibilityState !== "visible" || sheet || busyId)))
        return;
      checking = true;
      try {
        const installed = await getInstalledClient();
        if (active) setInstalledClient(installed);
        if (installed.channel === "unknown") {
          if (manual) {
            await openClientRelease(installed.channel, installed.version);
            if (active) setUpdateMessage(t("updateOpenedOfficial"));
          }
          return;
        }
        const result = await checkClientUpdate({
          installed,
          fetchManifest: fetchClientManifest,
          storage: localStorage,
          now: Date.now(),
          manual,
        });
        if (active) {
          setUpdate(result.release ? { installed, release: result.release } : null);
          setUpdateMessage(manual ? t(result.release ? "updateAvailable" : "updateCurrent") : null);
        }
      } catch {
        if (active && manual) setUpdateMessage(t("updateCheckFailed"));
      } finally {
        checking = false;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void check();
    };
    void check();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [sheet, busyId, locale]);

  const checkForUpdate = async () => {
    if (sheet || busyId || document.visibilityState !== "visible") return;
    setUpdateMessage(null);
    try {
      const installed = await getInstalledClient();
      setInstalledClient(installed);
      if (installed.channel === "unknown") {
        await openClientRelease(installed.channel, installed.version);
        setUpdateMessage(t("updateOpenedOfficial"));
        return;
      }
      const result = await checkClientUpdate({
        installed,
        fetchManifest: fetchClientManifest,
        storage: localStorage,
        now: Date.now(),
        manual: true,
      });
      setUpdate(result.error || !result.release ? null : { installed, release: result.release });
      setUpdateMessage(
        t(
          result.error ? "updateCheckFailed" : result.release ? "updateAvailable" : "updateCurrent",
        ),
      );
    } catch {
      setUpdateMessage(t("updateCheckFailed"));
    }
  };

  const snoozeUpdate = () => {
    if (!update) return;
    snoozeClientRelease(localStorage, update.release, Date.now());
    setUpdate(null);
  };

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      setNotice(null);
      setUndo(null);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    void subscribeWorkspaceLocation(({ profileId, path }) => {
      store.rememberThreadPath(profileId, path);
    }).then((cleanup) => {
      if (active) dispose = cleanup;
      else cleanup();
    });
    return () => {
      active = false;
      dispose?.();
    };
  }, [store]);

  const saveServer = async (draft: ServerDraft) => {
    await store.saveServer(draft);
    setError(null);
    setNotice(null);
  };

  const openSavedProfile = async (id: string) => {
    let profile: SavedServerProfile;
    let gatewayLogin = false;
    try {
      profile = await store.connect(id);
    } catch (caught) {
      const saved = store.getSnapshot().profiles.find((entry) => entry.id === id);
      if (!(caught instanceof RemoteGatewayRequiredError) || !hasNativeWorkspace() || !saved)
        throw caught;
      profile = saved;
      gatewayLogin = true;
    }
    await openWorkspace({
      profileId: profile.id,
      origin: profile.origin,
      allowInsecureHttp: profile.allowInsecureHttp,
      label: profile.label,
      lastThreadPath: profile.lastThreadPath,
      serverCount: store.getSnapshot().profiles.length,
      gatewayLogin,
    });
    if (hasNativeWorkspace()) store.rememberOpenedProfile(profile.id);
    setNotice(t("connectionReady"));
  };

  const saveAndConnectServer = async (draft: ServerDraft) => {
    const saved = await store.saveServer(draft);
    setError(null);
    setNotice(null);
    await openSavedProfile(saved.id);
  };

  const runConnection = async (id: string) => {
    const started = performance.now();
    performance.mark("cox-mobile-connect:start");
    try {
      await openSavedProfile(id);
      performance.measure("cox-mobile-connect", { start: started });
    } catch (caught) {
      setError(formatConnectionError(caught, t));
    } finally {
      connectingRef.current = false;
      setBusyId(null);
    }
  };

  const connect = async (id: string) => {
    if (connectingRef.current) return;
    connectingRef.current = true;
    setBusyId(id);
    setError(null);
    setNotice(null);
    await runConnection(id);
  };

  const restoreConnection = useEffectEvent((id: string) => {
    connectingRef.current = true;
    return runConnection(id);
  });

  useEffect(() => {
    if (autoRestoreId === null) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void restoreConnection(autoRestoreId);
    });
    return () => {
      cancelled = true;
    };
  }, [autoRestoreId]);

  const move = (id: string, index: number) => {
    try {
      store.move(id, index);
      setError(null);
    } catch (caught) {
      setError(formatConnectionError(caught, t));
    }
  };

  const forget = async (profile: SavedServerProfile) => {
    const index = store.getSnapshot().profiles.findIndex((entry) => entry.id === profile.id);
    setBusyId(profile.id);
    try {
      await forgetWorkspaceProfile(profile);
      await store.forget(profile.id);
      setSheet(null);
      setError(null);
      setUndo({ profile, index: Math.max(0, index) });
      setNotice(t("forgotServer"));
    } catch (caught) {
      setError(formatConnectionError(caught, t));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">Cox Mobile</div>
        <h1>{t("appTitle")}</h1>
        <p>{t("appDescription")}</p>
        <div className="primary-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={busyId !== null}
            onClick={() => setSheet({ kind: "editor", profile: null, origin: "https://" })}
          >
            {t("addServer")}
          </button>
        </div>
      </header>
      <main>
        {update && !sheet && !busyId && document.visibilityState === "visible" ? (
          <section
            className="client-update"
            aria-labelledby="client-update-title"
            data-testid="client-update"
          >
            <h2 id="client-update-title">{t("updateTitle")}</h2>
            <p>
              {t("updateInstalledVersion")
                .replace("{version}", update.installed.version)
                .replace("{build}", update.installed.build)}
            </p>
            <p>
              {t("updateVersion")
                .replace("{version}", update.release.version)
                .replace("{build}", update.release.build)}
            </p>
            <div className="sheet-actions">
              <button
                type="button"
                className="button button-primary"
                onClick={() => {
                  setReleaseError(null);
                  setSheet({ kind: "update", ...update });
                }}
              >
                {t("updateDetails")}
              </button>
              <button type="button" className="button button-ghost" onClick={snoozeUpdate}>
                {t("remindLater")}
              </button>
            </div>
          </section>
        ) : null}
        {updateMessage && !sheet && !busyId && document.visibilityState === "visible" ? (
          <p className="page-message" role="status">
            {updateMessage}
          </p>
        ) : null}
        {error ? (
          <p className="form-error page-message" role="alert" data-testid="connection-error">
            {error}
          </p>
        ) : null}
        {notice ? (
          <div className="toast" role="status">
            <span>{notice}</span>
            {undo ? (
              <button
                type="button"
                className="button button-ghost"
                onClick={() => {
                  store.restore(undo.profile, undo.index);
                  setUndo(null);
                  setNotice(null);
                }}
              >
                {t("undo")}
              </button>
            ) : null}
          </div>
        ) : null}
        <section className="servers-section" aria-labelledby="servers-title">
          <div className="section-heading">
            <h2 id="servers-title">{t("savedServers")}</h2>
            <span className="server-count">{profiles.length}</span>
          </div>
          {profiles.length > 1 ? <p className="reorder-hint">{t("holdToReorder")}</p> : null}
          <ServerList
            profiles={profiles}
            busyId={busyId}
            onConnect={(id) => void connect(id)}
            onEdit={(profile) => setSheet({ kind: "editor", profile, origin: profile.origin })}
            onForget={(profile) => setSheet({ kind: "forget", profile })}
            onMove={move}
            t={t}
          />
        </section>
      </main>
      <footer className="preferences">
        <h2>{t("preferences")}</h2>
        {installedClient ? (
          <div className="preference-row">
            <span>
              {t("installedVersion")
                .replace("{version}", installedClient.version)
                .replace("{build}", installedClient.build)}
            </span>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => void checkForUpdate()}
              disabled={busyId !== null || sheet !== null}
            >
              {t("checkForUpdates")}
            </button>
          </div>
        ) : null}
        <div className="preference-row">
          <span>{t("language")}</span>
          <div className="segmented" role="group" aria-label={t("language")}>
            <button type="button" aria-pressed={locale === "en"} onClick={() => setLocale("en")}>
              English
            </button>
            <button
              type="button"
              aria-pressed={locale === "zh-CN"}
              onClick={() => setLocale("zh-CN")}
            >
              简体中文
            </button>
          </div>
        </div>
        <div className="preference-row">
          <span>{t("theme")}</span>
          <div className="segmented" role="group" aria-label={t("theme")}>
            {(["system", "dark", "light"] as const).map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={theme === option}
                onClick={() => setTheme(option)}
              >
                {t(option)}
              </button>
            ))}
          </div>
        </div>
        <div className="preference-row">
          <span>{t("privacyPolicy")}</span>
          {hasNativeWorkspace() ? (
            <button
              type="button"
              className="button button-secondary"
              onClick={() => {
                setPrivacyOpenFailed(false);
                void openPrivacyPolicy().catch(() => setPrivacyOpenFailed(true));
              }}
            >
              {t("openPrivacyPolicy")}
            </button>
          ) : (
            <a
              className="button button-secondary"
              href={privacyPolicyUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("openPrivacyPolicy")}
            </a>
          )}
          {privacyOpenFailed ? (
            <p role="alert" className="form-error">
              {t("openPrivacyFailed")}
            </p>
          ) : null}
        </div>
        <p className="security-note">{t("securityNote")}</p>
      </footer>
      {sheet?.kind === "editor" ? (
        <ServerEditorSheet
          key={`${sheet.profile?.id ?? "new"}:${sheet.origin}`}
          profile={sheet.profile}
          initialOrigin={sheet.origin}
          onSave={saveServer}
          onSaveAndConnect={saveAndConnectServer}
          onClose={() => setSheet(null)}
          t={t}
        />
      ) : null}
      {sheet?.kind === "update" ? (
        <Sheet
          title={t("updateTitle")}
          closeLabel={t("close")}
          onClose={() => setSheet(null)}
          className="confirm-sheet"
        >
          <p>
            {t("updateInstalledVersion")
              .replace("{version}", sheet.installed.version)
              .replace("{build}", sheet.installed.build)}
          </p>
          <p>
            {t("updateVersion")
              .replace("{version}", sheet.release.version)
              .replace("{build}", sheet.release.build)}
          </p>
          <p>{sheet.release.notes[locale]}</p>
          {releaseError ? (
            <p role="alert" className="form-error">
              {releaseError}
            </p>
          ) : null}
          <div className="sheet-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={() => {
                void openClientRelease(sheet.installed.channel, sheet.release.version).catch(() => {
                  setReleaseError(t("openReleaseFailed"));
                });
              }}
            >
              {t(
                sheet.installed.channel === "android"
                  ? "openAndroidRelease"
                  : sheet.installed.channel === "testflight"
                    ? "openTestFlightRelease"
                    : "openSideloadRelease",
              )}
            </button>
          </div>
        </Sheet>
      ) : null}
      {sheet?.kind === "forget" ? (
        <Sheet
          title={t("forgetTitle")}
          closeLabel={t("close")}
          onClose={() => setSheet(null)}
          className="confirm-sheet"
        >
          <p className="forget-target">{sheet.profile.label}</p>
          <p>{t("forgetWarning")}</p>
          {error ? (
            <p role="alert" className="form-error">
              {error}
            </p>
          ) : null}
          <div className="sheet-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={busyId === sheet.profile.id}
              onClick={() => setSheet(null)}
            >
              {t("keepServer")}
            </button>
            <button
              type="button"
              className="button button-danger"
              onClick={() => void forget(sheet.profile)}
              disabled={busyId === sheet.profile.id}
            >
              {t("forgetServer")}
            </button>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}
