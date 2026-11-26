/**
 * Archetype Gojira X parameters, in friendly units, mapped onto the plug-in's JUCE state
 * attributes. Knobs are stored 0-1 and given here as 0-100; see gojira-tone-builder for how the
 * encodings were worked out.
 */
export type GojiraAmp = "clean" | "rhythm" | "lead";

export const AMP_INDEX: Record<GojiraAmp, number> = { clean: 0, rhythm: 1, lead: 2 };

interface Spec { attr: string | ((amp: GojiraAmp) => string); unit: string; min: number; max: number; to?: (v: number) => number | boolean; doc?: string }

const pct = (attr: Spec["attr"], doc?: string): Spec => ({ attr, unit: "%", min: 0, max: 100, to: (v) => v / 100, doc });
const db = (attr: Spec["attr"], min: number, max: number, doc?: string): Spec => ({ attr, unit: "dB", min, max, doc });
const onOff = (attr: string, doc?: string): Spec => ({ attr, unit: "on/off", min: 0, max: 1, to: (v) => v >= 0.5, doc });
const ampKnob = (rhythmLead: string, clean: string | null) => (amp: GojiraAmp) => {
  if (amp === "clean") {
    if (!clean) throw new Error(`The clean amp has no ${rhythmLead} control`);
    return `cleanAmp${clean}`;
  }
  return `${amp}Amp${rhythmLead}`;
};

export const GOJIRA_PARAMS: Record<string, Spec> = {
  input_gain: db("inputGain", -24, 24),
  output_gain: db("outputGain", -24, 24),
  gate_active: onOff("gateActive"),
  gate_threshold: db("gateThreshold", -96, 0),
  transpose: { attr: "transpose", unit: "semitones", min: -12, max: 12, doc: "normally set from the tunings by build_tone" },
  doubler_active: onOff("doublerActive"),
  doubler_spread: { attr: "doublerSpread", unit: "ms", min: 0, max: 30 },

  amp_gain: pct(ampKnob("Gain", "Gain")),
  amp_bass: pct(ampKnob("Low", "Bass")),
  amp_mid: pct(ampKnob("Mid", "Mid")),
  amp_treble: pct(ampKnob("High", "Treble")),
  amp_presence: pct(ampKnob("Presence", null), "rhythm/lead only"),
  amp_depth: pct(ampKnob("Depth", null), "rhythm/lead only"),
  amp_master: pct(ampKnob("Master", null), "rhythm/lead only"),
  amp_level: pct(ampKnob("Level", "Level"), "amp output level"),
  clean_bright: onOff("cleanAmpBright", "clean amp only"),

  ...Object.fromEntries(
    ["65hz", "125hz", "250hz", "500hz", "1khz", "2khz", "4khz", "8khz", "16khz"].map((band, i) => [
      `eq_${band}`,
      db((amp: GojiraAmp) => `${amp}EQBand${i + 1}`, -12, 12, "the selected amp's 9-band graphic EQ"),
    ]),
  ),
  eq_high_pass: { attr: (amp: GojiraAmp) => `${amp}EQHpf`, unit: "Hz", min: 20, max: 500, doc: "20 = off" },
  eq_low_pass: { attr: (amp: GojiraAmp) => `${amp}EQLpf`, unit: "Hz", min: 1000, max: 20000, doc: "20000 = off" },
  eq_active: { attr: (amp: GojiraAmp) => `${amp}EQActive`, unit: "on/off", min: 0, max: 1, to: (v) => v >= 0.5 },

  wow_active: onOff("whammyActive", "whammy"),
  wow_mode: { attr: "whammyMode", unit: "0=Fatso 1=Blade1 2=Blade2", min: 0, max: 2 },
  wow_pedal: pct("whammyPedal"),
  wow_mix: pct("whammyMix"),
  oct_active: onOff("octaverActive"),
  oct_oct1: pct("octaverOct1"),
  oct_oct2: pct("octaverOct2"),
  oct_direct: pct("octaverLevel"),

  od_active: onOff("odActive", "overdrive pedal before the amp (tightening boost)"),
  od_dist: pct("odDist"),
  od_tone: pct("odTone"),
  od_level: pct("odLevel"),
  drt_active: onOff("drtActive", "distortion pedal"),
  drt_dist: pct("drtDist"),
  drt_filter: pct("drtTone"),
  drt_volume: pct("drtLevel"),
  phsr_active: onOff("phsrActive"),
  phsr_rate: { attr: "phsrRate", unit: "Hz", min: 0.12, max: 10 },
  chr_active: onOff("chrActive"),
  chr_rate: { attr: "chrRate", unit: "Hz", min: 0.12, max: 10 },
  chr_depth: pct("chrDepth"),
  chr_feedback: pct("chrFeedback"),
  chr_mix: pct("chrMix"),

  dly_active: onOff("delayActive"),
  dly_mix: pct("delayMix"),
  dly_feedback: pct("delayFeedback"),
  dly_tone: pct("delayTone"),
  dly_sync: { attr: "delaySync", unit: "0=free(ms) 1=DAW tempo", min: 0, max: 1 },
  dly_time_ms: { attr: "delayTime", unit: "ms", min: 7, max: 3000 },
  dly_note: { attr: "delaySyncNote", unit: "7=1/16 8=1/8T 10=1/8 12=1/8D 11=1/4T 13=1/4 15=1/4D 16=1/2 19=1/1", min: 7, max: 19 },
  dly_ping_pong: onOff("delayPingPong"),
  dly_tape_sat: pct("delayTapeSat"),
  dly_tape_mod: pct("delayTapeMod"),
  rev_active: onOff("reverbActive"),
  rev_mix: pct("reverbMix"),
  rev_decay: { attr: "reverbDecay", unit: "s", min: 0.25, max: 10, to: (v) => (v - 0.25) / 9.75 },
  rev_low_cut: { attr: "reverbLowCut", unit: "Hz", min: 50, max: 700, to: (v) => (v - 50) / 650 },
  rev_high_cut: { attr: "reverbHighCut", unit: "Hz", min: 1000, max: 10000, to: (v) => (v - 1000) / 9000 },
  rev_shimmer: onOff("reverbShimmer"),

  cab_left_mic_position: { attr: "leftCabPosition", unit: "0-1", min: 0, max: 1 },
  cab_left_mic_distance: { attr: "leftCabDistance", unit: "0-1", min: 0, max: 1 },
  cab_left_mic_level: db("leftCabMicLevel", -60, 12),
  cab_right_mic_position: { attr: "rightCabPosition", unit: "0-1", min: 0, max: 1 },
  cab_right_mic_distance: { attr: "rightCabDistance", unit: "0-1", min: 0, max: 1 },
  cab_right_mic_level: db("rightCabMicLevel", -60, 12),
};

export function describeGojira(): string {
  const lines = Object.entries(GOJIRA_PARAMS).map(([k, s]) => {
    const range = s.unit.includes("=") ? s.unit : `${s.min}..${s.max} ${s.unit}`;
    return `- ${k}: ${range}${s.doc ? ` (${s.doc})` : ""}`;
  });
  return [
    "Archetype Gojira X (the only amp sim to use). Choose `amp`: clean | rhythm | lead.",
    "Signal flow inside the plug-in: input → gate → pitch (WOW, OCT) → pedals (OD, DRT, PHSR, CHR) → amp → cab (2 mics) → 9-band EQ → delay → reverb → output.",
    "Parameters (amp_* and eq_* apply to the chosen amp):",
    ...lines,
  ].join("\n");
}

export interface ClampNote { key: string; given: number; used: number }

export function gojiraAttributes(amp: GojiraAmp, values: Record<string, number>, notes: ClampNote[]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    selectedAmp: AMP_INDEX[amp],
    selectedCab: AMP_INDEX[amp],
  };
  for (const [key, given] of Object.entries(values)) {
    const spec = GOJIRA_PARAMS[key];
    if (!spec) throw new Error(`Unknown Gojira X parameter "${key}". Use describe_gojira.`);
    const used = Math.min(spec.max, Math.max(spec.min, given));
    if (used !== given) notes.push({ key, given, used });
    const attr = typeof spec.attr === "function" ? spec.attr(amp) : spec.attr;
    out[attr] = spec.to ? spec.to(used) : used;
  }
  return out;
}
