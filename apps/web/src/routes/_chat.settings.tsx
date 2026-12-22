import { useTranslation } from "../i18n";
import { closeDesktopSettings } from "../lib/closeDesktopSettings";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  Outlet,
  createFileRoute,
  redirect,
  useLocation,
  useRouter,
  useNavigate,
} from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeftIcon, RotateCcwIcon } from "lucide-react";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { useSettingsRestore } from "../components/settings/SettingsPanels";

import { AppRouteModal, AppRouteModalClose } from "../components/AppRouteModal";
import { SettingsBreadcrumb } from "../components/settings/SettingsBreadcrumb";
import {
  SettingsSidebarNav,
  type SettingsMenuSnapshot,
} from "../components/settings/SettingsSidebarNav";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { useEnvironments } from "../state/environments";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useRenderedSettingsPathname } from "../components/settings/useRenderedSettingsPathname";
import { SettingsScopeNotice } from "../components/settings/SettingsScopeNotice";
import { SETTINGS_DEVICE_ONLY_PATHS } from "../components/settings/SettingsScopeSentence";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "../components/settings/settingsScopeNavigation";
import {
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
} from "../components/settings/settingsSearch";

export function SettingsFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  useEffect(() => {
    if (window.coxDesktop?.windowKind !== "settings") return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector('[role="dialog"], [role="alertdialog"], [data-popup-open]')
      )
        return;
      event.preventDefault();
      void closeDesktopSettings();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);
  if (window.coxDesktop?.windowKind !== "settings")
    return <AppRouteModal label={t("Settings")}>{children}</AppRouteModal>;
  return (
    <main className="flex h-dvh min-h-0 min-w-0 flex-1 flex-col bg-background pt-safe pr-safe pb-safe pl-safe text-foreground">
      <header
        data-workspace-titlebar
        className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center border-b border-border/60 ps-[var(--workspace-controls-left)] pe-[var(--workspace-controls-right)]"
      >
        <span className="text-sm font-semibold text-foreground">{t("Settings")}</span>
      </header>
      {children}
    </main>
  );
}

function isSettingsIndexPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === "/settings";
}

function RestoreDeviceDefaultsButton({
  compact,
  onRestored,
}: {
  compact: boolean;
  onRestored: () => void;
}) {
  const { t } = useTranslation();
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore(onRestored);
  return (
    <Button
      size={compact ? "icon-xl" : "sm"}
      variant="ghost"
      aria-label={t("Restore device defaults")}
      disabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    >
      <RotateCcwIcon aria-hidden className="size-3.5" />
      <span className="max-sm:sr-only">{t("Restore device defaults")}</span>
    </Button>
  );
}

function SettingsScopeBoundary({ pathname, children }: { pathname: string; children: ReactNode }) {
  const { t } = useTranslation();
  const { scope, connectedEnvironments, configPending } = useSettingsScope();
  const { environments } = useEnvironments();
  const hash = useLocation({
    select: (location) => (location.pathname === pathname ? location.hash : ""),
  });
  const searchTarget = getSettingsSearchTargetScope(hash);
  const autoSettlementAvailability = searchTarget?.requiresThreadAutoSettlement
    ? getThreadAutoSettlementSearchAvailability(environments, scope)
    : null;
  if (
    scope.kind !== "unavailable" &&
    !configPending &&
    searchTarget &&
    autoSettlementAvailability &&
    !autoSettlementAvailability.isTargetAvailable
  ) {
    return (
      <SettingsScopeNotice
        target="environment"
        targetId={hash}
        eligibleEnvironmentIds={autoSettlementAvailability.eligibleEnvironmentIds}
      >
        {autoSettlementAvailability.eligibleEnvironmentIds.length > 0
          ? t("{title} requires a supporting environment. Choose one to continue.", {
              title: t(searchTarget.title),
            })
          : t(
              "{title} requires a supporting environment. Connect or update an environment to continue.",
              { title: t(searchTarget.title) },
            )}
      </SettingsScopeNotice>
    );
  }
  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    !isSettingsSearchScopeAvailable(searchTarget.scope, scope.kind)
  ) {
    const target =
      searchTarget.scope === "environment" ||
      searchTarget.scope === "project" ||
      searchTarget.scope === "checkout"
        ? searchTarget.scope
        : "all";
    return (
      <SettingsScopeNotice target={target} targetId={hash}>
        {t(
          "{title} is not available for the selected target. Choose its owning scope to continue.",
          { title: t(searchTarget.title) },
        )}
      </SettingsScopeNotice>
    );
  }
  // These pages render disconnected states themselves and keep local controls usable offline.
  if (
    SETTINGS_DEVICE_ONLY_PATHS.has(pathname) ||
    pathname === "/settings/projects" ||
    pathname === "/settings/scheduled-tasks" ||
    pathname === "/settings/notifications" ||
    pathname === "/settings/tools"
  ) {
    return children;
  }
  if (scope.kind === "unavailable")
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">{scope.message}</p>
      </SettingsPageContainer>
    );
  if (scope.kind === "environment" && configPending) {
    return (
      <SettingsPageContainer>
        <p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" tone="muted" aria-hidden />
          {t("Loading…")}
        </p>
      </SettingsPageContainer>
    );
  }
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {t("Reconnect {environment} to change its settings.", {
            environment: scope.label,
          })}
        </p>
      </SettingsPageContainer>
    );
  }
  return children;
}

export function SettingsContentLayout() {
  const { t } = useTranslation();
  const contentArea = workspaceAreaProps("settings", 1, t("Settings content"));
  const navPathname = useLocation({ select: (location) => location.pathname });
  const pathname = useRenderedSettingsPathname();
  const navigate = useNavigate();
  const { search, environment } = useSettingsScope();
  const contentScopeKey =
    pathname === "/settings/diagnostics" ||
    pathname === "/settings/providers" ||
    pathname === "/settings/notifications" ||
    pathname === "/settings/model-services" ||
    pathname === "/settings/tools"
      ? environment?.environmentId
      : JSON.stringify(search);
  const [restoreSignal, setRestoreSignal] = useState(0);
  const [menuSnapshot, setMenuSnapshot] = useState<SettingsMenuSnapshot | null>(null);
  const isPhoneLayout = useMediaQuery("max-sm");
  const isSettingsIndex = isSettingsIndexPath(pathname);
  const isPhoneDetail = isPhoneLayout && !isSettingsIndex;
  const showRestore = pathname === "/settings/general";
  const showClose = window.coxDesktop?.windowKind !== "settings";

  // Desktop keeps the old default landing; phone uses /settings as the section menu.
  useEffect(() => {
    if (isPhoneLayout || !isSettingsIndex) return;
    void navigate({ to: "/settings/general", replace: true, search: true });
  }, [isPhoneLayout, isSettingsIndex, navigate]);

  return (
    <SettingsFrame>
      <div className="relative flex min-h-0 flex-1">
        {isPhoneLayout ? null : <SettingsSidebarNav pathname={navPathname} />}
        <div {...contentArea} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header
            data-settings-header
            className={cn(
              "sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b border-border/60 bg-background pe-2 sm:gap-3 sm:pe-6 sm:ps-6 sm:h-16",
              isPhoneDetail ? "ps-2" : "ps-4",
            )}
          >
            {isPhoneDetail ? (
              <Button
                type="button"
                size="icon-xl"
                variant="ghost"
                aria-label={t("Back")}
                onClick={() =>
                  void navigate({ to: "/settings", replace: true, search: true, hash: "" })
                }
              >
                <ArrowLeftIcon aria-hidden />
              </Button>
            ) : null}
            <SettingsBreadcrumb pathname={pathname} showSection={!isSettingsIndex} />
            <div className="ms-auto flex shrink-0 items-center gap-1">
              {showRestore ? (
                <RestoreDeviceDefaultsButton
                  compact={isPhoneLayout}
                  onRestored={() => setRestoreSignal((value) => value + 1)}
                />
              ) : null}
              {showClose ? (
                <AppRouteModalClose size={isPhoneLayout ? "icon-xl" : "icon-sm"} />
              ) : null}
            </div>
          </header>
          {isPhoneLayout && isSettingsIndex ? (
            <SettingsSidebarNav
              pathname={pathname}
              layout="menu"
              initialMenuSnapshot={menuSnapshot}
              onMenuSnapshotChange={setMenuSnapshot}
            />
          ) : (
            <div
              key={`${contentScopeKey}:${restoreSignal}`}
              className="min-h-0 flex flex-1 flex-col"
            >
              <SettingsScopeBoundary pathname={pathname}>
                <Outlet />
              </SettingsScopeBoundary>
            </div>
          )}
        </div>
      </div>
    </SettingsFrame>
  );
}

function SettingsRouteLayout() {
  const rawSearch = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const pathname = useRenderedSettingsPathname();
  return (
    <SettingsScopeProvider
      search={rawSearch}
      singleEnvironment={
        pathname === "/settings/providers" ||
        pathname === "/settings/notifications" ||
        pathname === "/settings/secrets" ||
        pathname === "/settings/model-services" ||
        pathname === "/settings/tools"
      }
      onChange={(next) => {
        // Send every axis so retain middleware recognizes "all" as an explicit target.
        void navigate({
          to: router.state.location.pathname,
          search: () => ({
            project: next.project,
            machine: next.machine,
            checkout: next.checkout,
          }),
          hash: "",
          resetScroll: false,
        });
      }}
    >
      <SettingsContentLayout />
    </SettingsScopeProvider>
  );
}

export const Route = createFileRoute("/_chat/settings")({
  validateSearch: validateSettingsRouteSearch,
  search: { middlewares: [retainSettingsScope] },
  beforeLoad: async ({ location }) => {
    const moved = movedSettingsPath(location.pathname, location.hash);
    if (moved) throw redirect({ to: moved, search: true, hash: true, replace: true });
  },
  component: SettingsRouteLayout,
});
