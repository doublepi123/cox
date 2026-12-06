/** Prefill only. Existing draft text (including inline attachment references) is kept. */
export function prefillOmoWorkflowPrompt(prompt: string): string {
  return /^\s*mass[ \t]+ulw(?:\s|$)/i.test(prompt) ? prompt : `mass ulw ${prompt}`;
}
