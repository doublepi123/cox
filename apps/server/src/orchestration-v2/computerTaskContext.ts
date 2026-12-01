import { COX_DESKTOP_TOOL_ROUTING } from "@t3tools/provider-core/server/orchestrationInstructions";

export const ISOLATED_COMPUTER_TASK_HANDOFF = `This is an isolated computer task. Execute only the step below using its goal, relevant fields, the latest interface from the computer tools, and listed completed steps. Do not retrieve the main chat or repeat completed steps. Ask if a required fact is missing rather than guessing or using a stale screenshot. Report the outcome and any remaining step briefly. ${COX_DESKTOP_TOOL_ROUTING}`;
