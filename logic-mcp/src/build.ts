/** Turns a tone description (chain of plug-ins with settings) into a .cst file. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { findPlugin, LOGIC_RESOURCES, paramIndex, type CatalogPlugin } from "./catalog.js";
import { compose, findInsert, HEADER, parse, readParams, writeJuceAttributes, writeParams, type Chunk } from "./cst.js";
import { gojiraAttributes, type ClampNote, type GojiraAmp } from "./gojira.js";

export const TRACK_SETTINGS_DIR = loadConfig().trackDir;
const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "../assets/gojira-strip-template.cst");
const SETTINGS_DIRS = [`${LOGIC_RESOURCES}/Plug-In Settings`, "/Library/Application Support/Logic/Plug-In Settings"];

export const GOJIRA = "Archetype Gojira X";

export interface LogicStage { plugin: string; preset?: string; params?: Record<string, number>; bypass?: boolean }
export interface GojiraStage { plugin: typeof GOJIRA; amp: GojiraAmp; params?: Record<string, number> }
export type Stage = LogicStage | GojiraStage;

export interface BuildResult { path: string; bytes: number; chain: string[]; notes: string[] }

const isGojira = (s: Stage): s is GojiraStage => s.plugin.toLowerCase().startsWith("archetype");

function presetValues(plugin: string, preset: string): number[] {
  for (const root of SETTINGS_DIRS) {
    const file = `${root}/${plugin}/${preset}.pst`;
    if (existsSync(file)) return readParams(readFileSync(file));
  }
  throw new Error(`"${plugin}" has no factory preset "${preset}". describe_plugin lists them.`);
}

/** Insert header byte holding the plug-in's bypass state (1 = bypassed). */
const BYPASS = HEADER + 0x70;

function setBypass(chunk: Uint8Array, bypassed: boolean): Uint8Array {
  const copy = Uint8Array.from(chunk);
  copy[BYPASS] = bypassed ? 1 : 0;
  return copy;
}

function defaultValues(plugin: string): number[] | undefined {
  for (const root of SETTINGS_DIRS) {
    const file = `${root}/${plugin}/#default.pst`;
    if (existsSync(file)) {
      try { return readParams(readFileSync(file)); } catch { return undefined; }
    }
  }
  return undefined;
}

/**
 * Block for a Logic plug-in: from the user's own strip template when it has one (saved from
 * Logic with known-good settings), else from Logic's factory strips, reset to the plug-in's
 * default setting so nothing of the factory sound leaks in.
 */
function sourceBlock(short: string, template: Chunk[], fallback: { path: string; nth: number }): Uint8Array {
  const own = template.find((c) => c.kind === 1 && c.name === short);
  if (own) return own.bytes;
  const factory = findInsert(parse(readFileSync(join(LOGIC_RESOURCES, fallback.path))), short, fallback.nth).bytes;
  return factory;
}

/** "Peak 2 Gain" → "Peak 2 On/Off": setting any control of a band switches that band on. */
function bandSwitch(plugin: CatalogPlugin, paramName: string): number | undefined {
  const words = paramName.split(" ");
  for (let n = words.length - 1; n > 0; n--) {
    const name = `${words.slice(0, n).join(" ")} On/Off`.toLowerCase();
    const hit = plugin.params.find((p) => p.name?.toLowerCase() === name);
    if (hit) return hit.index;
  }
  return undefined;
}

function logicInsert(stage: LogicStage, template: Chunk[], notes: string[]): Uint8Array {
  const plugin = findPlugin(stage.plugin);
  let chunk = sourceBlock(plugin.short, template, plugin.template);
  const values = new Map<number, number>();
  const own = template.some((c) => c.kind === 1 && c.name === plugin.short);
  const defaults = own ? undefined : defaultValues(plugin.name);
  if (defaults) defaults.slice(0, readParams(chunk).length).forEach((v, i) => values.set(i, v));
  if (stage.preset) {
    const preset = presetValues(plugin.name, stage.preset);
    const current = readParams(chunk);
    if (preset.length !== current.length) notes.push(`${plugin.name}: preset "${stage.preset}" has ${preset.length} values, block has ${current.length}; copied the overlap`);
    preset.slice(0, current.length).forEach((v, i) => values.set(i, v));
  }
  const given = Object.entries(stage.params ?? {}).map(([key, value]) => [paramIndex(plugin, key), value, key] as const);
  for (const [index, , key] of given) {
    const sw = bandSwitch(plugin, plugin.params[index]?.name ?? key);
    if (sw !== undefined && sw !== index && !given.some(([i]) => i === sw)) values.set(sw, 1);
  }
  for (const [index, value] of given) values.set(index, value);
  if (values.size) chunk = writeParams(chunk, values);
  return setBypass(chunk, stage.bypass ?? false);
}

export function buildTone(opts: { name: string; chain: Stage[]; transpose?: number; outDir?: string; overwrite?: boolean }): BuildResult {
  const base = parse(readFileSync(TEMPLATE));
  const gojiraBlock = findInsert(base, "Archetype G").bytes;
  const notes: string[] = [];
  const gojiraStages = opts.chain.filter(isGojira);
  if (gojiraStages.length !== 1) throw new Error("The chain must contain Archetype Gojira X exactly once");

  const blocks = opts.chain.map((stage) => {
    if (!isGojira(stage)) return logicInsert(stage, base, notes);
    const clamps: ClampNote[] = [];
    // Start from a neutral state: the template's effects are off unless the tone asks for them.
    const params: Record<string, number> = {
      transpose: 0, doubler_active: 0, wow_active: 0, oct_active: 0, od_active: 0, drt_active: 0,
      phsr_active: 0, chr_active: 0, dly_active: 0, rev_active: 0, gate_active: 1, eq_active: 1,
      ...stage.params,
    };
    if (opts.transpose !== undefined && stage.params?.transpose === undefined) params.transpose = opts.transpose;
    const attrs = gojiraAttributes(stage.amp, params, clamps);
    clamps.forEach((c) => notes.push(`Gojira X ${c.key}: ${c.given} clamped to ${c.used}`));
    return setBypass(writeJuceAttributes(gojiraBlock, attrs), false);
  });

  const data = compose(base, blocks);
  parse(data); // sanity: the result must walk cleanly
  const dir = opts.outDir ?? TRACK_SETTINGS_DIR;
  mkdirSync(dir, { recursive: true });
  const safe = opts.name.replace(/[/:]/g, "-").trim();
  const path = join(dir, `${safe}.cst`);
  if (existsSync(path) && !opts.overwrite) throw new Error(`"${safe}.cst" already exists; pass overwrite: true to replace it`);
  writeFileSync(path, data);
  return { path, bytes: data.length, chain: opts.chain.map((s) => (isGojira(s) ? `${GOJIRA} (${s.amp})` : findPlugin(s.plugin).name)), notes };
}
