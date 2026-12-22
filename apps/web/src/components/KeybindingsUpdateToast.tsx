import type { ServerConfigStreamEvent } from "@t3tools/contracts";
import { translateCurrent } from "../i18n";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { primaryServerConfigAtom, primaryServerConfigEventAtom } from "../state/server";
import { KeybindingsConfigWarning } from "./KeybindingsConfigWarning";
import { createKeybindingsUpdateToastController } from "./KeybindingsUpdateToast.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";

/** Toasts each keybindings reload the primary server reports. */
export function startKeybindingsUpdateToasts(): () => void {
  const controller = createKeybindingsUpdateToastController({});
  const handle = (event: ServerConfigStreamEvent | null) => {
    const decision = controller.handle(event);
    if (!decision) return;

    if (decision._tag === "Success") {
      toastManager.add({
        type: "success",
        title: translateCurrent("Keybindings updated"),
        description: translateCurrent("Keybindings configuration reloaded successfully."),
      });
      return;
    }

    const serverConfig = appAtomRegistry.get(primaryServerConfigAtom);
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: translateCurrent("Invalid keybindings configuration"),
        description: (
          <KeybindingsConfigWarning
            message={decision.message}
            environmentId={appAtomRegistry.get(primaryEnvironmentIdAtom)}
            configPath={serverConfig?.keybindingsConfigPath ?? null}
            availableEditors={serverConfig?.availableEditors ?? []}
          />
        ),
      }),
    );
  };
  let initial = true;
  return appAtomRegistry.subscribe(
    primaryServerConfigEventAtom,
    (event) => {
      if (!initial || event?.type === "snapshot") handle(event);
      initial = false;
    },
    { immediate: true },
  );
}
