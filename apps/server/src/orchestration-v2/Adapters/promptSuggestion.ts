import type { ProviderAdapterV2TurnMessage } from "@t3tools/provider-core/server/ProviderAdapter";

export function repeatsAttachmentPrompt(
  message: ProviderAdapterV2TurnMessage,
  suggestion: string,
): boolean {
  return (
    message.attachments.length > 0 &&
    message.text.trim().toLowerCase() === suggestion.trim().toLowerCase()
  );
}
