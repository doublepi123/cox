const SCP_SSH_REMOTE_PATTERN = /^[^-@/\\:\s][^/\\:\s]*@[^@:/\\\s]+:/;
const USERLESS_SCP_SSH_REMOTE_PATTERN =
  /^([^@:/\\\s-][^@:/\\\s]+):(?!:)\/?(?:[^/\s]| )+(?:\/+(?:[^/\s]| )+)*\/*$/u;

export function userlessScpRemoteHost(remoteUrl: string): string | null {
  return USERLESS_SCP_SSH_REMOTE_PATTERN.exec(remoteUrl.trim())?.[1] ?? null;
}

export function isSshRemoteUrl(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim();
  return (
    SCP_SSH_REMOTE_PATTERN.test(trimmed) ||
    userlessScpRemoteHost(trimmed) !== null ||
    trimmed.toLowerCase().startsWith("ssh://")
  );
}
