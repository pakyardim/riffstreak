import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildTone } from "../build.js";
import { catalog } from "../catalog.js";
import { compose, findInsert, parse, readJuceAttributes, readParams } from "../cst.js";
import { transposeFor } from "../tuning.js";
import { asTuning, findTuning, guitars } from "../library.js";

const TEMPLATE = new URL("../../assets/gojira-strip-template.cst", import.meta.url);

test("template round-trips byte for byte", () => {
  const data = readFileSync(TEMPLATE);
  const chunks = parse(data);
  const chain = chunks.filter((c) => c.kind === 1).map((c) => c.bytes);
  assert.deepEqual(Buffer.from(compose(chunks, chain)), data);
});

test("catalog has the common guitar plug-ins", () => {
  const names = catalog().map((p) => p.name);
  for (const n of ["Noise Gate", "Pedalboard", "Channel EQ", "Compressor", "Stereo Delay", "Space Designer", "ChromaVerb"]) assert.ok(names.includes(n), n);
});

test("transpose: 7-string in C# playing E standard and drop C", () => {
  const demon = { lowest: "C#", strings: 7 };
  assert.equal(transposeFor(demon, { lowest: "E", strings: 6 }), -2);
  assert.equal(transposeFor(demon, { lowest: "C#", strings: 7 }), 0);
  assert.equal(transposeFor(demon, { lowest: "C", strings: 6, drop: true }), -4);
  assert.equal(transposeFor(demon, { lowest: "B", strings: 7 }), -2);
  const demonSixthCs = { lowest: "G#", strings: 7, sixth: "C#" };
  assert.equal(transposeFor(demonSixthCs, { lowest: "E", strings: 6 }), 3);
  assert.equal(transposeFor(demonSixthCs, { lowest: "C", strings: 6, drop: true }), 1);
  assert.equal(transposeFor(demonSixthCs, { lowest: "C#", strings: 6 }), 0);
});

test("build_tone writes values into a chain of any order", () => {
  const dir = mkdtempSync(join(tmpdir(), "logic-mcp-"));
  const r = buildTone({
    name: "Test - Song",
    outDir: dir,
    transpose: -2,
    chain: [
      { plugin: "Noise Gate", params: { Threshold: -45 } },
      { plugin: "Compressor", params: { "Compressor Threshold": -24, Ratio: 4 } },
      { plugin: "Archetype Gojira X", amp: "rhythm", params: { amp_gain: 55, eq_500hz: -3, gate_threshold: -60 } },
      { plugin: "Channel EQ", params: { "Low Cut Frequency": 100, "Peak 2 Gain": -2.5 } },
      { plugin: "Stereo Delay", params: { "Left Mix": 10 } },
    ],
  });
  const chunks = parse(readFileSync(r.path));
  assert.deepEqual(chunks.filter((c) => c.kind === 1).map((c) => c.name), ["Noise Gate", "Compressor", "Archetype G", "Channel EQ", "St-Delay"]);
  assert.equal(readParams(findInsert(chunks, "Noise Gate").bytes)[0], -45);
  assert.equal(readParams(findInsert(chunks, "Compressor").bytes)[1], 4);
  const eq = readParams(findInsert(chunks, "Channel EQ").bytes);
  assert.equal(eq[1], 100);
  assert.equal(eq[14], -2.5);
  for (const c of chunks.filter((c) => c.kind === 1)) assert.equal(c.bytes[36 + 0x70], 0, `${c.name} must not be bypassed`);
  const verbFactory = buildTone({ name: "Test - Verb", outDir: dir, chain: [{ plugin: "Archetype Gojira X", amp: "clean" }, { plugin: "Stereo Delay", params: { "Left Mix": 12 } }] });
  assert.ok(verbFactory.path);
  const g = readJuceAttributes(findInsert(chunks, "Archetype G").bytes);
  assert.equal(g.selectedAmp, "1");
  assert.equal(g.transpose, "-2");
  assert.equal(Number(g.rhythmAmpGain), 0.55);
  assert.equal(g.rhythmEQBand4, "-3");
  assert.equal(g.odActive, "false");
});

test("library: built-in guitars and tunings", () => {
  const ids = guitars().map((g) => g.id);
  assert.ok(ids.includes("schechter-demon-7") && ids.includes("sx-sst57"));
  for (const g of guitars()) assert.ok(findTuning(g.default_tuning), `${g.id} default tuning exists`);
  const demon = asTuning(findTuning("7-cs-std")!);
  assert.equal(transposeFor(demon, { lowest: "E", strings: 6 }), 3);
  const sx = asTuning(findTuning("6-e-std")!);
  assert.equal(transposeFor(sx, { lowest: "D#", strings: 6 }), -1);
  assert.equal(transposeFor(sx, { lowest: "D", strings: 6, drop: true }), 0);
});
