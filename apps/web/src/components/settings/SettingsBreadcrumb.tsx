import { translateCurrent, useTranslation } from "../../i18n";
import { MonitorIcon } from "lucide-react";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { SETTINGS_SECTION_LABELS } from "./settingsSearch";
import { SETTINGS_DEVICE_ONLY_PATHS } from "./SettingsScopeSentence";

const SETTINGS_BREADCRUMB_LABELS: Readonly<Record<string, string>> = {
  ...SETTINGS_SECTION_LABELS,
  "/settings/diagnostics": "Diagnostics",
  "/settings/open-source-licenses": "Open source licenses",
};

function settingsBreadcrumbLabel(pathname: string): string | null {
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  const label = SETTINGS_BREADCRUMB_LABELS[normalizedPathname];
  return label === undefined ? null : translateCurrent(label);
}

export function SettingsBreadcrumb({
  pathname,
  showSection = true,
}: {
  pathname: string;
  showSection?: boolean;
}) {
  const { t } = useTranslation();
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  const sectionLabel = showSection ? settingsBreadcrumbLabel(pathname) : null;
  const showDeviceScopeHint = SETTINGS_DEVICE_ONLY_PATHS.has(normalizedPathname);

  return (
    <WorkspaceBreadcrumb ariaLabel={t("Settings breadcrumb")} className="min-w-0 flex-1">
      {sectionLabel ? (
        <>
          <WorkspaceBreadcrumbItem className="sr-only">
            <WorkspaceBreadcrumbText>{t("Settings")}</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator className="sr-only" />
        </>
      ) : null}
      <WorkspaceBreadcrumbItem current className="min-w-0">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="m-0 block min-w-0 truncate text-[22px] font-semibold leading-7 tracking-[-0.01em] text-foreground sm:text-2xl sm:leading-[30px]">
            {t(sectionLabel ?? "Settings")}
          </h1>
          {showDeviceScopeHint ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-normal text-muted-foreground/85">
              <MonitorIcon aria-hidden className="size-3.5 opacity-80" />
              <span>{t("This device")}</span>
            </span>
          ) : null}
        </div>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}
