import { translateCurrent } from "../../i18n";

/** Diff failures currently include transport wrappers, so recognize the reason inside them. */
export function describePullRequestDiffError(error: string, providerName: string, term: string) {
  if (/\brate limit\b|\brate[-_]limited\b|\btoo many requests\b/i.test(error)) {
    return {
      title: translateCurrent("{provider} rate limit reached", { provider: providerName }),
      description: translateCurrent(
        "{provider} is temporarily limiting requests, so this diff couldn't be loaded. Try again after the limit resets, or view the changes on {provider}.",
        { provider: providerName },
      ),
    };
  }

  return {
    title: translateCurrent("Couldn't load the changes"),
    description: translateCurrent(
      "The environment couldn't load this {term}'s diff. Try again, or view the changes on {provider}.",
      { term, provider: providerName },
    ),
  };
}
