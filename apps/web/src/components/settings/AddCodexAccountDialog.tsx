import { useTranslation } from "../../i18n";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useRef, useState, type ReactNode } from "react";
import { usesChatGptSharing } from "@t3tools/shared/usageLimits";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { SettingsRow } from "./settingsLayout";

const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");

export function AddCodexAccountDialog({
  environmentId,
  onClose,
  renderSetup,
  onAccountCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onAccountCreated?:
    | ((instanceId: ProviderInstanceId, displayName: string) => void)
    | undefined;
  readonly renderSetup: (instanceId: ProviderInstanceId, provider: ServerProvider) => ReactNode;
}) {
  const { t } = useTranslation();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [name, setName] = useState("Personal");
  const displayName = `ChatGPT - ${name.trim()}`;
  const [instanceId, setInstanceId] = useState<ProviderInstanceId | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Closing doesn't stop a save on its way, so its failure then goes to a toast.
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    onClose();
  };
  const provider = useAtomValue(providersIgnoringCheckedAtAtom(environmentId), (providers) =>
    providers.find((candidate) => candidate.instanceId === instanceId),
  );
  // Closes itself once the new account connects; the owner unmounts it after
  // the close animation.
  const connected = usesChatGptSharing(provider);

  const createAccount = async () => {
    if (pending || !name.trim() || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    setPending(true);
    setError(null);
    const id = ProviderInstanceId.make(`codex_${randomUUID()}`);
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: id,
      instance: {
        driver: CODEX_DRIVER_KIND,
        displayName,
        enabled: true,
        config: { enabled: true, setupMode: "managed" },
      },
    });
    if (result._tag === "Success") {
      if (onAccountCreated) {
        onAccountCreated(id, displayName);
        onClose();
      } else {
        setInstanceId(id);
      }
    } else {
      const failure = squashAtomCommandFailure(result);
      const message =
        failure instanceof Error
          ? thrownErrorMessage(failure, t("The settings update failed."))
          : t("The settings update failed.");
      if (closed.current) {
        toastManager.add({
          type: "error",
          title: t("Could not add {provider}", { provider: displayName }),
          description: message,
        });
      } else {
        setError(message);
      }
    }
    setPending(false);
  };

  return (
    <Dialog
      open={!connected}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onOpenChangeComplete={(open) => {
        if (!open && connected) onClose();
      }}
    >
      <WizardPopup size="wide">
        <WizardHeader
          title={instanceId ? displayName : t("Add ChatGPT account")}
          description={t("Cox installs its own copy of Codex, then signs in with your browser.")}
        />
        <WizardPanel>
          {instanceId ? (
            provider?.setup ? (
              renderSetup(instanceId, provider)
            ) : (
              <SettingsRow title={t("ChatGPT account")} description={t("Preparing sign-in.")} />
            )
          ) : (
            <form
              id="add-codex-account"
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void createAccount();
              }}
            >
              <SettingsRow
                title={t("Account name")}
                description={t("Shown in the provider list and model picker.")}
                control={
                  <Input
                    aria-label={t("Account name")}
                    size="sm"
                    autoFocus
                    value={name}
                    disabled={pending}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t("e.g. Personal or Work")}
                  />
                }
              />
              {canManageProviders ? null : (
                <Alert variant="info" role="note">
                  <AlertDescription>
                    {t("This session can view providers but can't change their settings.")}
                  </AlertDescription>
                </Alert>
              )}
              {error ? (
                <Alert variant="error">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
            </form>
          )}
        </WizardPanel>
        <WizardFooter>
          {instanceId ? (
            <Button size="sm" variant="ghost" onClick={close}>
              {t("Finish later")}
            </Button>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={close}>
                {t("Cancel")}
              </Button>
              <Button
                size="sm"
                type="submit"
                form="add-codex-account"
                disabled={pending || !name.trim() || !canManageProviders}
              >
                {pending ? (
                  <>
                    <Spinner aria-hidden />
                    {t("Adding…")}
                  </>
                ) : (
                  t("Add provider")
                )}
              </Button>
            </>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
