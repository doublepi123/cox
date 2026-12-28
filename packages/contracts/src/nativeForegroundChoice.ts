import type { DesktopNativeCommand } from "./desktopNative.ts";

// Host actions that otherwise acquire foreground implicitly or launch a visible app.
// Check both ends so older peers cannot turn an omitted choice into activation.
export function lacksNativeForegroundChoice(command: DesktopNativeCommand): boolean {
  switch (command.op) {
    case "window":
    case "launch":
    case "paste":
    case "file_dialog":
    case "menu":
      return command.delivery !== "foreground";
    default:
      return false;
  }
}
