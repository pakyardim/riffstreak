#!/usr/bin/env node
/**
 * logic-mcp: builds ready-to-play Logic Pro guitar channel strips for a song.
 * Tools: list_guitars, list_plugins, describe_plugin, describe_gojira, build_tone.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildTone, GOJIRA, type Stage } from "./build.js";
import { catalog, findPlugin } from "./catalog.js";
import { describeGojira } from "./gojira.js";
import { transposeFor } from "./tuning.js";

import { asTuning, currentTuning, findGuitar, findTuning, guitars, tunings } from "./library.js";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 1));

const server = new McpServer(
  { name: "logic-mcp", version: "0.1.0" },
  {
    instructions: [
      "Builds Logic Pro guitar channel strips for a song. Workflow:",
      "1. list_guitars (ask which guitar/tuning if unclear).",
      "2. Decide the song's tuning and the tone (amp, gain, EQ, effects) for the requested section.",
      "3. describe_gojira and, for each Logic plug-in you want, describe_plugin (list_plugins to browse).",
      "4. build_tone with the full chain in signal order. Archetype Gojira X must appear exactly once;",
      "   it is the only licensed amp sim. Typical: Noise Gate → (Logic pedals/comp) → Gojira X → Channel EQ → Compressor → time FX.",
      "The file lands in the user's Channel Strip Settings/Track folder; the user loads it from the channel strip's Setting menu.",
    ].join("\n"),
  },
);

server.registerTool(
  "list_guitars",
  { description: "The user's guitars (pickups, controls, notes), the guitar and tuning currently selected in the app, and all known tunings." },
  async () => {
    const selected = findGuitar();
    return json({
      selected: { guitar: selected.id, tuning: currentTuning(selected).id },
      guitars: guitars().map((g) => ({ ...g, current_tuning: g.id === selected.id ? currentTuning(g).id : g.default_tuning })),
      tunings: tunings().map((t) => ({ id: t.id, name: t.name, notes: t.notes.join(" ") })),
    });
  },
);

server.registerTool(
  "list_plugins",
  {
    description: "Logic Pro effect plug-ins that can be placed in a chain (from this Mac's Logic installation).",
    inputSchema: { query: z.string().optional().describe("Filter by name, e.g. 'delay' or 'eq'") },
  },
  async ({ query }) => {
    const q = query?.toLowerCase();
    return json(
      catalog()
        .filter((p) => !q || p.name.toLowerCase().includes(q))
        .map((p) => ({ name: p.name, factory_uses: p.factory_uses, parameters: p.params.length, presets: p.presets.length })),
    );
  },
);

server.registerTool(
  "describe_plugin",
  {
    description: "Parameters (index, name, range seen in Logic's factory settings, typical value) and factory presets of a Logic plug-in.",
    inputSchema: { name: z.string(), max_params: z.number().int().optional().describe("Default 120 (Pedalboard has ~2000)") },
  },
  async ({ name, max_params }) => {
    const p = findPlugin(name);
    const limit = max_params ?? 120;
    return json({
      name: p.name,
      note: "Set params by name (or index for unnamed ones). Ranges are what Logic's own factory settings use, not hard limits. Unnamed params are internal; leave them unless you know them.",
      params: p.params.slice(0, limit),
      more_params: Math.max(0, p.params.length - limit),
      presets: p.presets,
    });
  },
);

server.registerTool("describe_gojira", { description: "Archetype Gojira X parameters accepted by build_tone." }, async () => text(describeGojira()));

const logicStage = z.object({
  plugin: z.string().describe("Logic plug-in name from list_plugins"),
  preset: z.string().optional().describe("Factory preset to start from (describe_plugin lists them)"),
  params: z.record(z.string(), z.number()).optional().describe("Parameter name (or index) → value. Setting a band's control (e.g. 'Peak 2 Gain') switches that band on."),
  bypass: z.boolean().optional().describe("Load the plug-in bypassed (default false)"),
});
const gojiraStage = z.object({
  plugin: z.literal(GOJIRA),
  amp: z.enum(["clean", "rhythm", "lead"]),
  params: z.record(z.string(), z.number()).optional().describe("See describe_gojira"),
});

server.registerTool(
  "build_tone",
  {
    description:
      "Write a channel strip setting (.cst) for a song section: the given plug-ins in signal order, with Gojira X transposed from the guitar's tuning to the song's.",
    inputSchema: {
      song: z.string(),
      artist: z.string(),
      section: z.string().optional().describe("e.g. 'Ana Riff ve Ritimler', 'Solo'"),
      guitar: z.string().optional().describe("Guitar id from list_guitars; default: the one selected in the app"),
      tuning: z.string().optional().describe("Tuning id the guitar is in now; default: the one selected in the app"),
      guitar_tuning: z
        .object({ lowest: z.string(), strings: z.number().int(), drop: z.boolean().optional(), sixth: z.string().optional().describe("6th string note if known") })
        .optional()
        .describe("Current tuning if different from the guitar's default"),
      song_tuning: z
        .object({ lowest: z.string(), strings: z.number().int(), drop: z.boolean().optional() })
        .describe("Tuning the song is recorded in, e.g. {lowest:'E', strings:6} or {lowest:'C', strings:6, drop:true}"),
      transpose: z.number().int().min(-12).max(12).optional().describe("Override the computed transpose"),
      chain: z.array(z.union([gojiraStage, logicStage])).min(1),
      overwrite: z.boolean().optional(),
    },
  },
  async (args) => {
    const guitar = findGuitar(args.guitar);
    const tuningDef = (args.tuning && findTuning(args.tuning)) || currentTuning(guitar);
    const guitarTuning = args.guitar_tuning ?? asTuning(tuningDef);
    const transpose = args.transpose ?? transposeFor(guitarTuning, args.song_tuning);
    const name = [args.song, args.artist, args.section].filter(Boolean).join(" - ");
    const result = buildTone({ name, chain: args.chain as Stage[], transpose, overwrite: args.overwrite });
    return json({
      ...result,
      guitar: guitar.name,
      guitar_tuning: args.guitar_tuning ? guitarTuning : `${tuningDef.name} (${tuningDef.notes.join(" ")})`,
      song_tuning: args.song_tuning,
      transpose,
      load: "Logic: select an audio track → channel strip Setting menu → pick this name.",
    });
  },
);

await server.connect(new StdioServerTransport());
