export interface InstalledClient {
  readonly channel: "android" | "testflight" | "sideload" | "unknown";
  readonly version: string;
  readonly build: string;
}

export interface ClientRelease {
  readonly version: string;
  readonly build: string;
  readonly notes: { readonly en: string; readonly "zh-CN": string };
}

export interface UpdateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface UpdateCheckOptions {
  readonly installed: InstalledClient;
  readonly fetchManifest: () => Promise<unknown>;
  readonly storage: UpdateStorage;
  readonly now: number;
  readonly manual?: boolean;
}

export interface UpdateCheckResult {
  readonly release: ClientRelease | null;
  readonly checked: boolean;
  readonly error?: boolean;
}

const CHECK_KEY = "cox.mobile.client-update.check";
const FAILURE_KEY = "cox.mobile.client-update.failure";
const SNOOZE_KEY = "cox.mobile.client-update.snoozes";
const SUCCESS_TTL = 24 * 60 * 60 * 1000;
const FAILURE_BACKOFF = 60 * 60 * 1000;
const SNOOZE_TTL = 7 * 24 * 60 * 60 * 1000;

function numeric(value: unknown): number[] | null {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)*$/.test(value)) return null;
  return value.split(".").map(Number);
}

function compareNumeric(left: string, right: string): number | null {
  const a = numeric(left);
  const b = numeric(right);
  if (!a || !b) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

function installedKey(installed: InstalledClient): string {
  return `${installed.channel}:${installed.version}:${installed.build}`;
}

function validRelease(value: unknown): ClientRelease | null {
  if (!value || typeof value !== "object") return null;
  const release = value as Partial<ClientRelease>;
  if (
    typeof release.version !== "string" ||
    !numeric(release.version) ||
    typeof release.build !== "string" ||
    !numeric(release.build) ||
    !release.notes ||
    typeof release.notes.en !== "string" ||
    typeof release.notes["zh-CN"] !== "string"
  ) {
    return null;
  }
  return { version: release.version, build: release.build, notes: release.notes };
}

function parseManifest(
  value: unknown,
  installed: InstalledClient,
): { readonly valid: boolean; readonly release: ClientRelease | null } {
  if (!value || typeof value !== "object" || (value as { schema?: unknown }).schema !== 1) {
    return { valid: false, release: null };
  }
  const channels = (value as { channels?: unknown }).channels;
  if (!channels || typeof channels !== "object") return { valid: false, release: null };
  const channel = (channels as Record<string, unknown>)[installed.channel];
  if (channel === undefined) return { valid: true, release: null };
  const release = validRelease(channel);
  if (!release) return { valid: false, release: null };
  const versionOrder = compareNumeric(release.version, installed.version);
  const buildOrder = compareNumeric(release.build, installed.build);
  return {
    valid: versionOrder !== null && buildOrder !== null,
    release:
      versionOrder !== null &&
      buildOrder !== null &&
      (versionOrder > 0 || (versionOrder === 0 && buildOrder > 0))
        ? release
        : null,
  };
}

function cachedRelease(
  storage: UpdateStorage,
  installed: InstalledClient,
  now: number,
): ClientRelease | null | undefined {
  try {
    const value = JSON.parse(storage.getItem(CHECK_KEY) ?? "null") as {
      installed?: string;
      at?: number;
      release?: unknown;
    } | null;
    if (
      value?.installed !== installedKey(installed) ||
      typeof value.at !== "number" ||
      now - value.at >= SUCCESS_TTL ||
      now < value.at ||
      !("release" in value)
    ) {
      return undefined;
    }
    return value.release === null ? null : (validRelease(value.release) ?? undefined);
  } catch {
    return undefined;
  }
}

function isSnoozed(storage: UpdateStorage, release: ClientRelease, now: number): boolean {
  try {
    const snoozes = JSON.parse(storage.getItem(SNOOZE_KEY) ?? "{}") as Record<string, number>;
    const key = `${release.version}:${release.build}`;
    return typeof snoozes[key] === "number" && now < snoozes[key];
  } catch {
    return false;
  }
}

export function snoozeClientRelease(
  storage: UpdateStorage,
  release: ClientRelease,
  now: number,
): void {
  let snoozes: Record<string, number> = {};
  try {
    snoozes = JSON.parse(storage.getItem(SNOOZE_KEY) ?? "{}") as Record<string, number>;
  } catch {
    snoozes = {};
  }
  const key = `${release.version}:${release.build}`;
  storage.setItem(SNOOZE_KEY, JSON.stringify({ ...snoozes, [key]: now + SNOOZE_TTL }));
}

export async function checkClientUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
  const { installed, storage, now, manual = false } = options;
  if (installed.channel === "unknown") return { release: null, checked: false };
  if (!manual) {
    const cached = cachedRelease(storage, installed, now);
    if (cached !== undefined) {
      return {
        release: cached && isSnoozed(storage, cached, now) ? null : cached,
        checked: false,
      };
    }
    try {
      const failureAt = Number(storage.getItem(FAILURE_KEY));
      if (Number.isFinite(failureAt) && failureAt > 0 && now - failureAt < FAILURE_BACKOFF) {
        return { release: null, checked: false };
      }
    } catch {}
  }
  try {
    const value = await options.fetchManifest();
    const result = parseManifest(value, installed);
    if (!result.valid) throw new Error("Invalid client release manifest.");
    storage.setItem(
      CHECK_KEY,
      JSON.stringify({ installed: installedKey(installed), at: now, release: result.release }),
    );
    storage.setItem(FAILURE_KEY, "");
    return {
      release:
        manual || !result.release || !isSnoozed(storage, result.release, now)
          ? result.release
          : null,
      checked: true,
    };
  } catch {
    try {
      storage.setItem(FAILURE_KEY, String(now));
    } catch {}
    return { release: null, checked: true, error: true };
  }
}
