import { useTranslation } from "../../i18n";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { ExternalLinkIcon, InfoIcon } from "lucide-react";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";
import { InlineButton } from "../ui/button";
import { providerClients } from "./providerDriverMeta";

const MULTIPLE_ACCOUNTS_FAQ_URL =
  "https://github.com/pingdotgg/t3code/blob/main/docs/user/faq.md#can-i-add-a-bunch-of-accounts-for-one-provider";

/** Shown while adding a Claude or Codex account when the environment already has one signed in. */
export function MultipleAccountsNote({
  environmentId,
  driver,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
}) {
  const { t } = useTranslation();
  const providerName = providerClients.get(driver)?.label ?? driver;
  const show = useAtomValue(
    providersIgnoringCheckedAtAtom(environmentId),
    (providers) =>
      (driver === "codex" || driver === "claudeAgent") &&
      providers.some(
        (provider) => provider.driver === driver && provider.auth.status === "authenticated",
      ),
  );
  if (!show) return null;
  return (
    <Alert variant="info" role="note">
      <InfoIcon aria-hidden />
      <AlertDescription>
        <p>
          {t("We do not recommend managing multiple")} {providerName} {t("accounts in Cox.")}{" "}
          <InlineButton
            render={<a href={MULTIPLE_ACCOUNTS_FAQ_URL} target="_blank" rel="noreferrer" />}
          >
            {t("More info")}
            <ExternalLinkIcon aria-hidden className="size-3" />
          </InlineButton>
        </p>
      </AlertDescription>
    </Alert>
  );
}
