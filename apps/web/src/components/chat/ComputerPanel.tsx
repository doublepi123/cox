import type {
  ComputerPanelAction,
  ComputerPanelSnapshot,
  ScopedThreadRef,
} from "@t3tools/contracts";
import {
  CircleStopIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useTranslation } from "../../i18n";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { toastManager } from "../ui/toast";

const POLL_INTERVAL_MS = 1_000;

const MODE_LABELS = {
  active: "Active",
  paused: "Paused",
  user: "You are in control",
  stopped: "Stopped",
} as const;

const ACCESS_LABELS = {
  observe: "Observe only",
  session: "Session access",
  once: "One-time access",
  task: "Task access",
} as const;

const ACTIVITY_STEP_LABELS: Record<string, string> = {
  status: "Reading status",
  windows: "Listing windows",
  screenshot: "Capturing window",
  uiTree: "Reading interface",
  click: "Clicking",
  type: "Typing text",
  press: "Pressing keys",
  scroll: "Scrolling",
  element: "Operating interface element",
  foreground: "Switching to foreground",
  fillForm: "Filling the form",
  "form-blocked": "Form filling interrupted",
  workflow: "Running computer workflow",
  "open-cox-to-approve": "Open Cox to approve app access",
  "workflow-blocked": "Computer workflow interrupted",
};

const ACTIVITY_STATE_LABELS: Record<string, string> = {
  running: "Running",
  waiting: "Waiting",
  completed: "Completed",
  failed: "Failed",
  stopped: "Stopped",
  cancelled: "Cancelled",
};

function clampRelative(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function percent(value: number): string {
  return `${clampRelative(value) * 100}%`;
}

function activityStepLabel(step: string): { key: string; progress?: string } {
  const progress = /^(fillForm|workflow):(\d+)\/(\d+)$/.exec(step);
  if (progress) {
    return {
      key: ACTIVITY_STEP_LABELS[progress[1]!] ?? progress[1]!,
      progress: `${progress[2]}/${progress[3]}`,
    };
  }
  return { key: ACTIVITY_STEP_LABELS[step] ?? step };
}

function errorMessage(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function isClickKind(kind: string): boolean {
  return kind.includes("click") || kind.includes("press") || kind.includes("tap");
}

export interface ComputerPanelProps {
  readonly open: boolean;
  readonly threadId: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly onClose: () => void;
  readonly onOpenSettings: () => void;
}

export function ComputerPanel(props: ComputerPanelProps) {
  return props.open ? <ThreadComputerPanel key={props.threadId} {...props} /> : null;
}

function ThreadComputerPanel({
  open,
  threadId,
  threadRef,
  onClose,
  onOpenSettings,
}: ComputerPanelProps) {
  const { t } = useTranslation();
  const bridge = window.coxDesktop;
  const [snapshot, setSnapshot] = useState<ComputerPanelSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [showOverlay, setShowOverlay] = useState(true);
  const [recoveryReviewed, setRecoveryReviewed] = useState(false);
  const [documentVisible, setDocumentVisible] = useState(
    () => document.visibilityState !== "hidden",
  );
  const requestPreview = open && showPreview && documentVisible;

  useEffect(() => {
    const update = () => setDocumentVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (!open || !bridge?.getComputerPanel) return;
    let disposed = false;
    let inFlight = false;
    const refresh = () => {
      if (disposed || inFlight || !documentVisible) return;
      inFlight = true;
      const request = bridge.getComputerPanel;
      if (!request) return;
      void request(threadId, requestPreview)
        .then(
          (next) => {
            if (disposed) return;
            setSnapshot(next);
            setError(null);
          },
          (failure: unknown) => {
            if (!disposed) setError(errorMessage(failure));
          },
        )
        .finally(() => {
          inFlight = false;
        });
    };
    refresh();
    const timer = documentVisible ? window.setInterval(refresh, POLL_INTERVAL_MS) : undefined;
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [open, bridge, threadId, requestPreview, documentVisible]);

  const runControl = async (action: ComputerPanelAction, busyKey: string) => {
    if (!bridge?.controlComputerPanel) return;
    setPendingAction(busyKey);
    setError(null);
    try {
      await bridge.controlComputerPanel(threadId, action);
      const next = await bridge.getComputerPanel?.(threadId, requestPreview);
      if (next) setSnapshot(next);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPendingAction(null);
    }
  };

  const abandonAndReplan = async () => {
    if (!bridge?.controlComputerPanel || !threadRef) return;
    setPendingAction("abandon");
    setError(null);
    try {
      await bridge.controlComputerPanel(threadId, { kind: "abandon" });
      const store = useComposerDraftStore.getState();
      const current = store.getComposerDraft(threadRef)?.prompt ?? "";
      const replan = t(
        "The previous computer control task was abandoned. Replan the remaining work from the current desktop state without repeating completed steps.",
      );
      store.setPrompt(
        threadRef,
        current.trim().length === 0 ? replan : `${current.trimEnd()}\n\n${replan}`,
      );
      toastManager.add({ type: "info", title: t("Added a replanning prompt to the composer.") });
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPendingAction(null);
    }
  };

  const mode = snapshot?.mode;
  const receipt = snapshot?.receipt;
  const uncertain = receipt?.uncertain === true;
  const busy = pendingAction !== null;
  const resumeAllowed =
    mode === "paused" || mode === "user" || (mode === "stopped" && Boolean(receipt?.resumeId));
  const resumeDisabled = busy || !resumeAllowed || (uncertain && !recoveryReviewed);
  const point = snapshot?.point;
  const pointKey = point ? `${point.kind}:${point.x}:${point.y}` : "";
  const bounds = snapshot?.bounds;

  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === "escape-key" && details.event.repeat) {
          return details.cancel();
        }
        onClose();
      }}
    >
      <SheetPopup side="right">
        <SheetHeader>
          <div className="flex items-center gap-2">
            <MonitorIcon aria-hidden className="size-4" />
            <SheetTitle>{t("Computer control")}</SheetTitle>
          </div>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6 text-sm">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost-muted"
              size="sm"
              aria-pressed={showPreview}
              onClick={() => setShowPreview((value) => !value)}
            >
              {t("Show preview")}
            </Button>
            <Button
              variant="ghost-muted"
              size="sm"
              aria-pressed={showOverlay}
              onClick={() => setShowOverlay((value) => !value)}
            >
              {t("Show pointer and highlight")}
            </Button>
            <Button variant="ghost-muted" size="sm" onClick={onOpenSettings}>
              <SettingsIcon aria-hidden />
              {t("Computer control settings")}
            </Button>
          </div>

          {error ? (
            <p role="alert" className="text-destructive">
              {t("Computer control request failed")}: {error}
            </p>
          ) : null}

          {snapshot ? (
            <>
              <section aria-label={t("Computer control status")} className="space-y-2">
                <div className="flex min-w-0 items-center gap-2">
                  {snapshot.icon ? (
                    <img
                      src={snapshot.icon}
                      alt=""
                      data-computer-app-icon
                      className="size-8 shrink-0 rounded object-contain"
                    />
                  ) : (
                    <MonitorIcon aria-hidden className="size-8 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0">
                    <p className="truncate font-medium">{snapshot.app ?? t("Desktop")}</p>
                    {snapshot.title ? (
                      <p className="truncate text-muted-foreground">{snapshot.title}</p>
                    ) : null}
                    {snapshot.windowId ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {t("Window: {id}", { id: snapshot.windowId })}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    size="control"
                    variant={
                      mode === "active"
                        ? "success"
                        : mode === "paused"
                          ? "warning"
                          : mode === "user"
                            ? "info"
                            : "secondary"
                    }
                  >
                    {mode ? t(MODE_LABELS[mode]) : t("Unknown")}
                  </Badge>
                  <Badge size="control" variant={snapshot.foreground ? "success" : "secondary"}>
                    {snapshot.foreground
                      ? t("Target window is in the foreground")
                      : t("Target window is not in the foreground")}
                  </Badge>
                </div>
                <p className="text-muted-foreground">
                  {snapshot.owner
                    ? t("Owner: {owner}", { owner: snapshot.owner })
                    : t("No active owner")}
                </p>
              </section>

              <section aria-label={t("Live preview")} className="space-y-2">
                <h3 className="font-medium">{t("Live preview")}</h3>
                {showPreview ? (
                  <div
                    data-computer-preview
                    className="relative overflow-hidden rounded-md border bg-muted"
                  >
                    {snapshot.image ? (
                      <img
                        src={snapshot.image}
                        alt={t("Target window screenshot")}
                        className="block h-auto w-full select-none"
                        draggable={false}
                      />
                    ) : (
                      <div className="flex aspect-video items-center justify-center text-xs text-muted-foreground">
                        {t("No preview available yet.")}
                      </div>
                    )}
                    {showOverlay && bounds && snapshot.image ? (
                      <div
                        data-computer-window-highlight
                        aria-hidden
                        className="pointer-events-none absolute rounded-sm border-2 border-primary/90 bg-primary/10"
                        style={{
                          left: percent(bounds.x),
                          top: percent(bounds.y),
                          width: percent(bounds.width),
                          height: percent(bounds.height),
                        }}
                      />
                    ) : null}
                    {showOverlay && point && snapshot.image ? (
                      <>
                        <span
                          data-computer-pointer={point.kind}
                          aria-hidden
                          className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary shadow"
                          style={{ left: percent(point.x), top: percent(point.y) }}
                        />
                        {isClickKind(point.kind) ? (
                          <span
                            key={pointKey}
                            data-computer-click-ripple
                            aria-hidden
                            className="pointer-events-none absolute size-8 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-2 border-primary bg-primary/30"
                            style={{ left: percent(point.x), top: percent(point.y) }}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </div>
                ) : (
                  <p className="rounded-md border p-4 text-xs text-muted-foreground">
                    {t("Preview hidden")}
                  </p>
                )}
              </section>

              <section aria-label={t("Computer control controls")} className="space-y-2">
                <h3 className="font-medium">{t("Controls")}</h3>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || mode !== "active"}
                    onClick={() => void runControl({ kind: "pause" }, "pause")}
                  >
                    <PauseIcon aria-hidden />
                    {t("Pause")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || mode === "user" || mode === "stopped" || mode === undefined}
                    onClick={() => void runControl({ kind: "takeover" }, "takeover")}
                  >
                    <RotateCcwIcon aria-hidden />
                    {t("Take over")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resumeDisabled}
                    onClick={() => void runControl({ kind: "resume" }, "resume")}
                  >
                    <PlayIcon aria-hidden />
                    {t("Resume")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive-outline"
                    disabled={busy || mode === "stopped"}
                    onClick={() => void runControl({ kind: "stop" }, "stop")}
                  >
                    <CircleStopIcon aria-hidden />
                    {t("Stop")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost-destructive"
                    disabled={busy || !threadRef}
                    onClick={() => void abandonAndReplan()}
                  >
                    {t("Abandon and replan")}
                  </Button>
                </div>
              </section>

              {receipt ? (
                <section aria-label={t("Task receipt")} className="space-y-1 rounded-md border p-3">
                  <h3 className="font-medium">{t("Task receipt")}</h3>
                  <p>{t("Receipt status: {status}", { status: receipt.status })}</p>
                  <p>
                    {t("Completed {completed} of {total}", {
                      completed: receipt.completed,
                      total: receipt.total,
                    })}
                  </p>
                  {receipt.uncertain ? (
                    <>
                      <p role="status" className="text-warning-foreground">
                        {t("Some steps may not have finished. Review the desktop before resuming.")}
                      </p>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={recoveryReviewed}
                          onChange={(event) => setRecoveryReviewed(event.currentTarget.checked)}
                        />
                        {t("I reviewed the uncertain steps")}
                      </label>
                    </>
                  ) : null}
                  {receipt.resumeId ? (
                    <p className="break-all text-xs text-muted-foreground">
                      {t("Resume reference: {id}", { id: receipt.resumeId })}
                    </p>
                  ) : null}
                </section>
              ) : null}

              <section aria-label={t("Computer control activity")} className="space-y-2">
                <h3 className="font-medium">{t("Activity")}</h3>
                {snapshot.activities.length === 0 ? (
                  <p className="text-muted-foreground">{t("No computer control activity yet.")}</p>
                ) : (
                  <ol className="space-y-1">
                    {snapshot.activities.map((activity) => {
                      const step = activityStepLabel(activity.step);
                      const stateLabel = ACTIVITY_STATE_LABELS[activity.state];
                      return (
                        <li
                          key={`${activity.at}:${activity.step}:${activity.state}`}
                          className="flex items-center justify-between gap-2 rounded-md border px-2 py-1"
                        >
                          <span className="min-w-0 truncate">
                            {t(step.key)}
                            {step.progress ? ` · ${step.progress}` : ""}
                          </span>
                          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                            {stateLabel ? t(stateLabel) : activity.state}
                            <time dateTime={new Date(activity.at).toISOString()}>
                              {new Date(activity.at).toLocaleTimeString()}
                            </time>
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>

              <section aria-label={t("App access")} className="space-y-2">
                <h3 className="font-medium">{t("App access")}</h3>
                {snapshot.grants.length === 0 ? (
                  <p className="text-muted-foreground">
                    {t("No app access granted for this thread.")}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {snapshot.grants.map((grant) => {
                      const grantKey = `${grant.pid}:${grant.processStart}`;
                      return (
                        <li
                          key={grantKey}
                          className="space-y-1 rounded-md border p-2"
                          data-computer-grant={grantKey}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate font-medium">{grant.app}</span>
                            <Badge size="control" variant="secondary">
                              {t(ACCESS_LABELS[grant.access])}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {t("PID {pid}", { pid: grant.pid })}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="compact"
                              variant={grant.access === "observe" ? "secondary" : "outline"}
                              aria-pressed={grant.access === "observe"}
                              disabled={busy}
                              onClick={() =>
                                void runControl(
                                  {
                                    kind: "observe",
                                    pid: grant.pid,
                                    processStart: grant.processStart,
                                  },
                                  `observe:${grantKey}`,
                                )
                              }
                            >
                              {t("Observe only")}
                            </Button>
                            <Button
                              size="compact"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runControl(
                                  { kind: "ask", pid: grant.pid, processStart: grant.processStart },
                                  `ask:${grantKey}`,
                                )
                              }
                            >
                              {t("Ask each time")}
                            </Button>
                            <Button
                              size="compact"
                              variant="ghost-destructive"
                              disabled={busy}
                              onClick={() =>
                                void runControl(
                                  {
                                    kind: "revoke",
                                    pid: grant.pid,
                                    processStart: grant.processStart,
                                  },
                                  `revoke:${grantKey}`,
                                )
                              }
                            >
                              {t("Revoke")}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          ) : (
            <p role="status" className="text-muted-foreground">
              {error ? t("Computer control is unavailable.") : t("Loading computer control…")}
            </p>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
