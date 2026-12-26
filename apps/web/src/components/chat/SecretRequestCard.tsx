import { Input } from "../ui/input";
import { useTranslation } from "../../i18n";
import { pipe } from "effect/Function";
import { AsyncResult } from "effect/reactivity";
import {
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestInputs,
  secretRequestPrivacyLabel,
  secretRequestPrivacyNote,
  secretRequestReasonParts,
  secretRequestReference,
  configuredSecretSources,
  secretRequestValue,
  type SecretRequestInput,
  type SecretRequestItem,
  type SecretRequestReply,
  type SecretRequestSource,
} from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type SecretProviderId,
  type ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  CheckIcon,
  ArrowUpRightIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LockIcon,
  MinusIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { textDirection } from "~/textDirection";

import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import { environmentCatalog } from "../../connection/catalog";
import { triggerMobileHapticSelection } from "../../mobile/mobileShellBridge";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SecretSourceSelect } from "../settings/SecretSourceInput";
import { WorkLogRow } from "./WorkLog";

export function SecretRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const display = secretRequestDisplay(item, props.visibility);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? LockIcon
        : display.outcome === "saved"
          ? CheckIcon
          : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        wrapLabel
        label={
          <>
            <bdi dir={textDirection(item.label)}>{item.label}</bdi> · {display.label}
          </>
        }
      />
    );
  }
  return item.delivery === "provider" ? (
    <LiveSecretRequestForm environmentId={props.environmentId} item={item} />
  ) : (
    <PendingSecretRequestForm environmentId={props.environmentId} item={item} />
  );
}

function LiveSecretRequestForm(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
}) {
  const { t } = useTranslation();
  const connection = useAtomValue(environmentCatalog.stateAtom(props.environmentId));
  const generation = useAtomValue(environmentCatalog.sessionGenerationAtom(props.environmentId));
  if (AsyncResult.getOrElse(connection, () => null)?.phase !== "connected") {
    return (
      <WorkLogRow
        data-v2-item-type={props.item.type}
        icon={<LockIcon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {props.item.label} · {t("Reconnect to answer")}
          </>
        }
      />
    );
  }
  return <PendingSecretRequestForm key={generation} {...props} />;
}

const NO_SOURCES: ReadonlyArray<SecretRequestSource> = [];
const EMPTY_SECRET_PROVIDERS: ServerSettings["secretProviders"] = {};

/** A label written as an environment variable name, the only kind worth repeating as a prefix. */
const VARIABLE_NAME = /^[A-Z_][A-Z0-9_]{0,47}$/;

/** The host as a text link inside the reason; the full address shows on hover and focus. */
function HostLink(props: { readonly href: string; readonly host: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            href={props.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-4"
          />
        }
      >
        {props.host}
        <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0" />
      </TooltipTrigger>
      <TooltipPopup variant="code" side="bottom">
        {props.href}
      </TooltipPopup>
    </Tooltip>
  );
}

export function useSecretRequestSources(environmentId: EnvironmentId) {
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const supportsReferences = useAtomValue(
    configAtom,
    (config) =>
      hasFeatureFlag(config, "secretProviders") && config?.secretRequestReferences === true,
  );
  const secretProviders = useAtomValue(
    configAtom,
    (config) => config?.settings.secretProviders ?? EMPTY_SECRET_PROVIDERS,
  );
  const canUseReferences = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return canUseReferences && supportsReferences
    ? configuredSecretSources(secretProviders)
    : NO_SOURCES;
}

function PendingSecretRequestForm(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
}) {
  const { t: translateUi } = useTranslation();
  const { item } = props;
  const formId = useId();
  const errorId = useId();
  const privacyId = useId();
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer secret request",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const multiple = item.fields !== undefined;
  const liveProvider = item.delivery === "provider";
  // A reference answers one value, so a card with fields is always typed.
  const configuredSources = useSecretRequestSources(props.environmentId);
  const sources = multiple || liveProvider ? NO_SOURCES : configuredSources;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(null);
  const source = sources.find((candidate) => candidate.id === sourceId) ?? null;
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);
  const inputs = secretRequestInputs(item);
  const inputId = (index: number) => `${formId}-${index}`;
  const describedBy = error !== null ? `${privacyId} ${errorId}` : privacyId;
  const canSave =
    source === null
      ? secretRequestAnswerInput(item, { type: "save", values }) !== null
      : reference.trim().length > 0;

  const send = async (reply: SecretRequestReply) => {
    const input = secretRequestAnswerInput(item, reply);
    if (input === null || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    // A password field that leaves the page with text in it can prompt to save a login,
    // so the card is emptied before it closes; a failed answer puts the values back.
    const typed = liveProvider ? undefined : values;
    setValues({});
    const result = await answer({ environmentId: props.environmentId, input }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      setReference("");
      return;
    }
    if (typed !== undefined) setValues(typed);
    if (!isAtomCommandInterrupted(result)) {
      pipe(squashAtomCommandFailure(result), secretRequestFailureMessage, setError);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    triggerMobileHapticSelection();
    if (source === null) {
      void send({ type: "save", values });
    } else if (secretRequestReference(source, reference) === undefined) {
      setError(source.invalidReferenceMessage);
    } else {
      void send({ type: "reference", source, reference });
    }
  };

  const reason = secretRequestReasonParts(item);
  const labelDirection = textDirection(item.label);
  const privacyNote = secretRequestPrivacyNote(item);
  const prefix = !multiple && VARIABLE_NAME.test(item.label) ? item.label : null;
  const field = (input: SecretRequestInput, index: number) => (
    <SecretRequestField
      key={input.key}
      id={inputId(index)}
      input={input}
      // A single input is labelled by the card title.
      label={multiple ? input.label : undefined}
      prefix={prefix}
      value={secretRequestValue(values, input.key)}
      disabled={submitting}
      invalid={error !== null}
      describedBy={describedBy}
      onChange={(value) => setValues((current) => ({ ...current, [input.key]: value }))}
    />
  );
  const saveButton = (
    <Button type="submit" disabled={submitting || !canSave}>
      {liveProvider ? translateUi("Send privately") : translateUi("Save securely")}
    </Button>
  );

  return (
    <form
      data-v2-item-type={item.type}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4 max-sm:max-h-[min(55dvh,calc(var(--visual-viewport-height,100dvh)-9rem))] max-sm:overflow-y-auto max-sm:overscroll-contain [&_button]:max-sm:min-h-11 [&_input]:max-sm:min-h-11"
      onSubmit={onSubmit}
      autoComplete="off"
      // On click, not pointerdown: the mousedown that follows a pointerdown
      // moves focus back off the input. A click that ends a text selection
      // leaves it alone so the reason can still be copied.
      onClick={(event) => {
        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target))
          return;
        if (event.target.closest("input, button, a")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        const empty = inputs.findIndex((input) => !secretRequestValue(values, input.key).trim());
        document.getElementById(inputId(Math.max(empty, 0)))?.focus();
      }}
    >
      <div className="flex min-h-9 min-w-0 items-center gap-2 px-2.5 py-1.5">
        <KeyRoundIcon aria-hidden className="size-4 shrink-0 text-warning" />
        {multiple ? (
          <p dir={labelDirection} className="flex-1 truncate text-sm font-medium text-foreground">
            {item.label}
          </p>
        ) : (
          <label
            dir={labelDirection}
            htmlFor={inputId(0)}
            className="flex-1 truncate text-sm font-medium text-foreground"
          >
            {item.label}
          </label>
        )}
        <span id={privacyId} className="sr-only">
          {privacyNote}
        </span>
        <Popover>
          <span className="-mx-1 max-w-3/5">
            <PopoverTrigger type="button" openOnHover aria-describedby={privacyId}>
              <span className="flex min-h-6 cursor-pointer items-center gap-1.5 px-1 text-xs text-muted-foreground hover:text-foreground">
                <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{secretRequestPrivacyLabel(item)}</span>
              </span>
            </PopoverTrigger>
          </span>
          <PopoverPopup
            aria-label={item.label}
            side="top"
            align="end"
            width="sm"
            padding="compact"
            touchBackdrop
          >
            <p dir={labelDirection} className="text-sm font-medium wrap-anywhere">
              {item.label}
            </p>
            <p className="text-xs text-muted-foreground">{privacyNote}</p>
          </PopoverPopup>
        </Popover>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        {item.reason.trim() || reason.link ? (
          <p
            dir={textDirection(item.reason)}
            className="text-sm wrap-anywhere whitespace-pre-line text-muted-foreground"
          >
            {reason.before}
            {reason.link && <HostLink {...reason.link} />}
            {reason.after}
          </p>
        ) : null}
      </div>
      {multiple ? (
        <div className="flex min-w-0 flex-col gap-2.5">{inputs.map(field)}</div>
      ) : (
        <div className="flex min-w-0 items-center gap-2 max-sm:flex-col max-sm:items-stretch">
          {sources.length > 0 ? (
            <SecretSourceSelect
              value={source?.id ?? null}
              sources={sources}
              label={item.label}
              disabled={submitting}
              onValueChange={(next) => {
                triggerMobileHapticSelection();
                setSourceId(next);
                setError(null);
              }}
            />
          ) : null}
          <div className="min-w-0 flex-1">
            {source === null ? (
              inputs.map(field)
            ) : (
              <Input
                id={inputId(0)}
                font="mono"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder={source.referencePlaceholder}
                value={reference}
                disabled={submitting}
                aria-invalid={error !== null || undefined}
                aria-describedby={describedBy}
                onChange={(event) => {
                  setReference(event.currentTarget.value);
                  setError(null);
                }}
              />
            )}
          </div>
          {saveButton}
        </div>
      )}
      {error !== null ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={submitting}
            onClick={() => {
              triggerMobileHapticSelection();
              void send({ type: "decline" });
            }}
          >
            {translateUi("Decline")}
          </Button>
          {multiple ? saveButton : null}
        </div>
      </div>
    </form>
  );
}

/** The variable's name before the value; the title above shows it whole when this is cut. */
function SecretVariablePrefix(props: { readonly prefix: string }) {
  return (
    <div className="max-w-1/2 min-w-0 shrink-0">
      <InputGroupAddon>
        <p className="min-w-0 truncate border-e border-border pe-3 font-mono text-sm text-muted-foreground">
          {props.prefix}
        </p>
      </InputGroupAddon>
    </div>
  );
}

function SecretRequestField(props: {
  readonly id: string;
  readonly input: SecretRequestInput;
  readonly label: string | undefined;
  readonly prefix: string | null;
  readonly value: string;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onChange: (value: string) => void;
}) {
  const { input } = props;
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const masked = input.secret && !revealed;
  const toggleRevealed = () => {
    const field = inputRef.current;
    const start = field?.selectionStart ?? null;
    const end = field?.selectionEnd ?? null;
    flushSync(() => setRevealed((current) => !current));
    // After a click changes a focused input's type, Chromium moves the caret to the
    // start unless the new type is laid out before the selection is restored.
    field?.getBoundingClientRect();
    field?.setSelectionRange(start, end);
  };
  const control = (
    <InputGroup>
      {props.prefix !== null ? <SecretVariablePrefix prefix={props.prefix} /> : null}
      <InputGroupInput
        ref={inputRef}
        id={props.id}
        // A CSS-masked text field still exposes its value to screen readers.
        type={masked ? "password" : "text"}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        data-secret-request-field
        placeholder={input.placeholder}
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.invalid || undefined}
        aria-describedby={props.describedBy}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {input.secret ? (
        <InputGroupAddon align="inline-end">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Show {label}", { label: input.label })}
            aria-pressed={revealed}
            disabled={props.disabled}
            // Keep focus, and the caret, in the input.
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggleRevealed}
          >
            {revealed ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
          </Button>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
  if (props.label === undefined) return control;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label
        dir={input.labelDirection}
        htmlFor={props.id}
        className="px-1 text-xs font-medium wrap-anywhere text-muted-foreground"
      >
        {props.label}
      </label>
      {control}
    </div>
  );
}
