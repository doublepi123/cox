import { translateCurrent } from "../../i18n";
import { toastManager } from "../ui/toast";
import { hasPendingKeys } from "./pendingKeys";

// Count per draft so overlapping pastes cannot release each other and strand chips.
class PendingDraftWork {
  private readonly counts = new Map<string, number>();
  private readonly skillTextReads = new Set<string>();

  begin(draftKey: string): void {
    this.counts.set(draftKey, (this.counts.get(draftKey) ?? 0) + 1);
  }

  end(draftKey: string): void {
    const remaining = (this.counts.get(draftKey) ?? 0) - 1;
    if (remaining > 0) this.counts.set(draftKey, remaining);
    else this.counts.delete(draftKey);
  }

  /** A `:skill-name` read holds the send like an import, but leaves no chip to wait on. */
  async readSkillText(draftKey: string, read: () => Promise<void>) {
    this.begin(draftKey);
    this.skillTextReads.add(draftKey);
    try {
      await read();
    } finally {
      this.skillTextReads.delete(draftKey);
      this.end(draftKey);
    }
  }

  readingSkillText(draftKey: string): boolean {
    return this.skillTextReads.has(draftKey);
  }

  has(draftKey: string): boolean {
    return hasPendingKeys(draftKey) || (this.counts.get(draftKey) ?? 0) > 0;
  }
}

// Keep claims across composer remounts.
export const pendingDraftWork = new PendingDraftWork();

export function notifyIfDraftWorkPending(draftKey: string): boolean {
  if (!pendingDraftWork.has(draftKey)) return false;
  if (hasPendingKeys(draftKey)) {
    toastManager.add({
      type: "info",
      title: translateCurrent("Secure or remove pending secrets before sending."),
    });
    return true;
  }
  toastManager.add(
    pendingDraftWork.readingSkillText(draftKey)
      ? {
          type: "info",
          title: translateCurrent("Still inserting skill instructions into this message."),
          description: translateCurrent("Send again once they appear in the draft."),
        }
      : {
          type: "info",
          title: translateCurrent("Still bringing attached context into this message."),
          description: translateCurrent("Send again once its chip resolves."),
        },
  );
  return true;
}
