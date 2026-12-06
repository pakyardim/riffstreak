/**
 * Parça Hazırla: finds a song on YouTube and downloads it as MP3 into
 * <songsDir>/<Artist - Song>/ with a song.json. Splitting the guitar out is left to Logic's
 * Stem Splitter (the user does it in Logic).
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "./config.js";
import { listTones } from "./tones.js";

export interface Candidate {
  id: string;
  url: string;
  title: string;
  channel: string;
  duration?: number;
  score: number;
}

export interface SongInfo {
  artist: string;
  song: string;
  folder: string;
  audio?: string;
  source?: { url: string; title: string; channel: string; duration?: number };
  candidates?: Candidate[];
  tones?: string[];
  notes?: string;
  created: string;
  updated: string;
}

const BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin")];

export function findTool(name: string): string | undefined {
  for (const d of BIN_DIRS) if (existsSync(join(d, name))) return join(d, name);
  for (const d of (process.env.PATH ?? "").split(":")) if (d && existsSync(join(d, name))) return join(d, name);
  return undefined;
}

const exec = (file: string, args: string[], timeout: number) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PATH: `${BIN_DIRS.join(":")}:${process.env.PATH ?? ""}` } }, (err, out, errOut) =>
      err ? reject(new Error(String(errOut || err.message).trim().split("\n").slice(-4).join("\n"))) : resolve(out),
    ),
  );

export const safeName = (s: string) => s.replace(/[/:\\]/g, "-").replace(/\s+/g, " ").trim();
export const songFolder = (artist: string, song: string) => join(loadConfig().songsDir, safeName(`${artist} - ${song}`));

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
const BAD = ["live", "cover", "reaction", "lesson", "tutorial", "playthrough", "drum", "bass", "instrumental", "remix", "karaoke", "8d", "slowed", "sped up", "nightcore", "backing track", "isolated", "how to play", "tab", "acoustic", "piano", "rehearsal", "full album", "demo"];

/** Higher is more likely the studio recording. */
export function scoreCandidate(c: Omit<Candidate, "score">, artist: string, song: string): number {
  const title = norm(c.title);
  const channel = norm(c.channel);
  const wanted = norm(`${artist} ${song}`);
  let s = 0;
  if (/ - topic$/i.test(c.channel)) s += 6; // YouTube's auto-generated album audio
  if (title.includes(norm(song))) s += 3;
  if (title.includes(norm(artist)) || channel.includes(norm(artist))) s += 2;
  if (title.includes("official audio")) s += 3;
  else if (title.includes("official")) s += 1;
  if (title.includes("audio")) s += 1;
  if (title.includes("music video") || title.includes("official video")) s -= 1; // often has intros/outros
  for (const b of BAD) if (title.includes(b) && !wanted.includes(b)) s -= 5;
  if (c.duration && (c.duration > 15 * 60 || c.duration < 60)) s -= 5;
  return s;
}

export async function searchSong(artist: string, song: string, count = 8): Promise<Candidate[]> {
  const ytdlp = findTool("yt-dlp");
  if (!ytdlp) throw new Error("yt-dlp bulunamadı. Terminal'de: brew install yt-dlp ffmpeg");
  const out = await exec(ytdlp, [`ytsearch${count}:${artist} ${song} official audio`, "--dump-json", "--flat-playlist", "--no-warnings"], 60_000);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .map((j) => {
      const c = { id: j.id, url: j.url ?? `https://www.youtube.com/watch?v=${j.id}`, title: j.title ?? "", channel: j.channel ?? j.uploader ?? "", duration: j.duration ?? undefined };
      return { ...c, score: scoreCandidate(c, artist, song) };
    })
    .sort((a, b) => b.score - a.score);
}

const infoFile = (folder: string) => join(folder, "song.json");

export function readSong(folder: string): SongInfo | undefined {
  try {
    return JSON.parse(readFileSync(infoFile(folder), "utf8"));
  } catch {
    return undefined;
  }
}

function writeSong(info: SongInfo) {
  mkdirSync(info.folder, { recursive: true });
  writeFileSync(infoFile(info.folder), JSON.stringify(info, null, 2) + "\n");
}

/** Tone files already built for this song (matched by song and artist). */
function tonesFor(artist: string, song: string): string[] {
  return listTones()
    .filter((t) => t.exists)
    .filter((t) => (t.song && t.artist ? norm(t.song) === norm(song) && norm(t.artist) === norm(artist) : norm(t.file).startsWith(norm(`${song} ${artist}`))))
    .map((t) => t.file);
}

/**
 * Make the song's folder and download the audio. With no url the best search hit is used.
 * The MP3 is skipped when one is already there (unless redownload).
 */
export async function prepareSong(opts: { artist: string; song: string; url?: string; redownload?: boolean; notes?: string }): Promise<SongInfo> {
  const artist = opts.artist.trim();
  const song = opts.song.trim();
  if (!artist || !song) throw new Error("Sanatçı ve parça adı gerekli");
  const folder = songFolder(artist, song);
  mkdirSync(folder, { recursive: true });
  const now = new Date().toISOString();
  const prev = readSong(folder);
  const info: SongInfo = { ...prev, artist, song, folder, created: prev?.created ?? now, updated: now, notes: opts.notes ?? prev?.notes };
  const audioName = `${safeName(`${artist} - ${song}`)}.mp3`;
  const audio = join(folder, audioName);

  if (existsSync(audio) && !opts.redownload && !opts.url) {
    info.audio = audio;
  } else {
    let pick: { url: string; title: string; channel: string; duration?: number };
    if (opts.url) {
      pick = { url: opts.url, title: "", channel: "" };
    } else {
      const candidates = await searchSong(artist, song);
      if (!candidates.length) throw new Error("YouTube'da aday bulunamadı. Linki ver ya da MP3'ü klasöre kendin koy: " + folder);
      info.candidates = candidates.slice(0, 5);
      pick = candidates[0];
    }
    const ytdlp = findTool("yt-dlp");
    const ffmpeg = findTool("ffmpeg");
    if (!ytdlp || !ffmpeg) throw new Error(`yt-dlp ve ffmpeg gerekli (brew install yt-dlp ffmpeg). Ya da MP3'ü klasöre kendin koy: ${folder}`);
    const out = await exec(
      ytdlp,
      ["-x", "--audio-format", "mp3", "--audio-quality", "0", "--no-playlist", "--ffmpeg-location", dirname(ffmpeg), "--print", "after_move:%(title)s\t%(channel)s\t%(duration)s\t%(webpage_url)s", "-o", join(folder, `${safeName(`${artist} - ${song}`)}.%(ext)s`), "--force-overwrites", pick.url],
      10 * 60_000,
    );
    const [title, channel, duration, url] = out.trim().split("\n").pop()!.split("\t");
    info.source = { url: url || pick.url, title: title || pick.title, channel: channel || pick.channel, duration: Number(duration) || pick.duration };
    info.audio = audio;
  }
  info.tones = tonesFor(artist, song);
  writeSong(info);
  return info;
}

export function listSongs(): SongInfo[] {
  const root = loadConfig().songsDir;
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const folder = join(root, d.name);
      const info = readSong(folder);
      const audios = readdirSync(folder).filter((f) => /\.(mp3|m4a|wav|aiff?|flac)$/i.test(f));
      const [artist, ...rest] = d.name.split(" - ");
      const base: SongInfo = info ?? { artist, song: rest.join(" - ") || d.name, folder, created: "", updated: "" };
      return { ...base, audio: base.audio && existsSync(base.audio) ? base.audio : audios[0] ? join(folder, audios[0]) : undefined, tones: tonesFor(base.artist, base.song) };
    })
    .sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
}
