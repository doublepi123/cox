import { type ServerProviderSkill, type ServerProviderSlashCommand } from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";

const OMP_COMPACT_SLASH_COMMAND: ServerProviderSlashCommand = {
  name: "compact",
  description: "Summarize the conversation and reduce context usage",
  input: { hint: "Optional instructions" },
};

export interface OmpDiscoveredCommands {
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
}

function recordField(input: unknown, key: string): unknown {
  return Predicate.isObject(input) ? input[key] : undefined;
}

function recordString(input: unknown, key: string): string | undefined {
  const value = recordField(input, key);
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function recordStringList(input: unknown, key: string): string[] {
  const value = recordField(input, key);
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const normalized = entry.trim();
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    list.push(normalized);
  }
  return list;
}

function recordSubcommands(input: unknown): ReadonlyArray<{
  readonly name: string;
  readonly description?: string;
  readonly usage?: string;
}> {
  const value = recordField(input, "subcommands");
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const name = recordString(entry, "name");
    if (name === undefined) return [];
    const description = recordString(entry, "description");
    const usage = recordString(entry, "usage");
    return [
      {
        name,
        ...(description === undefined ? {} : { description }),
        ...(usage === undefined ? {} : { usage }),
      },
    ];
  });
}

export function withOmpBuiltinSlashCommands(
  commands: ReadonlyArray<ServerProviderSlashCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const compact = commands.find((command) => command.name === "compact");
  const merged: ServerProviderSlashCommand =
    compact === undefined
      ? OMP_COMPACT_SLASH_COMMAND
      : {
          ...OMP_COMPACT_SLASH_COMMAND,
          ...(compact.aliases === undefined ? {} : { aliases: compact.aliases }),
          ...(compact.input === undefined ? {} : { input: compact.input }),
          ...(compact.subcommands === undefined ? {} : { subcommands: compact.subcommands }),
        };
  return [merged, ...commands.filter((command) => command.name !== "compact")];
}

function normalizeOmpSkillScope(scope: string | undefined): string | undefined {
  if (scope === undefined) return undefined;
  const normalized = scope.trim().toLowerCase();
  if (normalized === "global" || normalized === "personal") return "user";
  if (normalized === "workspace" || normalized === "local") return "project";
  return scope;
}

export function parseOmpDiscoveredCommands(data: unknown): OmpDiscoveredCommands {
  const commands = recordField(data, "commands");
  if (!Array.isArray(commands)) return { slashCommands: [], skills: [] };
  const slashCommands: Array<ServerProviderSlashCommand> = [];
  const skills: Array<ServerProviderSkill> = [];
  for (const command of commands) {
    const commandName = recordString(command, "name");
    if (commandName === undefined) continue;
    const description = recordString(command, "description");
    if (recordString(command, "source") === "skill") {
      const name = commandName.startsWith("skill:")
        ? commandName.slice("skill:".length)
        : commandName;
      if (name.length === 0) continue;
      const path = recordString(command, "path") ?? `omp:skill:${name}`;
      const scope = normalizeOmpSkillScope(recordString(command, "location"));
      skills.push({
        name,
        path,
        enabled: true,
        ...(description === undefined ? {} : { description }),
        ...(scope === undefined ? {} : { scope }),
      });
      continue;
    }
    const aliases = recordStringList(command, "aliases");
    const inputHint = recordString(recordField(command, "input"), "hint");
    const subcommands = recordSubcommands(command);
    slashCommands.push({
      name: commandName,
      ...(description === undefined ? {} : { description }),
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(inputHint === undefined ? {} : { input: { hint: inputHint } }),
      ...(subcommands.length > 0 ? { subcommands } : {}),
    });
  }
  return { slashCommands, skills };
}
