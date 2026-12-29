import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { useTranslation } from "../i18n";
import type { RuntimeMode } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";

import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { ComposerControl } from "./chat/ComposerControl";
import { runtimeModeConfig } from "./chat/runtimeModeConfig";
import { ComposerContextLabel } from "./ComposerContextLabel";

/** The new-thread strip names the permissions the first send will use; clicking opens them. */
export function ComposerContextPermissions(props: {
  runtimeMode: RuntimeMode;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.mode",
  );
  const { icon: Icon, label: modeLabel } = runtimeModeConfig[props.runtimeMode];
  const label = t(modeLabel);
  return (
    <SharedTooltipTrigger
      render={
        <ComposerControl
          size="xs"
          className="ms-auto min-w-0 shrink-0 max-sm:min-h-11"
          aria-label={t("Permissions: {mode}", { mode: label })}
          aria-haspopup="menu"
          data-composer-context-control
          onClick={props.onOpen}
        />
      }
      label={
        <>
          {t("Permissions")}
          {shortcutLabel ? ` · ${shortcutLabel}` : null}
        </>
      }
    >
      <Icon aria-hidden="true" className="size-3" />
      <ComposerContextLabel>{label}</ComposerContextLabel>
    </SharedTooltipTrigger>
  );
}
