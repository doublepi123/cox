import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { sideThreadKindOf, sideThreadOpenIntentOf } from "@t3tools/client-runtime/side-thread";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import type { MouseEvent } from "react";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { openRelatedSideThread } from "../../lib/sideChatPane";
import { isMacPlatform } from "../../lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  formatThreadLink,
  guessThreadLinkRef,
  threadLinkCandidates,
  type ThreadLink,
  unknownThreadLinkLabel,
} from "@t3tools/shared/threadLinks";

import { readThreadShell, useServerConfigs, useThreadRefs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadShells } from "../../state/threads";
import { UnresolvedChip } from "../contextChipParts";
import { ThreadContextChip } from "../ThreadContextChip";

const NO_THREAD_SHELL = Atom.make<EnvironmentThreadShell | null>(null);
const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title;
const selectShellProjectId = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.projectId;
const selectShellSideThreadKind = (shell: EnvironmentThreadShell | null) => sideThreadKindOf(shell);

function useThreadLinkShellSummary(ref: ScopedThreadRef | null) {
  const shellAtom =
    ref === null ? NO_THREAD_SHELL : environmentThreadShells.quietThreadShellAtom(ref);
  const title = useAtomValue(shellAtom, selectShellTitle);
  const projectId = useAtomValue(shellAtom, selectShellProjectId);
  const sideThreadKind = useAtomValue(shellAtom, selectShellSideThreadKind);
  return title === null ? null : { title, projectId, sideThreadKind };
}

export function MarkdownThreadLink(props: {
  readonly environmentId: EnvironmentId;
  readonly link: ThreadLink;
  readonly label: string | null;
}) {
  const current = useThreadRouteRef();
  const navigate = useNavigate();
  const candidates = threadLinkCandidates(props.link, props.environmentId);
  const writtenRef = candidates[0]!;
  const written = useThreadLinkShellSummary(writtenRef);
  const decodedRef = candidates[1] ?? null;
  const decoded = useThreadLinkShellSummary(decodedRef);
  const supportsMetadata =
    useServerConfigs().get(writtenRef.environmentId)?.threadLinkMetadata === true;
  const lookup = useEnvironmentQuery(
    written === null && decoded === null && supportsMetadata
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId: writtenRef.environmentId,
          input: { threadIds: candidates.map((ref) => ref.threadId) },
        })
      : null,
  );
  const settled = !supportsMetadata || (lookup.data !== null && lookup.error === null);
  const target =
    written !== null
      ? { ref: writtenRef, metadata: written }
      : decoded !== null && decodedRef !== null
        ? { ref: decodedRef, metadata: decoded }
        : (candidates.flatMap((ref) => {
            const metadata =
              lookup.data && Object.hasOwn(lookup.data, ref.threadId)
                ? lookup.data[ref.threadId]
                : undefined;
            return metadata ? [{ ref, metadata }] : [];
          })[0] ?? null);
  const missing = target === null && settled;
  const guess = missing && props.link.environmentId === null;
  const refs = useThreadRefs(guess);
  const remoteRef = guess
    ? guessThreadLinkRef(
        props.link,
        refs.filter((ref) => ref.environmentId !== writtenRef.environmentId),
      )
    : null;
  const remote = useThreadLinkShellSummary(remoteRef);
  const resolved = target ?? (remoteRef && remote ? { ref: remoteRef, metadata: remote } : null);
  if (missing && resolved === null) {
    const unknown = unknownThreadLinkLabel(props.link, props.environmentId);
    return <UnresolvedChip label={props.label ?? unknown} tooltip={unknown} />;
  }
  const ref = resolved?.ref ?? writtenRef;
  const title = resolved?.metadata.title.trim() || props.label || "Untitled thread";
  const shell = written ?? decoded ?? remote;
  const shellRef = written ? writtenRef : decoded ? decodedRef : remote ? remoteRef : null;
  const onOpen = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    openRelatedSideThread({
      thread: shellRef === null ? null : readThreadShell(shellRef),
      threadRef: ref,
      current,
      intent: sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
      navigate: (target) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) }),
    });
  };
  return (
    <ThreadContextChip
      {...((shell?.sideThreadKind ?? null) !== null ? { onOpen } : {})}
      record={{ ...ref, title }}
      projectId={resolved?.metadata.projectId ?? null}
      copyMarkdown={formatThreadLink(ref, title)}
    />
  );
}
