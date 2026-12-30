import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { NetworkSettings } from "./network-settings.ts";

const local = { host: "127.0.0.1", port: null, password: null };
const shared = { host: "0.0.0.0", port: 65535, password: "secret42" };
const vault = {
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((value: string) => Buffer.from(value).reverse()),
  decryptString: vi.fn((bytes: Buffer) => bytes.reverse().toString()),
};
let home: string;
let file: string;
let settings: NetworkSettings;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cox-network-"));
  file = join(home, "private", "network.json");
  settings = new NetworkSettings(file, vault);
});

afterEach(() => {
  vi.resetAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe("desktop network settings", () => {
  it("shows only metadata without querying the vault, even when locked", () => {
    const empty = { host: local.host, port: null, hasPassword: false };
    expect(settings.snapshot()).toEqual(empty);
    settings.save(local);
    expect(settings.snapshot()).toEqual(empty);
    expect(vault.isEncryptionAvailable).not.toHaveBeenCalled();
    settings.save(shared);
    vi.clearAllMocks();
    vault.isEncryptionAvailable.mockReturnValue(false);
    expect(new NetworkSettings(file, vault).snapshot()).toEqual({
      host: shared.host,
      port: shared.port,
      hasPassword: true,
    });
    expect(vault.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(vault.decryptString).not.toHaveBeenCalled();
    expect(vault.encryptString).not.toHaveBeenCalled();
    expect(() => settings.read()).toThrow("Cannot access secure password storage.");
  });

  it("defaults only for missing settings, without touching secure storage", () => {
    expect(settings.read()).toEqual(local);
    expect(readdirSync(home)).toEqual([]);
    mkdirSync(file, { recursive: true });
    expect(() => settings.read()).toThrow();
    expect(vault.isEncryptionAvailable).not.toHaveBeenCalled();
  });

  it("privately persists only ciphertext, keeps an existing password and allows disabling", () => {
    settings.save({ ...shared, password: ` ${shared.password} ` });
    expect(vault.encryptString).toHaveBeenCalledWith(shared.password);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(shared.password);
    expect(text).not.toContain(Buffer.from(shared.password).toString("base64"));
    if (process.platform !== "win32") {
      expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(new NetworkSettings(file, vault).read()).toEqual(shared);
    settings.save({ ...local, port: 1, password: "" });
    expect(settings.read()).toEqual({ ...local, port: 1, password: shared.password });
    settings.save(local);
    expect(settings.read()).toEqual(local);
  });

  it("rejects malformed inputs and never silently disables authentication", () => {
    expect(() => settings.save({ ...local, password: "" })).toThrow();
    settings.save(shared);
    for (const input of [
      null,
      [],
      { host: local.host, port: null },
      { ...local, extra: true },
      { ...local, host: "localhost" },
      { ...shared, password: null },
      ...[0, -1, 65536, 1.5, NaN, "80", undefined].map((port) => ({ ...local, port })),
      ...[false, 42, " 1234567 ", "        ", "secret42\0"].map((password) => ({
        ...local,
        password,
      })),
    ]) {
      expect(() => settings.save(input)).toThrow();
    }
    expect(settings.read()).toEqual(shared);
  });

  it("rejects corrupt records but allows explicit replacement", () => {
    settings.save(local);
    const stored = { version: 1, host: local.host, port: null, encryptedPassword: null };
    for (const record of [
      null,
      local,
      { ...stored, version: 2 },
      { ...stored, port: 0 },
      { ...stored, host: shared.host },
      { ...stored, encryptedPassword: "invalid!" },
      { ...stored, encryptedPassword: "YQ==" },
    ]) {
      writeFileSync(file, JSON.stringify(record));
      expect(() => settings.read()).toThrow();
    }
    writeFileSync(file, shared.password);
    expect(() => settings.read()).toThrow(/^Invalid network settings\.$/);
    expect(() => settings.save({ ...shared, password: "" })).toThrow();
    settings.save(shared);
    expect(settings.read()).toEqual(shared);
  });

  it("fails closed when locked, but allows a local reset without the vault", () => {
    settings.save(shared);
    vault.isEncryptionAvailable.mockReturnValue(false);
    expect(() => settings.read()).toThrow();
    expect(() => settings.save({ ...local, password: "" })).toThrow();
    expect(() => settings.save(shared)).toThrow();
    expect(vault.decryptString).not.toHaveBeenCalled();
    settings.save(local);
    expect(settings.read()).toEqual(local);
  });

  it("redacts vault failures and replaces an undecryptable password", () => {
    settings.save(shared);
    const original = readFileSync(file, "utf8");
    const fail = () => {
      throw new Error(shared.password);
    };
    vault.encryptString.mockImplementationOnce(fail);
    expect(() => settings.save(shared)).toThrow(/^Cannot access secure password storage\.$/);
    expect(readFileSync(file, "utf8")).toBe(original);
    vault.decryptString.mockImplementation(fail);
    expect(() => settings.read()).toThrow(/^Cannot access secure password storage\.$/);
    settings.save({ ...shared, password: "new-secret" });
    vault.decryptString.mockReset();
    expect(settings.read().password).toBe("new-secret");
  });

  it("preserves the original and removes the temporary file if replacement fails", () => {
    mkdirSync(file, { recursive: true });
    expect(() => settings.save(shared)).toThrow();
    expect(readdirSync(dirname(file))).toEqual(["network.json"]);
    expect(statSync(file).isDirectory()).toBe(true);
  });
});
