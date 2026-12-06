#!/usr/bin/env node
/**
 * Gitar Tonu: the local app. Serves the UI in ui/ on 127.0.0.1 and runs Claude Code
 * (`claude -p`) with this package's MCP server to build tones.
 *
 * Usage: node dist/app.js [--open]
 */
import { spawn, execFile } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { DATA_DIR, loadConfig, PACKAGE_DIR, saveConfig, type Config } from "./config.js";
import { currentTuning, findGuitar, findTuning, guitars, removeCustom, saveGuitar, saveTuning, tunings } from "./library.js";
import { extractSettings, getNotes, importFromTranscripts, listTones, replaceSettings, saveNotes, shareReplies } from "./tones.js";
import { findTool, listSongs, prepareSong } from "./songs.js";
import { pythonPath, VENV } from "./compare.js";

const UI_DIR = join(PACKAGE_DIR, "ui");
const TOOLS = ["list_guitars", "list_plugins", "describe_plugin", "describe_gojira", "build_tone", "guitar_settings", "list_tones", "prepare_song", "list_songs", "compare_tone"].map((t) => `mcp__logic-mcp__${t}`);
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const UPLOADS = join(DATA_DIR, "uploads");
const COMPARE_DIR = join(DATA_DIR, "compare");

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function state() {
  const config = loadConfig();
  const guitar = findGuitar();
  return { config, guitars: guitars(), tunings: tunings(), selected: { guitar: guitar.id, tuning: currentTuning(guitar).id }, dataDir: DATA_DIR };
}

const run = (file: string, args: string[]) =>
  new Promise<string>((resolve) => execFile(file, args, { timeout: 15000 }, (err, out) => resolve(err ? "" : out.trim())));

async function checks(config: Config) {
  const writable = (dir: string) => {
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };
  const claudeVersion = await run(config.claudePath, ["--version"]);
  const gojira = ["/Library/Audio/Plug-Ins/Components", join(process.env.HOME ?? "", "Library/Audio/Plug-Ins/Components")].some((d) =>
    existsSync(join(d, "Archetype Gojira X.component")),
  );
  const ytdlp = findTool("yt-dlp");
  const ffmpeg = findTool("ffmpeg");
  const py = await run(pythonPath(), ["-c", "import numpy, matplotlib; print(numpy.__version__)"]);
  return [
    { name: "Claude Code", ok: !!claudeVersion, detail: claudeVersion || `${config.claudePath} çalıştırılamadı` },
    { name: "Logic Pro", ok: existsSync(join(config.logicApp, "Contents/Resources/Patches")), detail: config.logicApp },
    { name: "Archetype Gojira X", ok: gojira, detail: gojira ? "yüklü" : "Audio Units klasöründe bulunamadı" },
    { name: "Ton klasörü", ok: writable(config.trackDir), detail: config.trackDir },
    { name: "MCP sunucusu", ok: existsSync(join(PACKAGE_DIR, "dist/server.js")), detail: join(PACKAGE_DIR, "dist/server.js") },
    { name: "Parça indirme (yt-dlp + ffmpeg)", ok: !!ytdlp && !!ffmpeg, detail: ytdlp && ffmpeg ? `${ytdlp}, ${ffmpeg}` : "brew install yt-dlp ffmpeg" },
    { name: "Parça klasörü", ok: writable(config.songsDir), detail: config.songsDir },
    { name: "Ton Karşılaştır (Python)", ok: !!py, detail: py ? `numpy ${py} · ${VENV}` : "./install.sh Python ortamını kurar" },
  ];
}

/** Keep Claude's answer with the tone; fill the guitar settings from it if build_tone had none. */
function saveReply(path: string, texts: string[]) {
  const reply = texts.join("\n\n").trim();
  if (!reply) return getNotes(path);
  try {
    const prev = getNotes(path);
    const settings = prev?.settings && (prev.settings.pickup || prev.settings.volume || prev.settings.tone) ? undefined : extractSettings(reply, path.split("/").pop());
    return saveNotes(path, { reply, settings, source: prev?.source ?? "chat" });
  } catch {
    return undefined;
  }
}

async function upload(req: IncomingMessage) {
  const name = decodeURIComponent(String(req.headers["x-filename"] ?? "kayit.wav")).replace(/[/\\:]/g, "-");
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  mkdirSync(UPLOADS, { recursive: true });
  const file = join(UPLOADS, `${Date.now()}-${name}`);
  writeFileSync(file, Buffer.concat(chunks));
  return { path: file };
}

/** Paths the app may reveal in Finder or serve: tones, song folders, uploads, comparisons. */
function allowed(path: string) {
  const c = loadConfig();
  return [c.trackDir, c.songsDir, UPLOADS, COMPARE_DIR].some((d) => path.startsWith(d + "/")) && !path.includes("..");
}

function mcpConfigFile(): string {
  mkdirSync(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, "mcp.json");
  writeFileSync(file, JSON.stringify({ mcpServers: { "logic-mcp": { command: process.execPath, args: [join(PACKAGE_DIR, "dist/server.js")], env: { LOGIC_MCP_DATA_DIR: DATA_DIR } } } }, null, 2));
  return file;
}

/** First message of a chat: the request plus the guitar and tuning picked in the app. */
function prompt(message: string, guitarId: string, tuningId: string): string {
  const g = findGuitar(guitarId);
  const t = findTuning(tuningId) ?? currentTuning(g);
  return [
    `Gitar: ${g.name} (id: ${g.id}; ${g.strings} tel; ${g.pickups}, ${g.pickup_type === "active" ? "aktif" : "pasif"} manyetik; kontroller: ${g.controls}).`,
    `Gitarın şu anki akordu: ${t.name} (id: ${t.id}; ${t.notes.join(" ")}). build_tone'a guitar="${g.id}" ve tuning="${t.id}" ver.`,
    `İstek: ${message}`,
  ].join("\n");
}

/** Run one chat turn through Claude Code and stream its progress as server-sent events. */
function chat(req: { message: string; guitarId: string; tuningId: string; sessionId?: string }, res: ServerResponse) {
  const config = loadConfig();
  saveConfig({ guitarId: req.guitarId, tuningId: req.tuningId });
  const text = req.sessionId ? req.message : prompt(req.message, req.guitarId, req.tuningId);
  const args = ["-p", text, "--output-format", "stream-json", "--verbose", "--mcp-config", mcpConfigFile(), "--strict-mcp-config", "--allowedTools", ...TOOLS];
  if (config.model) args.push("--model", config.model);
  if (req.sessionId) args.push("--resume", req.sessionId);

  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
  const emit = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  const child = spawn(config.claudePath, args, { cwd: PACKAGE_DIR, env: process.env });
  child.stdin.end();
  let buffer = "";
  let stderr = "";
  // Tones built in this turn and Claude's text after each, saved with the tone's notes.
  let turnTones: { path: string; texts: string[] }[] = [];
  child.stdout.on("data", (d: Buffer) => {
    buffer += d.toString("utf8");
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        handle(JSON.parse(line));
      } catch {
        /* not JSON: ignore */
      }
    }
  });
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));

  function handle(m: any) {
    if (m.type === "system" && m.subtype === "init") emit({ kind: "session", sessionId: m.session_id });
    if (m.type === "assistant") {
      for (const c of m.message?.content ?? []) {
        if (c.type === "text" && c.text.trim()) {
          emit({ kind: "text", text: c.text });
          turnTones.at(-1)?.texts.push(c.text);
        }
        if (c.type === "tool_use") emit({ kind: "tool", name: String(c.name).replace("mcp__logic-mcp__", ""), input: c.input });
      }
    }
    if (m.type === "user") {
      for (const c of m.message?.content ?? []) {
        if (c.type !== "tool_result") continue;
        const raw = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? "").join("") : String(c.content ?? "");
        if (c.is_error) emit({ kind: "tool_error", text: raw.slice(0, 500) });
        else if (raw.includes('"path"') && raw.includes(".cst")) {
          try {
            const r = JSON.parse(raw);
            turnTones.push({ path: r.path, texts: [] });
            emit({ kind: "tone", path: r.path, chain: r.chain, transpose: r.transpose });
          } catch {
            /* not build_tone */
          }
        }
      }
    }
    if (m.type === "result" && turnTones.length) {
      shareReplies(turnTones);
      for (const t of turnTones) {
        const notes = saveReply(t.path, t.texts);
        if (notes) emit({ kind: "notes", notes });
      }
      turnTones = [];
    }
    if (m.type === "result") emit({ kind: "done", sessionId: m.session_id, error: m.is_error ? m.result : undefined, cost: m.total_cost_usd });
  }

  child.on("error", (err) => {
    emit({ kind: "error", text: `Claude başlatılamadı (${config.claudePath}): ${err.message}. Ayarlar sayfasından yolu kontrol et.` });
    res.end();
  });
  child.on("close", (code) => {
    if (code) emit({ kind: "error", text: stderr.trim().slice(-800) || `Claude ${code} koduyla kapandı` });
    res.end();
  });
  res.on("close", () => child.exitCode === null && child.kill());
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.pathname;
    if (req.method === "GET" && p === "/api/state") return send(res, 200, state());
    if (req.method === "GET" && p === "/api/checks") return send(res, 200, await checks(loadConfig()));
    if (req.method === "POST" && p === "/api/config") {
      const b = await body(req);
      const keys: (keyof Config)[] = ["claudePath", "model", "trackDir", "songsDir", "logicApp", "port"];
      const patch = Object.fromEntries(Object.entries(b).filter(([k]) => keys.includes(k as keyof Config)));
      saveConfig(patch as Partial<Config>);
      return send(res, 200, state());
    }
    if (req.method === "POST" && p === "/api/guitars") return send(res, 200, saveGuitar(await body(req)));
    if (req.method === "POST" && p === "/api/tunings") return send(res, 200, saveTuning(await body(req)));
    const del = /^\/api\/(guitars|tunings)\/(.+)$/.exec(p);
    if (req.method === "DELETE" && del) {
      removeCustom(del[1] as "guitars" | "tunings", decodeURIComponent(del[2]));
      return send(res, 200, state());
    }
    if (req.method === "POST" && p === "/api/chat") return chat(await body(req), res);
    if (req.method === "POST" && p === "/api/reveal") {
      const { path } = await body(req);
      if (typeof path === "string" && allowed(path) && existsSync(path)) execFile("open", ["-R", path]);
      return send(res, 200, {});
    }
    if (req.method === "GET" && p === "/api/tones") return send(res, 200, listTones());
    if (req.method === "POST" && p === "/api/tones/settings") {
      const b = await body(req);
      if (typeof b.file !== "string") throw new Error("file gerekli");
      return send(res, 200, replaceSettings(b.file, b.settings ?? {}));
    }
    if (req.method === "POST" && p === "/api/tones/import") return send(res, 200, importFromTranscripts());
    if (req.method === "GET" && p === "/api/songs") return send(res, 200, listSongs());
    if (req.method === "POST" && p === "/api/songs") return send(res, 200, await prepareSong(await body(req)));
    if (req.method === "POST" && p === "/api/upload") return send(res, 200, await upload(req));
    if (req.method === "GET" && p === "/api/file") {
      const f = url.searchParams.get("path") ?? "";
      if (!allowed(f) || !existsSync(f) || !f.endsWith(".png")) return send(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(readFileSync(f));
    }
    if (req.method === "GET") {
      const file = join(UI_DIR, p === "/" ? "index.html" : p.replace(/^\/+/, ""));
      if (!file.startsWith(UI_DIR) || !existsSync(file)) return send(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      return res.end(readFileSync(file));
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    send(res, 400, { error: (err as Error).message });
  }
});

const { port } = loadConfig();
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    // Already running: just open it.
    if (process.argv.includes("--open")) execFile("open", [`http://127.0.0.1:${port}`]);
    console.log(`Gitar Tonu zaten çalışıyor: http://127.0.0.1:${port}`);
    process.exit(0);
  }
  throw err;
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Gitar Tonu: http://127.0.0.1:${port}`);
  if (process.argv.includes("--open")) execFile("open", [`http://127.0.0.1:${port}`]);
});
