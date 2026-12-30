import type { EnvironmentId, ProjectId, ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { BookOpenIcon, PinIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useRef } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { useIsCompactPhoneViewport } from "~/mobile/mobileShellBridge";
import { Button } from "../ui/button";
import { MenuGroup, MenuGroupLabel, MenuItem, MenuItemLabel, MenuSeparator } from "../ui/menu";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { closeKnowledge, openKnowledge, useKnowledgeRequest } from "./knowledgeEvents";
import { openTasks } from "./taskViewEvents";
import { useKnowledgePins, useKnowledgeReadPermission } from "./useProjectKnowledge";

const KnowledgePanel = lazy(() =>
  import("./KnowledgePanel").then((module) => ({ default: module.KnowledgePanel })),
);

type LauncherProps = ScopedProjectRef & { readonly threadId: ThreadId | null };

function MobilePins({ environmentId, projectId, threadId }: LauncherProps) {
  const { t } = useTranslation();
  const pins = useKnowledgePins(environmentId, projectId, threadId);
  if (pins.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost-muted" size="sm-touch" />}
        aria-label={t("Pinned to this thread: {count}", { count: pins.length })}
      >
        <PinIcon aria-hidden />
        {pins.length}
      </PopoverTrigger>
      <PopoverPopup align="end" width="sm" padding="compact" touchBackdrop>
        <div className="py-2">
          <PopoverTitle>{t("Pinned to this thread")}</PopoverTitle>
        </div>
        {pins.map((pin) => (
          <PopoverClose
            key={pin.id}
            render={<Button variant="ghost" size="touch" fill align="start" />}
            onClick={() => openKnowledge({ environmentId, projectId, entryId: pin.id })}
          >
            <span className="truncate" dir="auto">
              {pin.title}
            </span>
          </PopoverClose>
        ))}
      </PopoverPopup>
    </Popover>
  );
}

export function KnowledgeMenuItems({ environmentId, projectId, threadId }: LauncherProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const canRead = useKnowledgeReadPermission(environmentId);
  const pins = useKnowledgePins(environmentId, projectId, threadId);
  if (!canRead) return null;
  return (
    <>
      <MenuSeparator />
      <MenuItem aria-haspopup="dialog" onClick={() => openKnowledge({ environmentId, projectId })}>
        <span className="flex min-h-9 items-center gap-2">
          <BookOpenIcon aria-hidden />
          {t("Project knowledge")}
        </span>
      </MenuItem>
      <MenuItem onClick={() => openTasks({ environmentId, projectId })}>
        {t("Project tasks")}
      </MenuItem>
      <MenuItem
        onClick={() =>
          void navigate({ to: "/agents", search: { env: environmentId, project: projectId } })
        }
      >
        {t("Manage agents")}
      </MenuItem>
      {threadId !== null && pins.length > 0 ? (
        <MenuGroup>
          <MenuGroupLabel>
            {t("Pinned to this thread: {count}", { count: pins.length })}
          </MenuGroupLabel>
          {pins.map((pin) => (
            <MenuItem
              key={pin.id}
              aria-label={pin.title}
              aria-haspopup="dialog"
              onClick={() => openKnowledge({ environmentId, projectId, entryId: pin.id })}
            >
              <span className="flex min-h-9 min-w-0 items-center gap-2">
                <PinIcon aria-hidden />
                <MenuItemLabel dir="auto">{pin.title}</MenuItemLabel>
              </span>
            </MenuItem>
          ))}
        </MenuGroup>
      ) : null}
    </>
  );
}

export function ProjectKnowledgeSheet({
  environmentId,
  projectId,
  onClose,
  initialEntryId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  onClose: () => void;
  initialEntryId?: string | undefined;
}) {
  const { t } = useTranslation();
  const label = t("Project knowledge");
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetPopup side="right" variant="right-panel" width="wide" showCloseButton={false}>
        <SheetHeader visuallyHidden>
          <SheetTitle>{label}</SheetTitle>
        </SheetHeader>
        <Suspense
          fallback={
            <div className="flex items-center justify-between p-4">
              <span role="status">{t("Loading…")}</span>
              <Button size="sm" variant="ghost" onClick={onClose}>
                {t("Close")}
              </Button>
            </div>
          }
        >
          <KnowledgePanel
            key={initialEntryId}
            environmentId={environmentId}
            projectId={projectId}
            threadId={null}
            onClose={onClose}
            fromWorkflow
            {...(initialEntryId ? { initialEntryId } : {})}
          />
        </Suspense>
      </SheetPopup>
    </Sheet>
  );
}

export function KnowledgeLauncher({ environmentId, projectId, threadId }: LauncherProps) {
  const { t } = useTranslation();
  const canRead = useKnowledgeReadPermission(environmentId);
  const compact = useIsCompactPhoneViewport();
  const mobile = useMediaQuery("max-md");
  const trigger = useRef<HTMLButtonElement>(null);
  const request = useKnowledgeRequest(({ request }) =>
    canRead && request?.environmentId === environmentId && request.projectId === projectId
      ? request
      : null,
  );
  useEffect(() => {
    if (!request) return;
    return () => closeKnowledge(request);
  }, [request]);
  if (!canRead) return null;
  const label = t("Project knowledge");
  const close = () => {
    if (request) closeKnowledge(request);
  };
  return (
    <>
      {!compact && mobile && threadId !== null ? (
        <MobilePins environmentId={environmentId} projectId={projectId} threadId={threadId} />
      ) : null}
      {!compact ? (
        <SharedTooltipTrigger
          label={label}
          side="bottom"
          render={
            <Button
              ref={trigger}
              variant="ghost-muted"
              size="sidebar-trigger"
              aria-label={label}
              aria-haspopup="dialog"
              aria-expanded={request !== null}
              onClick={() => openKnowledge({ environmentId, projectId })}
            />
          }
        >
          <BookOpenIcon aria-hidden />
        </SharedTooltipTrigger>
      ) : null}
      <Sheet
        open={request !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <SheetPopup
          side="right"
          variant="right-panel"
          width="wide"
          showCloseButton={false}
          finalFocus={compact ? true : trigger}
        >
          <SheetHeader visuallyHidden>
            <SheetTitle>{label}</SheetTitle>
          </SheetHeader>
          {request ? (
            <Suspense
              fallback={
                <p role="status" className="p-4">
                  {t("Loading…")}
                </p>
              }
            >
              <KnowledgePanel
                key={request.entryId}
                environmentId={environmentId}
                projectId={projectId}
                threadId={threadId}
                onClose={close}
                {...(request.entryId ? { initialEntryId: request.entryId } : {})}
              />
            </Suspense>
          ) : null}
        </SheetPopup>
      </Sheet>
    </>
  );
}
