import { useNavigate, type AnyRouter } from "@tanstack/react-router";

import { GUEST_PAGE_PATH } from "../../guestPage";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/usage" ||
    pathname === "/usage/"
  );
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") ||
    /^\/(pull-requests|workflows|tasks|agents)\/?$/.test(pathname)
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect", "/connect-agent", GUEST_PAGE_PATH]);

let mainAppHref: string | null = null;
let mainThread: ThreadRouteTarget | null = null;

export function getMainThreadTarget() {
  return mainThread;
}
interface AppModalReturnLocation {
  readonly href: string;
  readonly historyIndex: number;
  readonly threadTarget: ThreadRouteTarget | null;
}
// Pages a modal can return to, in history order; the last one is under the current entry. A
// stack, because a page opened from a modal (the project importer) can be left back to that modal.
let appModalReturnLocations: AppModalReturnLocation[] = [];

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  appModalReturnLocations = [];
  mainThread = null;
  mainAppHref = null;
  const record = () => {
    const { pathname, href } = router.state.location;
    if (SHELL_LESS_PATHS.has(pathname)) return;
    const historyIndex = router.state.location.state.__TSR_index;
    while ((appModalReturnLocations.at(-1)?.historyIndex ?? Number.NaN) >= historyIndex) {
      appModalReturnLocations.pop();
    }
    if (isAppModalPage(pathname)) return;
    appModalReturnLocations.push({
      href,
      historyIndex,
      threadTarget: resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {}),
    });
    if (!isSidebarUtilityPage(pathname)) {
      mainAppHref = href;
      mainThread = appModalReturnLocations.at(-1)?.threadTarget ?? null;
    }
  };
  record();
  return router.subscribe("onResolved", record);
}

export function getAppModalReturnThreadTarget() {
  return appModalReturnLocations.at(-1)?.threadTarget ?? null;
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const navigate = useNavigate();
  return () => navigate({ href: appModalReturnLocations.at(-1)?.href ?? "/" });
}
