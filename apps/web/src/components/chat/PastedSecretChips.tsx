import {
  detectPastedSecret,
  secretRequestReference,
  validSecretName,
} from "@t3tools/client-runtime/secret-request";
import type { EnvironmentId, SecretProviderId } from "@t3tools/contracts";
import { LockIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "../../i18n";
import { SecretInput } from "../settings/SecretInput";
import { SecretSourceSelect } from "../settings/SecretSourceInput";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { useSecretRequestSources } from "./SecretRequestCard";
import { getPendingKeys, setPendingKeys, usePendingKeys, type PendingKey } from "./pendingKeys";

const privacy =
  "Only a one-use secretRef goes into chat. Available to supported tools in this project for 24 hours or until Cox restarts.";

export function AddSecretDialog(props: {
  environmentId: EnvironmentId;
  owner: string;
  prompt: string;
  close: () => void;
}) {
  const { t } = useTranslation();
  const sources = useSecretRequestSources(props.environmentId);
  const [provider, setProvider] = useState<SecretProviderId | null>(null);
  const source = sources.find((entry) => entry.id === provider);
  const [value, setValue] = useState("");
  const [edited, setEdited] = useState<string | null>(null);
  const detected = detectPastedSecret(value);
  const name = (edited ?? detected?.name ?? "").trim();
  const reference = source && secretRequestReference(source, value);
  const keys = usePendingKeys(props.owner);
  const invalidName =
    !validSecretName(name) ||
    keys.some((key) => key.name === name) ||
    props.prompt.includes(`${name} (secretRef:`) ||
    name === value.trim();
  const add = () => {
    if (invalidName || !value.trim() || (provider !== null && !reference)) return;
    const entry = reference ? { reference } : { value: detected?.value ?? value.trim() };
    setPendingKeys(props.owner, [...getPendingKeys(props.owner), { name, source: entry }]);
    setValue("");
    props.close();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.close()}>
      <DialogPopup onKeyDown={(event) => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{t("Add a secret")}</DialogTitle>
          <DialogDescription>{t(privacy)}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex items-center gap-2">
            {sources.length > 0 && (
              <SecretSourceSelect
                value={provider}
                sources={sources}
                label={t("Value")}
                onValueChange={(next) => {
                  setProvider(next);
                  setValue("");
                }}
              />
            )}
            <SecretInput
              autoFocus
              maxLength={4096}
              aria-label={t("Value")}
              placeholder={source?.referencePlaceholder ?? t("Value")}
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
            />
          </div>
          {source && value && !reference && <p role="alert">{source.invalidReferenceMessage}</p>}
          <Input
            aria-label={t("Name")}
            autoComplete="off"
            spellCheck={false}
            placeholder="API_KEY"
            value={edited ?? detected?.name ?? ""}
            onChange={(event) => setEdited(event.currentTarget.value)}
          />
          {name && invalidName && (
            <p role="alert">{t("Choose a unique environment variable name.")}</p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.close}>
            {t("Cancel")}
          </Button>
          <Button
            type="button"
            disabled={invalidName || !value.trim() || (provider !== null && !reference)}
            onClick={add}
          >
            {t("Add a secret")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function PastedSecretChips(props: {
  owner: string;
  save: ((source: PendingKey["source"]) => Promise<string | null>) | null;
  insert: (text: string) => boolean;
}) {
  const { t } = useTranslation();
  const keys = usePendingKeys(props.owner);
  const panel = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = (key: PendingKey) =>
    setPendingKeys(
      props.owner,
      getPendingKeys(props.owner).filter((entry) => entry !== key),
    );
  const secure = async () => {
    if (saving.current || !props.save) return;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    const save = props.save;
    const saveAll = async () => {
      for (const key of keys) {
        const current = () => panel.current !== null && getPendingKeys(props.owner).includes(key);
        if (!current()) return;
        const ref = await save(key.source);
        if (!current()) return;
        if (!ref || !props.insert(`${key.name} (secretRef: ${ref}) `)) {
          setFailed(true);
          return;
        }
        remove(key);
      }
    };
    await saveAll().catch(() => setFailed(true));
    saving.current = false;
    setBusy(false);
  };
  if (!keys.length) return null;
  return (
    <div ref={panel} className="flex flex-wrap items-center gap-2 pb-2 text-xs">
      {keys.map((key) => (
        <span
          className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1"
          key={key.name}
        >
          <LockIcon className="size-3" />
          <span className="max-w-48 truncate font-mono">{key.name}</span>
          <button
            type="button"
            disabled={busy}
            aria-label={`${t("Remove")} ${key.name}`}
            onClick={() => remove(key)}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <Button type="button" size="sm" disabled={!props.save || busy} onClick={() => void secure()}>
        {t("Secure all")}
      </Button>
      <p className="w-full text-muted-foreground">
        {props.save ? t(privacy) : t("Select an authorized project to secure secrets.")}
      </p>
      {failed && <p role="alert">{t("Could not secure the secret. Try again.")}</p>}
    </div>
  );
}
