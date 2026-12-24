import { translate, type Language } from "../../i18n/language";
import {
  isProviderAvailable,
  ProviderDriverKind,
  type ServerProvider,
  type ServerProviderVersionAdvisory,
  type ServerProviderCompatibilityAdvisory,
} from "@t3tools/contracts";
import { getOnboardingProviderState } from "../../onboarding/providerReadiness.logic";

const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");

/** The server names a custom endpoint in English; other auth labels are product or plan names. */
export function providerAuthLabel(
  auth: Pick<ServerProvider["auth"], "label" | "type">,
  language: Language = "en",
): string | undefined {
  if (auth.type === "customEndpoint") return translate(language, "Custom API endpoint");
  return auth.label ?? auth.type;
}

export const PROVIDER_STATUS_STYLES = {
  disabled: {
    dot: "bg-muted-foreground/50",
  },
  error: {
    dot: "bg-destructive",
  },
  neutral: {
    dot: "bg-muted-foreground",
  },
  ready: {
    dot: "bg-success",
  },
  warning: {
    dot: "bg-warning",
  },
} as const;

export type ProviderStatusKey = keyof typeof PROVIDER_STATUS_STYLES;

// Antigravity's local health check verifies installation, not Google sign-in.
// API-key and Agent Platform warnings still need attention.
function isAntigravitySignInUnchecked(provider: ServerProvider): boolean {
  return (
    provider.driver === "antigravity" &&
    provider.installed &&
    provider.status === "warning" &&
    provider.auth.status === "unknown" &&
    (provider.auth.type === undefined ||
      provider.auth.type === "oauth-personal" ||
      provider.auth.type === "oauth-business")
  );
}

export function getProviderStatusKey(provider: ServerProvider | undefined): ProviderStatusKey {
  if (provider && !provider.enabled) return "disabled";
  if (provider && isAntigravitySignInUnchecked(provider)) return "neutral";
  return provider?.status ?? "warning";
}

export function getProviderSummary(
  provider: ServerProvider | undefined,
  language: Language = "en",
) {
  const t = (key: string) => translate(language, key);
  if (!provider) {
    return {
      headline: t("Checking provider status"),
      detail: t("Waiting for the server to report installation and authentication details."),
    };
  }
  if (!provider.enabled || provider.status === "disabled") {
    return {
      headline: t("Disabled"),
      detail:
        provider.message ?? t("This provider is installed but disabled for new sessions in Cox."),
    };
  }
  if (
    isProviderAvailable(provider) &&
    getOnboardingProviderState(provider) === "checking" &&
    provider.driver !== ACP_REGISTRY_DRIVER
  ) {
    return {
      headline: t("Checking provider status"),
      detail: provider.message ?? null,
    };
  }
  if (!provider.installed) {
    return {
      headline: t("Not found"),
      detail: provider.message ?? t("CLI not detected on PATH."),
    };
  }
  if (provider.auth.status === "unauthenticated") {
    const authLabel = providerAuthLabel(provider.auth, language);
    return {
      headline: authLabel ? `${t("Not authenticated")} · ${t(authLabel)}` : t("Not authenticated"),
      detail: provider.message ?? null,
    };
  }
  if (isAntigravitySignInUnchecked(provider)) {
    return {
      headline: t("Installed \u00b7 Sign-in not checked"),
      detail: provider.message ?? null,
    };
  }
  if (provider.status === "warning") {
    return {
      headline: t("Needs attention"),
      detail:
        provider.message ??
        t("The provider is installed, but the server could not fully verify it."),
    };
  }
  if (provider.status === "error") {
    return {
      headline: t("Unavailable"),
      detail: provider.message ?? t("The provider failed its startup checks."),
    };
  }
  if (provider.auth.status === "authenticated") {
    const authLabel = providerAuthLabel(provider.auth, language);
    return {
      headline: authLabel ? `${t("Authenticated")} · ${t(authLabel)}` : t("Authenticated"),
      detail: provider.message ?? null,
    };
  }
  return {
    headline: t("Available"),
    detail: provider.message ?? null,
  };
}

export function getProviderVersionLabel(version: string | null | undefined) {
  if (!version) return null;
  const antigravity = /^agy_acp_server_(\d{4})(\d{2})(\d{2})_\d+(?:_(\w+))?$/.exec(version);
  if (antigravity) {
    const [, year, month, day, candidate] = antigravity;
    return `${year}-${month}-${day}${candidate ? ` ${candidate}` : ""}`;
  }
  return /^\d/.test(version) ? `v${version}` : version;
}

const COMPATIBILITY_TITLES = {
  graceful: "Limited support",
  unsupported: "Unsupported version",
  broken: "Known broken version",
} as const;

export function getProviderVersionAdvisoryPresentation(
  advisory: ServerProviderVersionAdvisory | undefined,
  compatibility?: ServerProviderCompatibilityAdvisory | undefined,
  showCompatibility = true,
): {
  readonly title: string;
  readonly detail: string;
  readonly updateCommand: string | null;
  readonly emphasis: "normal" | "strong";
  readonly targetVersion: string | null;
} | null {
  const latestIsIncompatible =
    compatibility?.latestVersionStatus === "broken" ||
    compatibility?.latestVersionStatus === "unsupported";
  if (
    showCompatibility &&
    compatibility &&
    (compatibility.status === "graceful" ||
      compatibility.status === "unsupported" ||
      compatibility.status === "broken")
  ) {
    const targetVersion = compatibility.recommendedVersion;
    const recommendation = getProviderVersionLabel(targetVersion) ?? compatibility.recommendedRange;
    // Latest package versions cannot be updated into recommendations requiring another package.
    const isAlreadyLatest = advisory?.status === "current";
    return {
      title: COMPATIBILITY_TITLES[compatibility.status],
      detail:
        compatibility.message ??
        (recommendation ? `Use ${recommendation} for full support.` : "Update for full support."),
      updateCommand:
        targetVersion || latestIsIncompatible || isAlreadyLatest
          ? null
          : (advisory?.updateCommand ?? null),
      emphasis: compatibility.status === "graceful" ? "normal" : "strong",
      targetVersion,
    };
  }
  if (
    !advisory ||
    advisory.status === "current" ||
    advisory.status === "unknown" ||
    latestIsIncompatible
  ) {
    return null;
  }

  const label = "Update available";
  const version = advisory.latestVersion;
  const versionLabel = getProviderVersionLabel(version);

  return {
    title: label,
    detail:
      advisory.message ??
      (versionLabel
        ? `${label}: install ${versionLabel}.`
        : `${label}: install the latest provider version.`),
    updateCommand: advisory.updateCommand,
    emphasis: "normal" as const,
    targetVersion: null,
  };
}

// npm can install a launcher without its platform package; the launcher then reports this.
const MISSING_PLATFORM_PACKAGE = "Missing optional dependency";

export function getProviderReinstallCommand(provider: ServerProvider | undefined) {
  const advisory = provider?.versionAdvisory;
  if (
    !provider?.installed ||
    provider.status !== "error" ||
    provider.version ||
    !provider.message?.includes(MISSING_PLATFORM_PACKAGE) ||
    provider.compatibilityAdvisory?.latestVersionStatus === "broken" ||
    provider.compatibilityAdvisory?.latestVersionStatus === "unsupported" ||
    advisory?.canUpdate !== true ||
    !advisory.updateCommand
  ) {
    return null;
  }
  return advisory.updateCommand;
}
