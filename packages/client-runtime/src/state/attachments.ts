import {
  PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  WS_METHODS,
  type AttachmentCreateUploadUrlInput,
  type AttachmentCreateUploadUrlResult,
  type AttachmentDeleteInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import type { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { ConnectionTransientError } from "../connection/model.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { isLostTransportCause } from "../rpc/client.ts";
import type { IndirectUploadRoute } from "../connection/routes.ts";
import {
  createEnvironmentRpcCommand,
  executeAtomQuery,
  runAtomCommand,
  type AtomCommand,
} from "./runtime.ts";

export function createAttachmentEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    createUploadUrl: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:attachments:create-upload-url",
      tag: WS_METHODS.attachmentsCreateUploadUrl,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:attachments:delete",
      tag: WS_METHODS.attachmentsDelete,
    }),
  };
}

/**
 * Pending uploads expire, so this is the signal to upload the bytes again rather than retry the
 * lookup. A structural `_tag` check rather than a schema check: the squashed cause of a failed
 * RPC is not guaranteed to be a decoded error class instance, only a tagged value.
 */
/** Typed as transient, so a send that needs the upload keeps its message and tries again. */
const notConnected = () =>
  new ConnectionTransientError({
    reason: "transport",
    detail: "The environment is not connected.",
  });

const requestError = (cause: Cause.Cause<unknown>): unknown => {
  if (isLostTransportCause(cause)) return notConnected();
  const error = Cause.squash(cause);
  return typeof error === "string" ? new Error(error) : error;
};

export function isAssetAttachmentNotFoundFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "AssetAttachmentNotFoundError"
  );
}

export type PersistedAttachmentVerification =
  | { readonly status: "verified" }
  | { readonly status: "missing" }
  | { readonly status: "failed"; readonly error: unknown };

export async function verifyPersistedAttachmentUpload<A, E>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly createAssetUrl: (query: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly resource: { readonly _tag: "attachment"; readonly attachmentId: string };
    };
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>;
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
}): Promise<PersistedAttachmentVerification> {
  const result = await executeAtomQuery(
    input.registry,
    input.createAssetUrl({
      environmentId: input.environmentId,
      input: { resource: { _tag: "attachment", attachmentId: input.attachmentId } },
    }),
    // `refresh` forces a server round trip: the asset URL query atom caches
    // results (SWR), so a retry right after a transient failure would
    // otherwise re-observe the cached failure and never ask the server.
    { reportFailure: false, reportDefect: false, refresh: true },
  );
  if (result._tag === "Success") {
    return { status: "verified" };
  }
  const error = requestError(result.cause);
  return isAssetAttachmentNotFoundFailure(error)
    ? { status: "missing" }
    : { status: "failed", error };
}

type AttachmentCreateUploadUrlCommand<E> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: AttachmentCreateUploadUrlInput },
  AttachmentCreateUploadUrlResult,
  E
>;

type AttachmentRemoveCommand<E> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: AttachmentDeleteInput },
  unknown,
  E
>;

export function deletePendingAttachmentUpload<E>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly remove: AttachmentRemoveCommand<E>;
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
}): void {
  void runAtomCommand(
    input.registry,
    input.remove,
    { environmentId: input.environmentId, input: { attachmentId: input.attachmentId } },
    { reportFailure: false, reportDefect: false },
  );
}

export interface AttachmentByteUpload {
  readonly done: Promise<void>;
  readonly abort: () => void;
}

export type AttachmentUploadCycleResult =
  | { readonly status: "uploaded"; readonly attachmentId: string }
  | { readonly status: "cancelled"; readonly attachmentId: string | null }
  | {
      readonly status: "failed";
      readonly step: "mint" | "resolve-url" | "transfer";
      readonly attachmentId: string | null;
      readonly error: unknown;
    };

/**
 * The cycle never deletes the minted pending upload on failure: callers keep the returned
 * `attachmentId` and decide between retry and release. The one exception is `onMinted`
 * returning `"cancel"`, where the caller already abandoned the upload and the fresh mint is
 * deleted before returning.
 */
export async function runAttachmentUploadCycle<E, RE>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly createUploadUrl: AttachmentCreateUploadUrlCommand<E>;
  readonly remove: AttachmentRemoveCommand<RE>;
  readonly environmentId: EnvironmentId;
  readonly upload: AttachmentCreateUploadUrlInput;
  readonly resolveUploadUrl: (relativeUrl: string) => string | null;
  readonly transport: (url: string) => AttachmentByteUpload;
  readonly onMinted?: (attachmentId: string) => "continue" | "cancel";
  readonly onTransferStart?: (abort: () => void) => void;
}): Promise<AttachmentUploadCycleResult> {
  const minted = await runAtomCommand(
    input.registry,
    input.createUploadUrl,
    { environmentId: input.environmentId, input: input.upload },
    { reportFailure: false },
  );
  if (minted._tag !== "Success") {
    return {
      status: "failed",
      step: "mint",
      attachmentId: null,
      error: requestError(minted.cause),
    };
  }
  const attachmentId = minted.value.attachmentId;
  if (input.onMinted?.(attachmentId) === "cancel") {
    deletePendingAttachmentUpload({
      registry: input.registry,
      remove: input.remove,
      environmentId: input.environmentId,
      attachmentId,
    });
    return { status: "cancelled", attachmentId };
  }

  const url = input.resolveUploadUrl(minted.value.relativeUrl);
  if (!url) {
    return {
      status: "failed",
      step: "resolve-url",
      attachmentId,
      error: notConnected(),
    };
  }

  const transfer = input.transport(url);
  input.onTransferStart?.(transfer.abort);
  try {
    await transfer.done;
  } catch (error) {
    return { status: "failed", step: "transfer", attachmentId, error };
  }
  return { status: "uploaded", attachmentId };
}

/**
 * The contract caps what a turn may reference, so a larger advertised value must not admit
 * files the send would then refuse.
 */
export function clampFileAttachmentUploadBytes(advertisedMaxUploadBytes: number): number {
  return Math.min(advertisedMaxUploadBytes, PROVIDER_SEND_TURN_MAX_FILE_BYTES);
}

/**
 * A server offers more than the usual cap to a client on a direct route. A client takes the
 * offer only when it can stream the file and its own route is direct.
 */
export function directFileAttachmentUploadBytes(
  advertisedMaxUploadBytes: number,
  directRoute: boolean,
): number {
  return directRoute
    ? Math.min(advertisedMaxUploadBytes, PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES)
    : clampFileAttachmentUploadBytes(advertisedMaxUploadBytes);
}

const kilobyteFormats = new Map<string | undefined, Intl.NumberFormat>();
const megabyteFormats = new Map<string | undefined, Intl.NumberFormat>();

/** `locale` is the app's formatting locale; `undefined` follows the host's, like `Intl`. */
export function formatAttachmentSize(sizeBytes: number, locale?: string | undefined): string {
  if (sizeBytes === 0) return "0 bytes";
  const kilobytes = Math.max(1, Math.ceil(sizeBytes / 1024));
  if (kilobytes < 1024) {
    let format = kilobyteFormats.get(locale);
    if (!format) {
      format = new Intl.NumberFormat(locale, { useGrouping: false });
      kilobyteFormats.set(locale, format);
    }
    return `${format.format(kilobytes)} KB`;
  }
  let format = megabyteFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
      useGrouping: false,
    });
    megabyteFormats.set(locale, format);
  }
  return `${format.format(sizeBytes / (1024 * 1024))} MB`;
}

export function fileAttachmentTooLargeMessage(name: string, maxUploadBytes: number): string {
  const maxUploadSize =
    maxUploadBytes >= 1024 * 1024 && maxUploadBytes % (1024 * 1024) === 0
      ? `${maxUploadBytes / (1024 * 1024)} MB`
      : maxUploadBytes >= 1024 && maxUploadBytes % 1024 === 0
        ? `${maxUploadBytes / 1024} KB`
        : `${maxUploadBytes} ${maxUploadBytes === 1 ? "byte" : "bytes"}`;
  return `'${name}' exceeds the ${maxUploadSize} attachment limit.`;
}

/** Says how to attach the file when only the route, not the server or the app, refuses its size. */
export function uploadTooLargeMessage(
  file: { readonly name: string; readonly sizeBytes: number },
  maxUploadBytes: number,
  indirectRoute: IndirectUploadRoute | null,
): string {
  if (
    indirectRoute === null ||
    maxUploadBytes !== PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
    file.sizeBytes > PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES
  ) {
    return fileAttachmentTooLargeMessage(file.name, maxUploadBytes);
  }
  const { name } = file;
  const limit = maxUploadBytes / (1024 * 1024);
  const directLimit = PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES / (1024 * 1024 * 1024);
  return `'${name}' exceeds the ${limit} MB attachment limit on this connection. Connect over LAN or Tailscale to attach files up to ${directLimit} GB.`;
}

/**
 * One act of adding attachments (a paste, a pick, a recording), open from that act until its
 * attachments are in the draft. `later` collects what joined a draft in the meantime.
 */
export interface AttachmentAddition {
  readonly began: number;
  readonly later: Set<string>;
}

// Holds only additions still preparing, so it is empty whenever nothing is.
const openAdditions: AttachmentAddition[] = [];
let additionsBegun = 0;

/** Call when the user adds something, before the first await; pair with {@linkcode endAttachmentAddition}. */
export function beginAttachmentAddition(): AttachmentAddition {
  additionsBegun += 1;
  const addition = { began: additionsBegun, later: new Set<string>() };
  openAdditions.push(addition);
  return addition;
}

export function endAttachmentAddition(addition: AttachmentAddition): void {
  const index = openAdditions.indexOf(addition);
  if (index !== -1) openAdditions.splice(index, 1);
}

/** Where `addition`'s attachments belong in `held`: ahead of the first one added after it began. */
export function addedOrderIndex(
  held: ReadonlyArray<{ readonly id: string }>,
  addition: AttachmentAddition | undefined,
): number {
  if (addition === undefined || addition.later.size === 0) return held.length;
  const index = held.findIndex((attachment) => addition.later.has(attachment.id));
  return index === -1 ? held.length : index;
}

/**
 * `held` with `added` in the order the user added them, however long each took to prepare.
 * Without an `addition` they are appended and noted nowhere: that is how attachments the user
 * added earlier come back (a move between drafts, a restore after a failed send), and those are
 * not later than what is still preparing.
 */
export function insertInAddedOrder<T extends { readonly id: string }>(
  held: ReadonlyArray<T>,
  added: ReadonlyArray<T>,
  addition?: AttachmentAddition,
): T[] {
  if (addition === undefined) return [...held, ...added];
  // Every addition still preparing that began before this one sees these as later than itself.
  for (const open of openAdditions) {
    if (open.began >= addition.began) break;
    for (const attachment of added) open.later.add(attachment.id);
  }
  const at = addedOrderIndex(held, addition);
  return [...held.slice(0, at), ...added, ...held.slice(at)];
}
