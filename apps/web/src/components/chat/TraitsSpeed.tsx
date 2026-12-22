import { serviceTierSpeed } from "@t3tools/client-runtime/model-traits";
import type { ProviderDriverKind, ProviderOptionDescriptor } from "@t3tools/contracts";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";
import { ZapIcon } from "lucide-react";
import { UltrafastIcon } from "../Icons";
import { translateCurrent, useTranslation } from "../../i18n";
import { cn } from "~/lib/utils";
import { ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";

export function getTraitsSpeedDisplay(
  _provider: ProviderDriverKind,
  descriptor: ProviderOptionDescriptor,
): { label: string; speedIcon: "fast" | "ultrafast" | null } | null {
  if (descriptor.id === "fastMode" && descriptor.type === "boolean") {
    return {
      label:
        descriptor.currentValue === true ? translateCurrent("Fast") : translateCurrent("Normal"),
      speedIcon: descriptor.currentValue === true ? "fast" : null,
    };
  }
  if (descriptor.id !== "serviceTier" || descriptor.type !== "select") {
    return null;
  }
  const currentValue = getProviderOptionCurrentValue(descriptor);
  const choice = descriptor.options.find(({ id }) => id === currentValue);
  const speed = serviceTierSpeed(choice);
  if (speed || (currentValue === "default" && descriptor.options.some(serviceTierSpeed))) {
    return { label: translateCurrent(choice?.label ?? "Normal"), speedIcon: speed };
  }
  return null;
}

export function TraitsSpeedIcon({
  provider,
  speedIcon,
  size = "sm",
}: {
  provider: ProviderDriverKind;
  speedIcon: "fast" | "ultrafast";
  size?: ComposerControlSize;
}) {
  const { t } = useTranslation();
  return (
    <>
      <ComposerControlIcon
        icon={speedIcon === "ultrafast" ? UltrafastIcon : ZapIcon}
        size={size}
        className={cn(
          "fill-current opacity-80",
          size === "xs"
            ? "text-current"
            : provider === "claudeAgent"
              ? "text-[#d97757]"
              : "text-foreground",
        )}
      />
      <span className="sr-only">
        {speedIcon === "ultrafast" ? t("Ultrafast mode on") : t("Fast mode on")}
      </span>
    </>
  );
}
