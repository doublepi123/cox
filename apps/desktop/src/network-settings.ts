import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type NetworkConfig = {
  readonly host: "127.0.0.1" | "0.0.0.0";
  readonly port: number | null;
  readonly password: string | null;
};

interface Vault {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

function hasFields(value: unknown, fields: string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function endpoint(value: Record<string, unknown>): Pick<NetworkConfig, "host" | "port"> {
  const { host, port } = value;
  if (host !== "127.0.0.1" && host !== "0.0.0.0") throw new Error("Invalid network host.");
  if (
    port !== null &&
    (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
  )
    throw new Error("Invalid network port.");
  return { host, port };
}

function validate(config: NetworkConfig): NetworkConfig {
  const { host, password } = config;
  if (password === null) {
    if (host === "0.0.0.0") throw new Error("Listening on all interfaces requires a password.");
  } else if (
    typeof password !== "string" ||
    password.length < 8 ||
    password !== password.trim() ||
    password.includes("\0")
  ) {
    throw new Error("A valid password of at least 8 characters is required.");
  }
  return config;
}

export class NetworkSettings {
  private readonly file: string;
  private readonly vault: Vault;

  constructor(path: string, vault: Vault) {
    this.file = path;
    this.vault = vault;
  }

  snapshot() {
    const { host, port, encryptedPassword } = this.readStored();
    return { host, port, hasPassword: encryptedPassword !== null };
  }

  read(): NetworkConfig {
    const { host, port, encryptedPassword } = this.readStored();
    if (encryptedPassword === null) return { host, port, password: null };
    const password = this.withVault(() => this.vault.decryptString(encryptedPassword));
    if (typeof password !== "string") throw new Error("Invalid stored password.");
    return validate({ host, port, password });
  }

  private readStored(): Pick<NetworkConfig, "host" | "port"> & {
    encryptedPassword: Buffer | null;
  } {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return { host: "127.0.0.1", port: null, encryptedPassword: null };
      throw new Error("Cannot read network settings.", { cause: error });
    }
    let stored: unknown;
    try {
      stored = JSON.parse(text);
    } catch {
      throw new Error("Invalid network settings.");
    }
    if (
      !hasFields(stored, ["version", "host", "port", "encryptedPassword"]) ||
      stored.version !== 1
    )
      throw new Error("Invalid network settings.");
    const address = endpoint(stored);
    const encrypted = stored.encryptedPassword;
    if (encrypted === null) {
      validate({ ...address, password: null });
      return { ...address, encryptedPassword: null };
    }
    if (typeof encrypted !== "string" || !encrypted) throw new Error("Invalid stored password.");
    const bytes = Buffer.from(encrypted, "base64");
    if (bytes.toString("base64") !== encrypted) throw new Error("Invalid stored password.");
    return { ...address, encryptedPassword: bytes };
  }

  save(input: unknown): void {
    if (!hasFields(input, ["host", "port", "password"]))
      throw new Error("Invalid network settings.");
    const address = endpoint(input);
    const value = input.password;
    if (value !== null && typeof value !== "string") throw new Error("Invalid password.");
    const password = value === "" ? this.read().password : (value?.trim() ?? null);
    if (value === "" && password === null) throw new Error("No saved password to keep.");
    validate({ ...address, password });
    const encryptedPassword =
      password === null
        ? null
        : this.withVault(() => {
            const bytes = this.vault.encryptString(password);
            if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error("Invalid ciphertext.");
            return bytes.toString("base64");
          });
    const text = JSON.stringify({ version: 1, ...address, encryptedPassword }, null, 2);
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, text, { flag: "wx", mode: 0o600, flush: true });
      renameSync(temporary, this.file);
    } catch {
      try {
        rmSync(temporary, { force: true });
      } catch {}
      throw new Error("Cannot save network settings.");
    }
  }

  private withVault<T>(operation: () => T): T {
    try {
      if (this.vault.isEncryptionAvailable()) return operation();
    } catch {}
    throw new Error("Cannot access secure password storage.");
  }
}
