import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { joinPath, resolvePathLinkTarget, splitFilePathPosition } from "@t3tools/shared/fileLinks";
import {
  isAbsolutePath,
  isNetworkPath,
  isWindowsAbsolutePath,
  normalizeProjectPathForComparison,
} from "@t3tools/shared/path";
import { useContext } from "react";

import { useEnvironmentScope } from "../state/session";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { FileMetadataThreadContext } from "./FileMetadataThreadProvider";

export function getFileMetadataQueryAtom(
  environmentId: EnvironmentId,
  path: string,
  cwd?: string,
  threadRef?: ScopedThreadRef | null,
  literal = false,
) {
  const hostPath = literal ? path : splitFilePathPosition(path).path;
  let resolvedPath = hostPath;
  if (cwd && !hostPath.startsWith("~/")) {
    if (!literal || isWindowsAbsolutePath(cwd)) {
      resolvedPath = resolvePathLinkTarget(hostPath, cwd);
    } else if (!isAbsolutePath(hostPath)) {
      resolvedPath = joinPath(cwd, hostPath.replace(/^(?:\.\/)+/, ""), "/");
    }
  }
  const targetPath = normalizeProjectPathForComparison(resolvedPath);
  const absolute = isAbsolutePath(targetPath) || targetPath.startsWith("~/");
  return (
    // Servers stat what they are asked about, and a network path leaks the
    // Windows user's NTLM credentials to its host before any chip is clicked.
    absolute && !isNetworkPath(hostPath) && !isNetworkPath(targetPath) && targetPath.length <= 512
      ? projectEnvironment.fileMetadata({
          environmentId,
          input: {
            path: targetPath,
            ...(threadRef?.environmentId === environmentId ? { threadId: threadRef.threadId } : {}),
          },
        })
      : null
  );
}

export function useFileMetadata(
  environmentId: EnvironmentId | null | undefined,
  path: string,
  cwd?: string,
) {
  const canRead = useEnvironmentScope(environmentId ?? null, AuthFilesystemReadScope);
  const threadRef = useContext(FileMetadataThreadContext);
  return useEnvironmentQuery(
    environmentId && canRead
      ? getFileMetadataQueryAtom(environmentId, path, cwd, threadRef, true)
      : null,
  ).data;
}
