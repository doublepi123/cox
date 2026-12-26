import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  newRemoteProfileId,
  normalizeRemoteOrigin,
  remoteProfileId,
  type RemoteServerInspection,
} from "./remote.ts";

export interface RemoteConnectionProfile extends RemoteServerInspection {
  readonly id: string;
  readonly name: string;
}

export type DesktopConnectionTarget =
  | { readonly kind: "local" }
  | { readonly kind: "remote"; readonly profileId: string }
  | null;

export interface DesktopConnectionSnapshot {
  readonly active: DesktopConnectionTarget;
  readonly profiles: ReadonlyArray<RemoteConnectionProfile>;
  readonly openInNewWindow: boolean;
}

interface StoredConnections extends DesktopConnectionSnapshot {
  readonly version: 1;
  readonly lastOpenedProfileId?: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function string(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Invalid connection settings.");
  return value.trim();
}

function decodeProfile(value: unknown): RemoteConnectionProfile {
  if (!isRecord(value)) throw new Error("Invalid connection settings.");
  return {
    id: remoteProfileId(string(value.id)),
    name: string(value.name),
    origin: normalizeRemoteOrigin(string(value.origin)),
    environmentId: string(value.environmentId),
    label: string(value.label),
    serverVersion: string(value.serverVersion),
  };
}

function decodeTarget(value: unknown, profiles: ReadonlyArray<RemoteConnectionProfile>) {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error("Invalid connection settings.");
  if (value.kind === "local") return { kind: "local" } as const;
  if (value.kind !== "remote") throw new Error("Invalid connection settings.");
  const profileId = remoteProfileId(string(value.profileId));
  if (!profiles.some((profile) => profile.id === profileId))
    throw new Error("Invalid active connection settings.");
  return { kind: "remote", profileId } as const;
}

function decodeLastOpenedProfileId(
  value: unknown,
  profiles: ReadonlyArray<RemoteConnectionProfile>,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const profileId = value.toLowerCase();
  return profiles.some((profile) => profile.id === profileId) ? profileId : undefined;
}

export class DesktopConnectionStore {
  private readonly file: string;
  private state: StoredConnections;

  constructor(home: string, initialActive: DesktopConnectionTarget = { kind: "local" }) {
    this.file = join(home, "connections.json");
    if (!existsSync(this.file)) {
      this.state = { version: 1, active: initialActive, profiles: [], openInNewWindow: true };
      return;
    }
    const value: unknown = JSON.parse(readFileSync(this.file, "utf8"));
    if (
      !isRecord(value) ||
      value.version !== 1 ||
      !Array.isArray(value.profiles) ||
      (value.openInNewWindow !== undefined && typeof value.openInNewWindow !== "boolean")
    )
      throw new Error("Invalid connection settings.");
    const profiles = value.profiles.map(decodeProfile);
    if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length)
      throw new Error("Invalid duplicate connection settings.");
    const lastOpenedProfileId = decodeLastOpenedProfileId(value.lastOpenedProfileId, profiles);
    this.state = {
      version: 1,
      active: decodeTarget(value.active, profiles),
      profiles,
      openInNewWindow: value.openInNewWindow ?? true,
      ...(lastOpenedProfileId ? { lastOpenedProfileId } : {}),
    };
  }

  snapshot(): DesktopConnectionSnapshot {
    return structuredClone({
      active: this.state.active,
      profiles: this.state.profiles,
      openInNewWindow: this.state.openInNewWindow,
    });
  }

  startupTarget(): DesktopConnectionTarget {
    if (this.state.lastOpenedProfileId)
      return { kind: "remote", profileId: this.state.lastOpenedProfileId };
    return structuredClone(this.state.active);
  }

  rememberOpenedRemote(id: string): void {
    const profileId = remoteProfileId(id);
    if (!this.profile(profileId)) throw new Error("Unknown remote server.");
    const primary =
      this.state.active?.kind === "remote" && this.state.active.profileId === profileId
        ? undefined
        : profileId;
    if (this.state.lastOpenedProfileId === primary) return;
    this.update({ ...this.state, lastOpenedProfileId: primary });
  }

  disconnectRemote(id: string): void {
    const profileId = remoteProfileId(id);
    const clearActive =
      this.state.active?.kind === "remote" && this.state.active.profileId === profileId;
    const clearOverride = this.state.lastOpenedProfileId === profileId;
    if (!clearActive && !clearOverride) return;
    this.update({
      ...this.state,
      active: clearActive ? null : this.state.active,
      lastOpenedProfileId: clearOverride ? undefined : this.state.lastOpenedProfileId,
    });
  }

  setOpenInNewWindow(openInNewWindow: boolean): void {
    if (this.state.openInNewWindow === openInNewWindow) return;
    this.update({ ...this.state, openInNewWindow });
  }

  profile(id: string): RemoteConnectionProfile | undefined {
    const normalized = remoteProfileId(id);
    return this.state.profiles.find((profile) => profile.id === normalized);
  }

  saveRemote(
    inspection: RemoteServerInspection,
    input: { readonly id?: string; readonly name?: string },
  ): RemoteConnectionProfile {
    const existing = input.id
      ? this.profile(input.id)
      : this.state.profiles.find((profile) => profile.origin === inspection.origin);
    const normalizedOrigin = normalizeRemoteOrigin(inspection.origin);
    if (existing && existing.environmentId !== inspection.environmentId)
      throw new Error(
        "The server identity changed. Forget this server and add it again only if this was expected.",
      );
    const profile: RemoteConnectionProfile = {
      id: existing?.id ?? (input.id ? remoteProfileId(input.id) : newRemoteProfileId()),
      name: input.name?.trim() || existing?.name || inspection.label,
      ...inspection,
      origin: normalizedOrigin,
    };
    this.update({
      ...this.state,
      profiles: existing
        ? this.state.profiles.map((candidate) =>
            candidate.id === existing.id ? profile : candidate,
          )
        : [...this.state.profiles, profile],
    });
    return profile;
  }

  setActive(active: DesktopConnectionTarget): void {
    if (active?.kind === "remote" && !this.profile(active.profileId))
      throw new Error("Unknown remote server.");
    this.update({ ...this.state, active, lastOpenedProfileId: undefined });
  }

  remove(id: string): void {
    const profileId = remoteProfileId(id);
    this.update({
      ...this.state,
      active:
        this.state.active?.kind === "remote" && this.state.active.profileId === profileId
          ? null
          : this.state.active,
      lastOpenedProfileId:
        this.state.lastOpenedProfileId === profileId ? undefined : this.state.lastOpenedProfileId,
      profiles: this.state.profiles.filter((profile) => profile.id !== profileId),
    });
  }

  private update(next: StoredConnections): void {
    const previous = this.state;
    this.state = next;
    try {
      this.persist();
    } catch (error) {
      this.state = previous;
      throw error;
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(this.state, null, 2), { mode: 0o600, flush: true });
      renameSync(temporary, this.file);
    } catch (error) {
      try {
        rmSync(temporary, { force: true });
      } catch {}
      throw error;
    }
  }
}
