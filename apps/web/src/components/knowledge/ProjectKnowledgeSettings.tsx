import { lazy, Suspense, useState } from "react";

import { isGuestPage } from "~/guestPage";
import { useTranslation } from "~/i18n";
import type { SidebarProjectGroupMember } from "~/sidebarProjectGrouping";
import { useEnvironments } from "~/state/environments";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { settingsScopeEnvironmentLabel } from "../settings/settingsScopeAxis";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";

const KnowledgePanel = lazy(() =>
  import("./KnowledgePanel").then((module) => ({ default: module.KnowledgePanel })),
);

export function ProjectKnowledgeSettings({
  members,
}: {
  members: readonly SidebarProjectGroupMember[];
}) {
  const { t } = useTranslation();
  const { environments } = useEnvironments();
  if (isGuestPage() || members.length === 0) return null;

  return (
    <SettingsSection
      id="project-knowledge"
      title={t("Knowledge")}
      description={t(
        "For each checkout, choose whether to store notes and to-dos in the repository, enable agent tools, or use memory.",
      )}
    >
      {members.map((member) => {
        const environment = environments.find(
          (item) => item.environmentId === member.environmentId,
        );
        return (
          <CheckoutKnowledge
            key={member.physicalProjectKey}
            member={member}
            label={
              environment
                ? settingsScopeEnvironmentLabel(environment, environments)
                : (member.environmentLabel ?? member.environmentId)
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function CheckoutKnowledge({
  member,
  label,
}: {
  member: SidebarProjectGroupMember;
  label: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const title = t("Manage knowledge for {checkout}", {
    checkout: `${label} · ${member.workspaceRoot}`,
  });
  return (
    <SettingsRow
      title={label}
      description={member.workspaceRoot}
      control={
        <>
          <Button
            size="sm"
            variant="outline"
            aria-haspopup="dialog"
            aria-label={title}
            onClick={() => setOpen(true)}
          >
            {t("Manage knowledge")}
          </Button>
          {open ? (
            <Sheet open onOpenChange={setOpen}>
              <SheetPopup variant="right-panel" width="wide" showCloseButton={false}>
                <SheetHeader visuallyHidden>
                  <SheetTitle>{title}</SheetTitle>
                </SheetHeader>
                <Suspense
                  fallback={
                    <div className="flex items-center justify-between p-4">
                      <span role="status">{t("Loading…")}</span>
                      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                        {t("Close")}
                      </Button>
                    </div>
                  }
                >
                  <KnowledgePanel
                    key={member.id}
                    environmentId={member.environmentId}
                    projectId={member.id}
                    threadId={null}
                    onClose={() => setOpen(false)}
                  />
                </Suspense>
              </SheetPopup>
            </Sheet>
          ) : null}
        </>
      }
    />
  );
}
