/**
 * Catalog of Logic's own effect plug-ins, built from the Logic Pro installation:
 * parameter names from each plug-in's CSParameterOrder.plist, value ranges seen across Logic's
 * factory channel strips, factory preset names, and one factory insert to use as the template
 * block when building strips. Cached under ~/Library/Caches/logic-mcp.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { loadConfig } from "./config.js";
import { parse, readParams } from "./cst.js";

export const LOGIC_RESOURCES = join(loadConfig().logicApp, "Contents/Resources");
const SETTINGS_DIRS = [`${LOGIC_RESOURCES}/Plug-In Settings`, "/Library/Application Support/Logic/Plug-In Settings"];
const CACHE = join(homedir(), "Library/Caches/logic-mcp/catalog-v1.json");

/** Short names stored in strips → plug-in names (folder names in Plug-In Settings). */
const ALIAS: Record<string, string> = {
  SmpleDly: "Sample Delay", "St-Delay": "Stereo Delay", "Space D": "Space Designer", Amp: "Amp Designer",
  DirMix: "Direction Mixer", "Delay D": "Delay Designer", PtVerb: "PlatinumVerb", "Dist II": "Distortion II",
  ClipDist: "Clip Distortion", "Single EQ": "Single Band EQ", "Bass Amp": "Bass Amp Designer",
  "Tube EQ": "Vintage Tube EQ", Multipr: "Multipressor", ModDel: "Modulation Delay", Spread: "Stereo Spread",
  "Linear EQ": "Linear Phase EQ", "Console EQ": "Vintage Console EQ", PhaseDist: "Phase Distortion",
  PitchCor: "Pitch Correction", AdLimit: "Adaptive Limiter", "EVOC FB": "EVOC 20 Filterbank",
  ScanVib: "Scanner Vibrato", VocalTrf: "Vocal Transformer", Rotor: "Rotor Cabinet", PShft: "Pitch Shifter",
  Squash: "Squash Compressor", SpecGate: "Spectral Gate", "Tru-Tape": "Tru-Tape Delay", "Beat Break": "Beat Breaker",
  Heavenly: "Heavenly Chorus", TotalTrem: "Total Tremolo", Monster: "Monster Fuzz", PhaseTrp: "Phase Tripper",
  "Graphic EQ": "Vintage Graphic EQ",
};

/** Parameters missing from CSParameterOrder, named from what Logic's UI shows for them. */
const EXTRA_NAMES: Record<string, Record<number, string>> = {
  "Stereo Delay": { 8: "(legacy, unused) High Cut", 9: "(legacy, unused) Low Cut", 22: "Left High Cut", 23: "Left Low Cut", 24: "Right High Cut", 25: "Right Low Cut" },
};

const INSTRUMENTS = new Set([
  "Q-Sampler", "Alchemy", "EXS24", "Retro Synth", "Sampler", "ES2", "Drum Synth", "Sculpture", "S-Alchemy", "Drum Kit",
  "Clav", "Studio Bass", "Vintage B3", "Ultrabeat", "E-Piano", "Piano", "Horns", "ES1", "Church Orga", "Mellotron",
  "Strings", "EFM1", "EVOC TO", "QRS", "EVOC PS", "ES M", "Drum Kits", "Archetype G",
]);

export interface CatalogParam { index: number; name: string | null; min_seen: number; max_seen: number; typical: number }
export interface CatalogPlugin {
  name: string;
  short: string;
  factory_uses: number;
  template: { path: string; nth: number };
  presets: string[];
  params: CatalogParam[];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".cst")) out.push(p);
  }
  return out;
}

function paramNames(plugin: string): Record<number, string> {
  const names: Record<number, string> = {};
  for (const root of SETTINGS_DIRS) {
    const file = `${root}/${plugin}/CSParameterOrder.plist`;
    if (!existsSync(file)) continue;
    const json = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
    for (const entry of json.ControlSurfaceParameterOrder ?? []) {
      const m = /^(\d+) (.*)$/.exec(String(entry));
      if (m) names[Number(m[1])] = m[2].replace(/^!/, "");
    }
    break;
  }
  return { ...names, ...EXTRA_NAMES[plugin] };
}

function presets(plugin: string): string[] {
  const names = new Set<string>();
  for (const root of SETTINGS_DIRS) {
    const dir = `${root}/${plugin}`;
    if (!existsSync(dir)) continue;
    const visit = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) visit(p);
        else if (e.name.endsWith(".pst") && !e.name.startsWith("#")) names.add(relative(dir, p).slice(0, -4));
      }
    };
    visit(dir);
  }
  return [...names].sort();
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function build(): CatalogPlugin[] {
  type Acc = { short: string; uses: number; template?: { path: string; nth: number; size: number; count: number }; values: number[][] };
  const acc = new Map<string, Acc>();
  for (const sub of ["Audio", "Aux", "Instrument"]) {
    for (const file of walk(`${LOGIC_RESOURCES}/Patches/${sub}`)) {
      let chunks;
      try { chunks = parse(readFileSync(file)); } catch { continue; }
      const seen = new Map<string, number>();
      for (const c of chunks) {
        if (c.kind !== 1 || c.tag !== "UCuA" || INSTRUMENTS.has(c.name)) continue;
        const nth = seen.get(c.name) ?? 0;
        seen.set(c.name, nth + 1);
        let values: number[];
        try { values = readParams(c.bytes); } catch { continue; }
        const a = acc.get(c.name) ?? { short: c.name, uses: 0, values: [] };
        a.uses++;
        const size = c.bytes.length;
        if (!a.template || size < a.template.size) a.template = { path: relative(LOGIC_RESOURCES, file), nth, size, count: values.length };
        values.forEach((v, i) => (a.values[i] ??= []).push(v));
        acc.set(c.name, a);
      }
    }
  }
  return [...acc.values()]
    .filter((a) => a.template)
    .sort((a, b) => b.uses - a.uses)
    .map((a) => {
      const name = ALIAS[a.short] ?? a.short;
      const names = paramNames(name);
      return {
        name,
        short: a.short,
        factory_uses: a.uses,
        template: { path: a.template!.path, nth: a.template!.nth },
        presets: presets(name),
        params: Array.from({ length: a.template!.count }, (_, i) => {
          const vs = a.values[i] ?? [0];
          return { index: i, name: names[i] ?? null, min_seen: Math.min(...vs), max_seen: Math.max(...vs), typical: median(vs) };
        }),
      };
    });
}

let cached: CatalogPlugin[] | undefined;

export function catalog(): CatalogPlugin[] {
  if (cached) return cached;
  const logicTime = statSync(`${LOGIC_RESOURCES}/Patches`).mtimeMs;
  if (existsSync(CACHE) && statSync(CACHE).mtimeMs > logicTime) {
    cached = JSON.parse(readFileSync(CACHE, "utf8")) as CatalogPlugin[];
    return cached;
  }
  cached = build();
  mkdirSync(join(CACHE, ".."), { recursive: true });
  writeFileSync(CACHE, JSON.stringify(cached));
  return cached;
}

export function findPlugin(name: string): CatalogPlugin {
  const n = name.trim().toLowerCase();
  const hit = catalog().find((p) => p.name.toLowerCase() === n || p.short.toLowerCase() === n);
  if (!hit) throw new Error(`Unknown Logic plug-in "${name}". Use list_plugins to see what is available.`);
  return hit;
}

/** Resolve a parameter given by name (case-insensitive) or index. */
export function paramIndex(plugin: CatalogPlugin, key: string): number {
  if (/^\d+$/.test(key)) return Number(key);
  const k = key.trim().toLowerCase();
  const hit = plugin.params.find((p) => p.name?.toLowerCase() === k);
  if (!hit) throw new Error(`"${plugin.name}" has no parameter "${key}". Use describe_plugin to list them.`);
  return hit.index;
}
