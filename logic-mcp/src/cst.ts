/**
 * Logic Pro channel strip settings (.cst).
 *
 * A .cst is a flat list of chunks. Each chunk is a 36-byte header (tag `OCuA` or `UCuA`, the
 * chunk index as u16 at byte 18, the payload size as u32 at byte 28) followed by its payload.
 * The first and last chunks are `OCuA` (the strip itself and an end marker). In between:
 *  - kind 1 (u16 at payload byte 4): one insert plug-in, slot number at payload byte 6. Logic's
 *    own plug-ins embed their full `.pst` state (tag `GAMETSPP`, length u32 at payload byte 0x98);
 *    Audio Units embed a plist with their state.
 *  - kind 5: the setting's name; kind 7: global archives (Smart Controls, track settings).
 *
 * Inserts can be lifted from any strip (Logic's factory patches included), re-slotted and
 * chained in any order: verified by loading the results in Logic Pro 11.2.2.
 */

export const HEADER = 36;

export interface Chunk {
  tag: string;
  index: number;
  kind: number | null;
  slot: number | null;
  /** Short plug-in name stored in insert chunks (e.g. "PtVerb", "Archetype G"). */
  name: string;
  bytes: Uint8Array;
}

const latin1 = (b: Uint8Array) => Buffer.from(b).toString("latin1");

export function parse(data: Uint8Array): Chunk[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const chunks: Chunk[] = [];
  let o = 0;
  while (o + HEADER <= data.length) {
    const size = view.getUint32(o + 28, true);
    const bytes = data.subarray(o, o + HEADER + size);
    const kind = size >= 8 ? view.getUint16(o + HEADER + 4, true) : null;
    const slot = size >= 8 ? view.getUint16(o + HEADER + 6, true) : null;
    const name = kind === 1 ? latin1(bytes.subarray(HEADER + 0x78, HEADER + 0x78 + 32)).split("\0")[0] : "";
    chunks.push({ tag: latin1(bytes.subarray(0, 4)), index: view.getUint16(o + 18, true), kind, slot, name, bytes });
    o += HEADER + size;
  }
  if (o !== data.length) throw new Error("Not a channel strip setting: chunk sizes do not add up");
  if (chunks[0]?.tag !== "OCuA") throw new Error("Not a channel strip setting: missing OCuA header");
  return chunks;
}

const inserts = (chunks: Chunk[]) => chunks.filter((c) => c.kind === 1 && c.tag === "UCuA");

/** The `nth` insert named `name` in a strip. */
export function findInsert(chunks: Chunk[], name: string, nth = 0): Chunk {
  const hit = inserts(chunks).filter((c) => c.name === name)[nth];
  if (!hit) throw new Error(`No "${name}" insert #${nth + 1} in strip`);
  return hit;
}

function withU16(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  new DataView(copy.buffer).setUint16(offset, value, true);
  return copy;
}

/**
 * Build a strip from `base` (its header, name and global chunks) and the given inserts, in order.
 */
export function compose(base: Chunk[], chain: Uint8Array[]): Uint8Array {
  const head = Uint8Array.from(base[0].bytes);
  const tail = base[base.length - 1].bytes;
  const others = base.slice(1, -1).filter((c) => c.kind !== 1);
  const lastBaseInsert = Math.max(...inserts(base).map((c) => c.index));
  const shift = chain.length + 1 - lastBaseInsert;

  const out: Uint8Array[] = [];
  chain.forEach((bytes, slot) => out.push(withU16(withU16(bytes, HEADER + 6, slot), 18, 2 + slot)));
  const rest = others.map((c) => withU16(c.bytes, 18, c.index + shift));

  const view = new DataView(head.buffer);
  view.setUint16(HEADER + 0x1a, Math.max(...others.map((c) => c.index + shift)) + 1, true);
  view.setUint16(HEADER + 0x1e, chain.length + 1, true);
  return Buffer.concat([head, ...out, ...rest, tail]);
}

// ---------- Logic plug-in state (.pst inside an insert chunk) ----------

const PST_TAG = "GAMETSPP";

function pstOffset(chunk: Uint8Array): number {
  const at = latin1(chunk).indexOf(PST_TAG);
  if (at < 0) throw new Error("Insert has no Logic plug-in state");
  return at - 12;
}

export function readParams(chunk: Uint8Array): number[] {
  const s = pstOffset(chunk);
  const view = new DataView(chunk.buffer, chunk.byteOffset + s);
  const count = view.getUint32(8, true) - 1;
  return Array.from({ length: count }, (_, i) => view.getFloat32(28 + 4 * i, true));
}

export function writeParams(chunk: Uint8Array, values: Map<number, number>): Uint8Array {
  const copy = Uint8Array.from(chunk);
  const s = pstOffset(copy);
  const view = new DataView(copy.buffer, s);
  const count = view.getUint32(8, true) - 1;
  for (const [i, v] of values) {
    if (i < 0 || i >= count) throw new Error(`Parameter index ${i} out of range (0-${count - 1})`);
    view.setFloat32(28 + 4 * i, v, true);
  }
  return copy;
}

// ---------- Archetype (JUCE) state inside an Audio Unit insert ----------

const STATE_KEY = "<key>jucePluginState</key>";
const JUCE_TAG = "VC2!";

/** Read the JUCE XML state (first copy; Logic keeps one per channel side). */
export function readJuceState(chunk: Uint8Array): string {
  const text = latin1(chunk);
  const key = text.indexOf(STATE_KEY);
  if (key < 0) throw new Error("Insert has no JUCE plug-in state");
  const open = text.indexOf("<data>", key) + 6;
  const state = Buffer.from(text.slice(open, text.indexOf("</data>", open)).replace(/\s+/g, ""), "base64");
  if (state.subarray(0, 4).toString("latin1") !== JUCE_TAG) throw new Error("Unexpected JUCE state format");
  return state.subarray(8, 8 + state.readUInt32LE(4)).toString("latin1");
}

export function readJuceAttributes(chunk: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of readJuceState(chunk).matchAll(/\s([A-Za-z0-9_]+)="([^"]*)"/g)) out[m[1]] ??= m[2];
  return out;
}

/**
 * Set attributes of the JUCE XML state, keeping the state's byte length (the embedding plist and
 * chunk have size fields of their own): numbers are shortened and the prolog dropped if needed,
 * the remainder padded with spaces.
 */
export function writeJuceAttributes(chunk: Uint8Array, attributes: Record<string, string | number | boolean>): Uint8Array {
  const bytes = Uint8Array.from(chunk);
  const text = latin1(bytes);
  let found = 0;
  for (let key = text.indexOf(STATE_KEY); key >= 0; key = text.indexOf(STATE_KEY, key + 1)) {
    const open = text.indexOf("<data>", key) + 6;
    const close = text.indexOf("</data>", open);
    const original = text.slice(open, close);
    const state = Buffer.from(original.replace(/\s+/g, ""), "base64");
    const length = state.readUInt32LE(4);
    const source = state.subarray(8, 8 + length).toString("latin1");

    let xml: string | undefined;
    for (const precision of [6, 4, 3]) {
      for (const prolog of [true, false]) {
        const candidate = patchXml(source, attributes, precision, prolog);
        if (candidate.length <= length) { xml = candidate; break; }
      }
      if (xml) break;
    }
    if (!xml) throw new Error("Archetype settings do not fit the template's state");
    const padded = xml.replace("<appModel", " ".repeat(length - xml.length) + "<appModel");
    const next = Buffer.from(state);
    next.write(padded, 8, "latin1");

    const encoded = next.toString("base64");
    let k = 0;
    const replaced = original.replace(/\S/g, () => encoded[k++]);
    if (k !== encoded.length) throw new Error("Archetype state changed size");
    bytes.set(Buffer.from(replaced, "latin1"), open);
    found++;
  }
  if (!found) throw new Error("Insert has no JUCE plug-in state");
  return bytes;
}

function patchXml(source: string, attributes: Record<string, string | number | boolean>, precision: number, prolog: boolean) {
  let xml = source;
  for (const [name, raw] of Object.entries(attributes)) {
    const value = typeof raw === "number" ? String(Number(raw.toPrecision(precision))) : String(raw);
    const pattern = new RegExp(`(\\s${name}=")[^"]*(")`, "g");
    if (!pattern.test(xml)) throw new Error(`Unknown Archetype parameter "${name}"`);
    xml = xml.replace(pattern, (_, a: string, b: string) => `${a}${value}${b}`);
  }
  return prolog ? xml : xml.replace(/^<\?xml[^>]*\?>\s*/, "");
}

// ---------- Setting name (kind 5 chunk) is left as in the base; Logic names the strip from the file name. ----------
