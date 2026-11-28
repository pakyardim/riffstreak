/** Guitars and tunings: the built-in ones in the repo plus the ones each user adds in the app. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, PACKAGE_DIR, userData, writeJson } from "./config.js";
import { noteIndex, type Tuning } from "./tuning.js";

export interface Guitar {
  id: string;
  name: string;
  strings: number;
  /** e.g. "2 humbuckers", "3 single coils". */
  pickups: string;
  pickup_type: "active" | "passive";
  /** Pickup selector and knobs, used for the playing advice. */
  controls: string;
  default_tuning: string;
  notes?: string;
  custom?: boolean;
}

export interface TuningDef {
  id: string;
  name: string;
  /** Lowest string first. */
  notes: string[];
  custom?: boolean;
}

const builtIn = <T>(dir: string): T[] =>
  readdirSync(join(PACKAGE_DIR, dir))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => {
      const v = JSON.parse(readFileSync(join(PACKAGE_DIR, dir, f), "utf8"));
      return Array.isArray(v) ? v : [v];
    });

export function guitars(): Guitar[] {
  const own = userData<Guitar>("guitars.json").map((g) => ({ ...g, custom: true }));
  const ids = new Set(own.map((g) => g.id));
  return [...builtIn<Guitar>("guitars").filter((g) => !ids.has(g.id)), ...own];
}

export function tunings(): TuningDef[] {
  const own = userData<TuningDef>("tunings.json").map((t) => ({ ...t, custom: true }));
  const ids = new Set(own.map((t) => t.id));
  return [...builtIn<TuningDef>("tunings").filter((t) => !ids.has(t.id)), ...own];
}

export const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^\w#]+/g, "-").replace(/#/g, "s").replace(/^-|-$/g, "") || "item";

function upsert<T extends { id: string }>(file: string, item: T) {
  const list = userData<T>(file).filter((x) => x.id !== item.id);
  writeJson(file, [...list, item]);
}

export function saveGuitar(g: Omit<Guitar, "id" | "custom"> & { id?: string }): Guitar {
  if (!g.name?.trim()) throw new Error("Gitarın adı boş olamaz");
  if (!(g.strings >= 4 && g.strings <= 9)) throw new Error("Tel sayısı 4 ile 9 arasında olmalı");
  const guitar: Guitar = {
    id: g.id || slug(g.name),
    name: g.name.trim(),
    strings: g.strings,
    pickups: g.pickups?.trim() || "",
    pickup_type: g.pickup_type === "active" ? "active" : "passive",
    controls: g.controls?.trim() || "",
    default_tuning: g.default_tuning,
    notes: g.notes?.trim() || undefined,
  };
  upsert("guitars.json", guitar);
  return { ...guitar, custom: true };
}

export function saveTuning(t: { id?: string; name: string; notes: string[] }): TuningDef {
  if (!t.name?.trim()) throw new Error("Akordun adı boş olamaz");
  if (!Array.isArray(t.notes) || t.notes.length < 4) throw new Error("En az 4 tel notası gerekli");
  const notes = t.notes.map((n) => n.trim().toUpperCase().replace("♯", "#"));
  notes.forEach(noteIndex); // validates
  const tuning: TuningDef = { id: t.id || slug(t.name), name: t.name.trim(), notes };
  upsert("tunings.json", tuning);
  return { ...tuning, custom: true };
}

export function removeCustom(kind: "guitars" | "tunings", id: string) {
  const file = `${kind}.json`;
  writeJson(file, userData<{ id: string }>(file).filter((x) => x.id !== id));
}

export function findGuitar(id?: string): Guitar {
  const all = guitars();
  const wanted = id || loadConfig().guitarId;
  return all.find((g) => g.id === wanted) ?? all[0];
}

export function findTuning(id?: string): TuningDef | undefined {
  return tunings().find((t) => t.id === id);
}

/** A tuning in the form the transpose maths needs. */
export function asTuning(t: TuningDef): Tuning {
  const n = t.notes.length;
  return { lowest: t.notes[0], strings: n, sixth: n >= 6 ? t.notes[n - 6] : undefined };
}

/** The guitar's current tuning: the one picked in the app, else the guitar's default. */
export function currentTuning(guitar: Guitar, tuningId?: string): TuningDef {
  const wanted = tuningId || loadConfig().tuningId;
  const picked = findTuning(wanted);
  if (picked && picked.notes.length === guitar.strings) return picked;
  return findTuning(guitar.default_tuning) ?? tunings().find((t) => t.notes.length === guitar.strings) ?? tunings()[0];
}
