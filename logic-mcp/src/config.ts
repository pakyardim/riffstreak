/**
 * Per-user settings and data, kept outside the repo so every Mac has its own:
 * ~/Library/Application Support/logic-mcp/{config,guitars,tunings,tones}.json
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.LOGIC_MCP_DATA_DIR ?? join(homedir(), "Library/Application Support/logic-mcp");

export interface Config {
  /** Claude Code CLI used by the app's chat. */
  claudePath: string;
  /** Optional model for the chat (empty = Claude Code's default). */
  model: string;
  /** Where tones are written; Logic lists this folder in the channel strip Setting menu. */
  trackDir: string;
  /** Parça Hazırla: one folder per song (audio, song.json). */
  songsDir: string;
  /** Logic Pro application, for its plug-in settings and factory channel strips. */
  logicApp: string;
  /** Port of the local app. */
  port: number;
  /** Last selections in the app. */
  guitarId: string;
  tuningId: string;
}

function findClaude(): string {
  const candidates = [join(homedir(), ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude", join(homedir(), ".claude/local/claude")];
  for (const c of candidates) if (existsSync(c)) return c;
  try {
    return execFileSync("/bin/zsh", ["-lc", "command -v claude"], { encoding: "utf8" }).trim();
  } catch {
    return "claude";
  }
}

export const DEFAULTS = (): Config => ({
  claudePath: findClaude(),
  model: "",
  trackDir: join(homedir(), "Music/Audio Music Apps/Channel Strip Settings/Track"),
  songsDir: join(homedir(), "Music/Riffstreak"),
  logicApp: "/Applications/Logic Pro.app",
  port: 4848,
  guitarId: "",
  tuningId: "",
});

export function readJsonFile<T>(name: string, fallback: T): T {
  const file = join(DATA_DIR, name);
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(name: string, value: unknown) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(join(DATA_DIR, name), JSON.stringify(value, null, 2) + "\n");
}

export function loadConfig(): Config {
  return { ...DEFAULTS(), ...readJsonFile<Partial<Config>>("config.json", {}) };
}

export function saveConfig(patch: Partial<Config>): Config {
  const next = { ...loadConfig(), ...patch };
  writeJson("config.json", next);
  return next;
}

export const userData = <T>(name: string): T[] => readJsonFile<T[]>(name, []);
