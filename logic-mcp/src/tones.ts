/**
 * Notes kept for every tone: how to set the guitar (pickup, volume, tone, tips), the chain and
 * tunings, and Claude's full reply. Stored in DATA_DIR/tones.json, keyed by the .cst file name,
 * so the app can show them after the chat is gone.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { loadConfig, readJsonFile, writeJson } from "./config.js";

export interface GuitarSettings {
  /** e.g. "köprü", "köprü + boyun", "boyun". */
  pickup?: string;
  /** Knob positions as said, e.g. "10", "7–8". */
  volume?: string;
  tone?: string;
  /** Playing tips and per-part changes. */
  tips?: string;
}

export interface ToneNotes {
  file: string;
  song?: string;
  artist?: string;
  section?: string;
  guitar?: string;
  guitar_tuning?: string;
  song_tuning?: string;
  transpose?: number;
  chain?: string[];
  settings?: GuitarSettings;
  /** Claude's whole answer in the chat that built the tone. */
  reply?: string;
  created?: string;
  updated?: string;
  source?: "build_tone" | "chat" | "import" | "manual";
}

const FILE = "tones.json";
type Store = Record<string, ToneNotes>;

const read = (): Store => readJsonFile<Store>(FILE, {});

const keyOf = (pathOrName: string) => {
  const b = basename(pathOrName);
  return b.endsWith(".cst") ? b : `${b}.cst`;
};

export function getNotes(pathOrName: string): ToneNotes | undefined {
  return read()[keyOf(pathOrName)];
}

/** Merge a patch into a tone's notes; empty fields in the patch never erase existing ones. */
export function saveNotes(pathOrName: string, patch: Partial<ToneNotes>): ToneNotes {
  const store = read();
  const file = keyOf(pathOrName);
  const prev = store[file];
  const clean = <T extends object>(o: T | undefined) =>
    Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "")) as Partial<T>;
  const now = new Date().toISOString();
  const next: ToneNotes = {
    ...prev,
    ...clean(patch),
    settings: patch.settings || prev?.settings ? { ...prev?.settings, ...clean(patch.settings) } : undefined,
    file,
    created: prev?.created ?? patch.created ?? now,
    updated: now,
  };
  store[file] = next;
  writeJson(FILE, store);
  return next;
}

/** Manual edit from the app: replaces the settings as given (so a field can be cleared). */
export function replaceSettings(pathOrName: string, settings: GuitarSettings): ToneNotes {
  const store = read();
  const file = keyOf(pathOrName);
  const now = new Date().toISOString();
  store[file] = { ...store[file], file, settings, created: store[file]?.created ?? now, updated: now, source: store[file]?.source ?? "manual" };
  writeJson(FILE, store);
  return store[file];
}

export interface ToneListItem extends ToneNotes {
  exists: boolean;
  modified?: string;
}

/** Every .cst in the tone folder with its notes (plus notes whose file is gone). */
export function listTones(dir = loadConfig().trackDir): ToneListItem[] {
  const store = read();
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".cst")) : [];
  const items: ToneListItem[] = files.map((f) => {
    let modified: string | undefined;
    try {
      modified = statSync(join(dir, f)).mtime.toISOString();
    } catch {
      /* ignore */
    }
    return { ...(store[f] ?? { file: f }), file: f, exists: true, modified };
  });
  const seen = new Set(files);
  for (const n of Object.values(store)) if (!seen.has(n.file)) items.push({ ...n, exists: false });
  // Files on disk first, newest first; notes of removed files at the end.
  return items.sort((a, b) => Number(b.exists) - Number(a.exists) || (b.modified ?? b.created ?? "").localeCompare(a.modified ?? a.created ?? ""));
}

/**
 * The "Gitar ayarı" part of a reply, split into fields when it follows the usual
 * "Manyetik: köprü · Volume 10 · Tone 6–7. tips…" form.
 */
export function extractSettings(reply: string, hint?: string): GuitarSettings | undefined {
  const text = reply.replace(/\*\*/g, "");
  const m = /Gitar ayar[ıi]\s*:?\s*([\s\S]*?)(?=\n\s*\n(?:[A-ZÇĞİÖŞÜ][^\n]{0,40}:|Kaynaklar|İstersen|Istersen)|\n\s*Kaynaklar|$)/i.exec(text);
  let block = m?.[1]?.trim();
  if (!block) {
    const line = /(Manyetik\s*:?[^\n]*(?:Volume|Tone)[^\n]*)/i.exec(text);
    if (!line) return undefined;
    block = line[1].trim();
  }
  // One answer for several tones ("- Gitar 1 (melodi): Manyetik: …"): keep the item for this tone.
  const items = block.split(/\n\s*[-•*]\s+/).map((x) => x.replace(/^[-•*]\s+/, "").trim()).filter((x) => /Manyetik|Volume/i.test(x));
  if (items.length > 1 && hint) {
    const words = new Set(hint.toLowerCase().replace(/\.cst$/, "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0));
    const score = (x: string) => x.split(":")[0].toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => words.has(w)).length;
    const best = items.reduce((a, b) => (score(b) > score(a) ? b : a));
    if (score(best) > 0) block = best.replace(/^[^:]*?\)?\s*:\s*(?=Manyetik|Volume)/i, "");
  }
  const s: GuitarSettings = {};
  const knob = (name: string) => new RegExp(`\\b${name}\\s*:?\\s*(?:'?[uü]?\\s*)?(\\d+(?:[.,]5)?(?:\\s*(?:[–-]|ile)\\s*\\d+(?:[.,]5)?)?(?:\\s*arası)?)`, "i").exec(block!);
  const pickup = /Manyetik\s*:?\s*([^·•,\n.]+)/i.exec(block);
  const volume = knob("Volume");
  const tone = knob("Tone");
  if (pickup) s.pickup = pickup[1].trim().replace(/\s+(manyetiği|manyetik)$/i, "");
  if (volume) s.volume = volume[1].replace(/\s+/g, " ").trim();
  if (tone) s.tone = tone[1].replace(/\s+/g, " ").trim();
  // Tips: what follows the knob settings.
  const hits = [pickup, volume, tone].filter((x): x is RegExpExecArray => !!x);
  const after = Math.max(0, ...hits.map((h) => h.index + h[0].length));
  const rest = block.slice(after).replace(/^[\s.,·•—–-]+/, "").trim();
  if (rest) s.tips = rest;
  if (!hits.length) s.tips = block;
  return s;
}

/** Within one chat turn, a tone with no answer after it shares the next tone's answer. */
function shareReplies(turn: { texts: string[] }[]) {
  for (let i = turn.length - 2; i >= 0; i--) if (!turn[i].texts.length) turn[i].texts = turn[i + 1].texts;
}

/** Claude Code keeps each chat as a .jsonl in ~/.claude/projects/<cwd>; the app's chats run in the logic-mcp folder. */
function transcriptDirs(): string[] {
  const root = join(homedir(), ".claude/projects");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((d) => d.endsWith("logic-mcp"))
    .map((d) => join(root, d));
}

const toText = (raw: unknown) => (Array.isArray(raw) ? raw.map((x: any) => x?.text ?? "").join("") : String(raw ?? ""));

/**
 * Fill in notes for tones built in earlier chats (before notes were saved): finds every
 * build_tone call and the answer Claude gave after it. Never overwrites settings already saved.
 */
export function importFromTranscripts(): { scanned: number; found: number; updated: string[] } {
  const found = new Map<string, { input: any; result: any; texts: string[]; time?: string }>();
  let scanned = 0;
  for (const dir of transcriptDirs()) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".jsonl"))) {
      scanned++;
      const pending = new Map<string, any>();
      let last: { input: any; result: any; texts: string[]; time?: string } | undefined;
      let turn: { texts: string[] }[] = [];
      const endTurn = () => {
        shareReplies(turn);
        turn = [];
        last = undefined;
      };
      for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
        if (!line.includes('"type"')) continue;
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        const content = m.message?.content;
        if (m.type === "assistant" && Array.isArray(content)) {
          for (const c of content) {
            if (c.type === "tool_use" && String(c.name).endsWith("build_tone")) pending.set(c.id, c.input);
            if (c.type === "text" && last) last.texts.push(c.text);
          }
        }
        if (m.type === "user") {
          if (typeof content === "string") {
            endTurn();
            continue;
          }
          for (const c of content ?? []) {
            if (c.type === "tool_result" && pending.has(c.tool_use_id)) {
              let r: any;
              try {
                r = JSON.parse(toText(c.content));
              } catch {
                continue;
              }
              if (!r?.path) continue;
              last = { input: pending.get(c.tool_use_id), result: r, texts: [], time: m.timestamp };
              turn.push(last);
              // Later builds of the same file win (they are the file on disk).
              const key = keyOf(r.path);
              const prev = found.get(key);
              if (!prev || (prev.time ?? "") <= (m.timestamp ?? "")) found.set(key, last);
            } else if (c.type === "text") endTurn();
          }
        }
      }
      endTurn();
    }
  }
  const updated: string[] = [];
  for (const [file, hit] of found) {
    const reply = hit.texts.join("\n\n").trim();
    const prev = getNotes(file);
    const settings = hit.input?.guitar_settings ?? (reply ? extractSettings(reply, file) : undefined);
    if (prev?.settings && prev.reply) continue;
    saveNotes(file, {
      ...fromBuild(hit.input, hit.result),
      settings: prev?.settings ? undefined : settings,
      reply: prev?.reply ? undefined : reply || undefined,
      created: hit.time,
      source: prev?.source ?? "import",
    });
    updated.push(file);
  }
  return { scanned, found: found.size, updated };
}

const tuningText = (t: any): string | undefined =>
  !t ? undefined : typeof t === "string" ? t : `${t.drop ? "Drop " : ""}${t.lowest}${t.strings ? ` (${t.strings} tel)` : ""}`;

export { shareReplies };

/** Notes fields that follow from a build_tone call and its result. */
export function fromBuild(input: any, result: any): Partial<ToneNotes> {
  return {
    song: input?.song,
    artist: input?.artist,
    section: input?.section,
    guitar: result?.guitar,
    guitar_tuning: tuningText(result?.guitar_tuning),
    song_tuning: tuningText(input?.song_tuning),
    transpose: result?.transpose,
    chain: result?.chain,
  };
}
