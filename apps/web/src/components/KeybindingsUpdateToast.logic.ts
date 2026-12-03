import type { ServerConfigStreamEvent } from "@t3tools/contracts";

const KEYBINDINGS_SUCCESS_TOAST_COOLDOWN_MS = 2_000;

export type KeybindingsUpdateToastDecision =
  | { readonly _tag: "Success" }
  | { readonly _tag: "InvalidConfiguration"; readonly message: string };

export interface KeybindingsUpdateToastController {
  readonly handle: (event: ServerConfigStreamEvent | null) => KeybindingsUpdateToastDecision | null;
}

export function createKeybindingsUpdateToastController(input: {
  readonly now?: () => number;
}): KeybindingsUpdateToastController {
  const now = input.now ?? Date.now;
  let lastSuccessToastAt: number | null = null;
  let lastInvalidMessage: string | null = null;

  return {
    handle: (event) => {
      if (event?.type !== "keybindingsUpdated" && event?.type !== "snapshot") return null;
      const issues = event.type === "snapshot" ? event.config.issues : event.payload.issues;
      const issue = issues.find((entry) => entry.kind.startsWith("keybindings."));
      const alreadyWarned = issue !== undefined && issue.message === lastInvalidMessage;
      lastInvalidMessage = issue?.message ?? null;
      if (event.type === "snapshot" && (!issue || alreadyWarned)) return null;
      if (issue) {
        return {
          _tag: "InvalidConfiguration",
          message: issue.message,
        };
      }

      const currentTime = now();
      if (
        lastSuccessToastAt !== null &&
        currentTime - lastSuccessToastAt < KEYBINDINGS_SUCCESS_TOAST_COOLDOWN_MS
      ) {
        return null;
      }

      lastSuccessToastAt = currentTime;
      return { _tag: "Success" };
    },
  };
}
