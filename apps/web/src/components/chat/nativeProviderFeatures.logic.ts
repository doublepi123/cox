export interface NativeFeatureSession {
  readonly driver: string;
  readonly providerInstanceId: string;
  readonly capabilities?:
    | {
        readonly subagents?:
          | { readonly supportsNativeSubagentConsole?: boolean | undefined }
          | undefined;
        readonly context?: { readonly supportsNativeHandoff?: boolean | undefined } | undefined;
      }
    | undefined;
}

export function providerSessionSupportsNativeSubagentConsole(
  session:
    | {
        readonly driver: string;
        readonly capabilities?:
          | {
              readonly subagents?:
                | { readonly supportsNativeSubagentConsole?: boolean | undefined }
                | undefined;
            }
          | undefined;
      }
    | null
    | undefined,
): boolean {
  if (session == null) return false;
  const flag = session.capabilities?.subagents?.supportsNativeSubagentConsole;
  return flag === true || (flag === undefined && session.driver === "omo");
}

export function subagentInstanceSupportsNativeConsole(input: {
  readonly driver: string;
  readonly providerInstanceId: string;
  readonly projection:
    | { readonly providerSessions?: ReadonlyArray<NativeFeatureSession> | undefined }
    | null
    | undefined;
}): boolean {
  const sessions = input.projection?.providerSessions;
  if (!Array.isArray(sessions) || sessions.length === 0) return input.driver === "omo";
  const matching = sessions.filter(
    (session) =>
      session.providerInstanceId === input.providerInstanceId && session.driver === input.driver,
  );
  if (matching.length === 0) return input.driver === "omo";
  if (
    matching.some(
      (session) => session.capabilities?.subagents?.supportsNativeSubagentConsole === true,
    )
  )
    return true;
  if (
    matching.some(
      (session) => session.capabilities?.subagents?.supportsNativeSubagentConsole === false,
    )
  )
    return false;
  return input.driver === "omo";
}

export function projectionSupportsNativeSubagentConsole(
  projection:
    | { readonly providerSessions?: ReadonlyArray<NativeFeatureSession> | undefined }
    | null
    | undefined,
  providerInstanceId?: string,
): boolean {
  const sessions = projection?.providerSessions;
  if (!Array.isArray(sessions) || sessions.length === 0) return true;
  if (providerInstanceId !== undefined) {
    const matching = sessions.filter(
      (session) => session.providerInstanceId === providerInstanceId,
    );
    if (
      matching.some(
        (session) => session.capabilities?.subagents?.supportsNativeSubagentConsole === true,
      )
    )
      return true;
    if (
      matching.some(
        (session) => session.capabilities?.subagents?.supportsNativeSubagentConsole === false,
      )
    )
      return false;
  }
  return sessions.every(
    (session) => session.capabilities?.subagents?.supportsNativeSubagentConsole !== false,
  );
}

export function threadSupportsNativeHandoff(
  projection: {
    readonly thread: { readonly activeProviderThreadId: string | null };
    readonly providerThreads: ReadonlyArray<{
      readonly id: string;
      readonly providerSessionId: string | null;
    }>;
    readonly providerSessions: ReadonlyArray<{
      readonly id: string;
      readonly capabilities?:
        | {
            readonly context?: { readonly supportsNativeHandoff?: boolean | undefined } | undefined;
          }
        | undefined;
    }>;
  } | null,
): boolean {
  if (projection === null) return false;
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (providerThread?.providerSessionId == null) return false;
  const session = projection.providerSessions.find(
    (candidate) => candidate.id === providerThread.providerSessionId,
  );
  return session?.capabilities?.context?.supportsNativeHandoff === true;
}
