//! A song's recording for practice (`song_audio_*` commands): the original audio, the song without
//! the guitar and the guitar alone, with alphaTab sync points that place every played bar of the
//! tab in the recording. The practice page plays one of the three in place of its synthesizer.
//!
//! Made locally from a YouTube video (yt-dlp) or an audio file:
//!   1. decode once with ffmpeg (44.1 kHz stereo FLAC): every file shares this time axis;
//!   2. split with BS-RoFormer (tools/backing/separate.py) into no-guitar.flac and guitar.flac;
//!   3. align the tab, rendered by the page with alphaTab's synth, with the recording
//!      (tools/backing/align.py, synctoolbox): one sync point per played bar.
//!
//! The Python envs come from tools/backing/install.sh; the scripts are built into the app.
//!
//! `<app data>/song-audio/<song id>/`: original.flac, no-guitar.flac, guitar.flac, recording.json,
//! and guitar-at-NN.flac (the last few, and 0 always): the song with its guitar at NN percent and
//! everything else as loud as in the original (`song_audio_mix`), so the guitar can play quietly
//! under the player's.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};

const SEPARATE_PY: &str = include_str!("../../../../tools/backing/separate.py");
const ALIGN_PY: &str = include_str!("../../../../tools/backing/align.py");

const MODEL_FILE: &str = "BS-Roformer-SW.ckpt";
/// What every file is decoded to.
const SAMPLE_RATE: u32 = 44_100;
const PROGRESS_EVENT: &str = "song-audio-progress";

/// One preparation at a time: the separator takes most of the GPU and memory.
#[derive(Default)]
pub struct SongAudioState(pub Mutex<()>);

/// Where install.sh puts the envs and the model.
fn tools_root() -> PathBuf {
    let home = std::env::var_os("HOME").unwrap_or_default();
    PathBuf::from(home).join("Library/Application Support/riffstreak-separator")
}

/// Apps opened from Finder get a bare PATH; ffmpeg and yt-dlp come from Homebrew.
fn tool_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    format!("{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
}

fn command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.env("PATH", tool_path()).stdin(Stdio::null());
    cmd
}

fn find_program(name: &str) -> Option<PathBuf> {
    tool_path()
        .split(':')
        .map(|dir| Path::new(dir).join(name))
        .find(|p| p.is_file())
}

fn song_dir(app: &AppHandle, song_id: &str) -> Result<PathBuf, String> {
    // Song ids are UUIDs: nothing else may reach the file system.
    if song_id.is_empty()
        || !song_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid song id.".into());
    }
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("song-audio").join(song_id))
}

/// The files RiffStreak can play: the three of the recording, and `mix-NN`, the song with its
/// guitar at NN percent (0..=99, made by `song_audio_mix`).
fn file_name(which: &str) -> Result<String, String> {
    match which {
        "original" | "no-guitar" | "guitar" => Ok(format!("{which}.flac")),
        _ => mix_percent(which)
            .map(mix_file_name)
            .ok_or_else(|| format!("Unknown recording file: {which}")),
    }
}

fn mix_percent(which: &str) -> Option<u8> {
    let digits = which.strip_prefix("mix-")?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok().filter(|p| *p <= 99)
}

/// Where `mix-<percent>` is stored (named apart from the first mixes, whose backing was too quiet).
fn mix_file_name(percent: u8) -> String {
    format!("guitar-at-{percent}.flac")
}

/// The gain no-guitar.flac was scaled down by so it would not clip (`separation.backingScale`).
fn backing_scale(dir: &Path) -> f64 {
    fs::read_to_string(dir.join("recording.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|info| info["separation"]["backingScale"].as_f64())
        .filter(|s| s.is_finite() && *s >= 0.1 && *s <= 1.0)
        .unwrap_or(1.0)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsStatus {
    ffmpeg: bool,
    yt_dlp: bool,
    /// The env with audio-separator (BS-RoFormer).
    separator: bool,
    /// The env with synctoolbox.
    aligner: bool,
    /// The model is downloaded (else the first separation downloads it, ~600 MB).
    model: bool,
}

#[tauri::command]
pub fn song_audio_tools() -> ToolsStatus {
    let root = tools_root();
    ToolsStatus {
        ffmpeg: find_program("ffmpeg").is_some(),
        yt_dlp: find_program("yt-dlp").is_some(),
        separator: root.join("venv/bin/python").is_file(),
        aligner: root.join("align-venv/bin/python").is_file(),
        model: root.join("models").join(MODEL_FILE).is_file(),
    }
}

/// The song's recording (`recording.json`), if one was made and its files are all there.
#[tauri::command]
pub async fn song_audio_info(app: AppHandle, song_id: String) -> Result<Option<Value>, String> {
    let dir = song_dir(&app, &song_id)?;
    read_info(&dir)
}

fn read_info(dir: &Path) -> Result<Option<Value>, String> {
    let Ok(text) = fs::read_to_string(dir.join("recording.json")) else {
        return Ok(None);
    };
    for which in ["original", "no-guitar", "guitar"] {
        if !dir.join(file_name(which)?).is_file() {
            return Ok(None);
        }
    }
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("recording.json: {e}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    id: String,
    title: String,
    channel: String,
    duration_secs: Option<f64>,
}

/// YouTube search results for `query` (most relevant first).
#[tauri::command]
pub async fn song_audio_search(query: String) -> Result<Vec<Candidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = command("yt-dlp")
            .args(["--no-warnings", "--flat-playlist", "-j"])
            .arg(format!("ytsearch8:{query}"))
            .output()
            .map_err(|e| format!("yt-dlp could not start: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "YouTube search failed: {}",
                last_lines(&out.stderr, 3)
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter_map(|v| {
                Some(Candidate {
                    id: v["id"].as_str()?.to_string(),
                    title: v["title"].as_str().unwrap_or_default().to_string(),
                    channel: v["channel"]
                        .as_str()
                        .or(v["uploader"].as_str())
                        .unwrap_or_default()
                        .to_string(),
                    duration_secs: v["duration"].as_f64(),
                })
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Source {
    Youtube {
        id: String,
        title: String,
        channel: String,
    },
    /// A file the page read (its bytes follow the header in the request).
    Upload { name: String, size: u64 },
    /// A file on this Mac (tests).
    File { path: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrepareHeader {
    song_id: String,
    source: Source,
    /// The tab's played bars (see tools/backing/render_tab.mjs): what the sync points refer to.
    bars: Value,
    /// Rate of the tab render that follows the header (16-bit mono).
    tab_sample_rate: u32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    song_id: &'a str,
    /// queued, download, decode, separate, align
    step: &'a str,
}

/// Makes the song's recording. Raw body, little endian: u32 header length, the header (JSON,
/// `PrepareHeader`), an uploaded file's bytes (`size` of them, for an `upload` source), then the
/// tab rendered by alphaTab as 16-bit mono samples. Emits
/// `song-audio-progress` per step and resolves to the new `recording.json`. An earlier recording
/// is only replaced once the new one is complete.
#[tauri::command]
pub async fn song_audio_prepare(app: AppHandle, request: Request<'_>) -> Result<Value, String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Expected a raw body.".into());
    };
    let (header, upload, tab) = parse_prepare_body(body)?;
    let dir = song_dir(&app, &header.song_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SongAudioState>();
        let progress = |step: &str| {
            let _ = app.emit(
                PROGRESS_EVENT,
                Progress {
                    song_id: &header.song_id,
                    step,
                },
            );
        };
        progress("queued");
        let _one_at_a_time = state.0.lock().unwrap_or_else(|e| e.into_inner());
        let work = dir.join(".work");
        let _ = fs::remove_dir_all(&work);
        let result = prepare(&dir, &work, &header, &upload, &tab, &progress);
        let _ = fs::remove_dir_all(&work);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

fn parse_prepare_body(body: &[u8]) -> Result<(PrepareHeader, Vec<u8>, Vec<u8>), String> {
    let len = body
        .get(..4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
        .ok_or("The request is empty.")?;
    let json = body
        .get(4..4 + len)
        .ok_or("The request header is cut short.")?;
    let header: PrepareHeader =
        serde_json::from_slice(json).map_err(|e| format!("Bad request header: {e}"))?;
    let rest = &body[4 + len..];
    let upload_len = match &header.source {
        Source::Upload { size, .. } => usize::try_from(*size).map_err(|e| e.to_string())?,
        _ => 0,
    };
    let upload = rest
        .get(..upload_len)
        .ok_or("The audio file is cut short.")?
        .to_vec();
    let tab = rest[upload_len..].to_vec();
    if tab.len() < 2 || tab.len() % 2 != 0 {
        return Err("The tab render is missing.".into());
    }
    Ok((header, upload, tab))
}

fn prepare(
    dir: &Path,
    work: &Path,
    header: &PrepareHeader,
    upload: &[u8],
    tab: &[u8],
    progress: &dyn Fn(&str),
) -> Result<Value, String> {
    let tools = song_audio_tools();
    if !tools.ffmpeg || !tools.separator || !tools.aligner {
        return Err("The separation tools are not installed. Run tools/backing/install.sh in the RiffStreak repo.".into());
    }
    fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let root = tools_root();
    let scripts = root.join("scripts");
    fs::create_dir_all(&scripts).map_err(|e| e.to_string())?;
    fs::write(scripts.join("separate.py"), SEPARATE_PY).map_err(|e| e.to_string())?;
    fs::write(scripts.join("align.py"), ALIGN_PY).map_err(|e| e.to_string())?;

    let tab_wav = work.join("tab.wav");
    fs::write(&tab_wav, wav_bytes(header.tab_sample_rate, 1, tab)).map_err(|e| e.to_string())?;
    let bars_json = work.join("bars.json");
    fs::write(
        &bars_json,
        serde_json::to_vec(&json!({ "bars": header.bars })).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    let source = match &header.source {
        Source::Youtube { id, .. } => {
            progress("download");
            if !tools.yt_dlp {
                return Err("yt-dlp is not installed (brew install yt-dlp).".into());
            }
            let out = command("yt-dlp")
                .args(["--no-warnings", "--no-playlist", "-f", "bestaudio", "-o"])
                .arg(work.join("source.%(ext)s"))
                .arg(format!("https://www.youtube.com/watch?v={id}"))
                .output()
                .map_err(|e| format!("yt-dlp could not start: {e}"))?;
            check(&out, "The download failed")?;
            fs::read_dir(work)
                .map_err(|e| e.to_string())?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .find(|p| p.file_stem().is_some_and(|s| s == "source"))
                .ok_or("The download left no audio file.")?
        }
        Source::Upload { name, .. } => {
            let ext = Path::new(name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("audio");
            let ext: String = ext
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .take(8)
                .collect();
            let to = work.join(format!("source.{ext}"));
            fs::write(&to, upload).map_err(|e| e.to_string())?;
            to
        }
        Source::File { path } => {
            let from = PathBuf::from(path);
            let ext = from.extension().and_then(|e| e.to_str()).unwrap_or("audio");
            let to = work.join(format!("source.{ext}"));
            fs::copy(&from, &to).map_err(|e| format!("{}: {e}", from.display()))?;
            to
        }
    };

    progress("decode");
    let original = work.join("original.flac");
    let out = command("ffmpeg")
        .args(["-v", "error", "-y", "-i"])
        .arg(&source)
        .args([
            "-vn",
            "-ar",
            &SAMPLE_RATE.to_string(),
            "-ac",
            "2",
            "-c:a",
            "flac",
            "-sample_fmt",
            "s16",
            // ffmpeg 9 keeps an MP3's odd frame sizes (27 samples), which WebKit cannot decode.
            "-frame_size",
            "4096",
        ])
        .arg(&original)
        .output()
        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
    check(&out, "The audio could not be decoded")?;
    let _ = fs::remove_file(&source);

    progress("separate");
    let out = command(&root.join("venv/bin/python").to_string_lossy())
        .arg("-I")
        .arg(scripts.join("separate.py"))
        .arg(&original)
        .arg("--out")
        .arg(work)
        .output()
        .map_err(|e| format!("The separator could not start: {e}"))?;
    check(&out, "The separation failed")?;
    let separation = last_json(&out.stdout).unwrap_or(Value::Null);

    progress("align");
    let sync_json = work.join("sync.json");
    let out = command(&root.join("align-venv/bin/python").to_string_lossy())
        .arg("-I")
        .arg(scripts.join("align.py"))
        .arg(&tab_wav)
        .arg(&bars_json)
        .arg(&original)
        .arg(&sync_json)
        .output()
        .map_err(|e| format!("The aligner could not start: {e}"))?;
    check(&out, "The alignment failed")?;
    let alignment = last_json(&out.stdout).unwrap_or(Value::Null);
    let sync_points: Value =
        serde_json::from_slice(&fs::read(&sync_json).map_err(|e| e.to_string())?)
            .map_err(|e| format!("sync.json: {e}"))?;

    let created_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let info = json!({
      "version": 1,
      "songId": header.song_id,
      "createdAtMs": created_ms as u64,
      "source": header.source,
      "durationMs": alignment["recordingMs"],
      "separation": separation,
      "alignment": alignment,
      "syncPoints": sync_points,
    });
    fs::write(
        work.join("recording.json"),
        serde_json::to_vec_pretty(&info).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    // Complete: put the files in place of the earlier recording.
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for name in [
        "original.flac",
        "no-guitar.flac",
        "guitar.flac",
        "recording.json",
    ] {
        let to = dir.join(name);
        let _ = fs::remove_file(&to);
        fs::rename(work.join(name), &to).map_err(|e| format!("{name}: {e}"))?;
    }
    Ok(info)
}

fn check(out: &Output, what: &str) -> Result<(), String> {
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("{what}: {}", last_lines(&out.stderr, 4)))
    }
}

/// The end of a tool's error output (tracebacks end with the actual error).
fn last_lines(bytes: &[u8], n: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    lines[lines.len().saturating_sub(n)..].join(" · ")
}

/// The scripts end their output with one JSON line.
fn last_json(stdout: &[u8]) -> Option<Value> {
    String::from_utf8_lossy(stdout)
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| l.starts_with('{'))
        .and_then(|l| serde_json::from_str(l).ok())
}

/// 16-bit PCM WAV around `samples` (little endian, already interleaved).
fn wav_bytes(sample_rate: u32, channels: u16, samples: &[u8]) -> Vec<u8> {
    let block_align = channels * 2;
    let mut out = Vec::with_capacity(44 + samples.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + samples.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * u32::from(block_align)).to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(samples.len() as u32).to_le_bytes());
    out.extend_from_slice(samples);
    out
}

/// One of the recording's files as stored (FLAC), for alphaTab's backing-track player.
#[tauri::command]
pub async fn song_audio_file(
    app: AppHandle,
    song_id: String,
    which: String,
) -> Result<Response, String> {
    let path = song_dir(&app, &song_id)?.join(file_name(&which)?);
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(Response::new(bytes))
}

/// Mixes kept besides the one without the guitar (always kept): a new one deletes the oldest.
const KEPT_MIXES: usize = 3;
/// One mix at a time: a mix being made is not deleted by another.
static MIXING: Mutex<()> = Mutex::new(());

/// Makes `mix-<percent>` (see `file_name`) when it is not there yet: no-guitar.flac back at the
/// original's level plus guitar.flac at `percent`, on the recording's time axis. A limiter keeps
/// the peaks under full scale, as the original's master limiter did.
#[tauri::command]
pub async fn song_audio_mix(app: AppHandle, song_id: String, percent: u8) -> Result<(), String> {
    let dir = song_dir(&app, &song_id)?;
    if percent > 99 {
        return Err(format!("Invalid guitar level: {percent}%"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _one = MIXING.lock().unwrap_or_else(|e| e.into_inner());
        make_mix(&dir, percent)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn make_mix(dir: &Path, percent: u8) -> Result<(), String> {
    let path = dir.join(mix_file_name(percent));
    if path.is_file() {
        // Newest again, so the next mixes do not delete it first.
        let _ = fs::File::options()
            .append(true)
            .open(&path)
            .and_then(|f| f.set_modified(SystemTime::now()));
        return Ok(());
    }
    let temp = path.with_extension("flac.part");
    let out = command("ffmpeg")
        .args(["-v", "error", "-y", "-i"])
        .arg(dir.join("no-guitar.flac"))
        .arg("-i")
        .arg(dir.join("guitar.flac"))
        .args([
            "-filter_complex",
            &mix_filter(backing_scale(dir), percent),
            "-ar",
            &SAMPLE_RATE.to_string(),
            "-ac",
            "2",
            "-c:a",
            "flac",
            "-sample_fmt",
            "s16",
            "-frame_size",
            "4096",
            "-f",
            "flac",
        ])
        .arg(&temp)
        .output()
        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
    if let Err(e) = check(&out, "The guitar could not be mixed in") {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    fs::rename(&temp, &path).map_err(|e| e.to_string())?;
    prune_mixes(dir, KEPT_MIXES);
    Ok(())
}

fn mix_filter(backing_scale: f64, percent: u8) -> String {
    // latency=1: no delay from the limiter's lookahead; level=0: no make-up gain.
    format!(
        "[0:a]volume={:.6}[b];[1:a]volume={:.2}[g];\
         [b][g]amix=inputs=2:duration=longest:normalize=0,\
         alimiter=limit=0.97:level=0:latency=1",
        1.0 / backing_scale,
        f64::from(percent) / 100.0
    )
}

/// Deletes all but the `keep` newest mixes (the one without the guitar stays), and the first
/// mixes (mix-NN.flac).
fn prune_mixes(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut mixes: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            let Some(stem) = name.strip_suffix(".flac") else {
                return false;
            };
            if mix_percent(stem).is_some() {
                let _ = fs::remove_file(e.path());
                return false;
            }
            stem.strip_prefix("guitar-at-")
                .and_then(|p| mix_percent(&format!("mix-{p}")))
                .is_some_and(|p| p > 0)
        })
        .map(|e| {
            let modified = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            (modified, e.path())
        })
        .collect();
    mixes.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in mixes.into_iter().skip(keep) {
        let _ = fs::remove_file(path);
    }
}

/// `start_ms..end_ms` of one of the files as the practice page plays it at `speed` (pitch kept),
/// as 16-bit stereo samples at `sample_rate`: a take's backing without the metronome.
#[tauri::command]
pub async fn song_audio_segment(
    app: AppHandle,
    song_id: String,
    which: String,
    start_ms: f64,
    end_ms: f64,
    speed: f64,
    sample_rate: u32,
) -> Result<Response, String> {
    let path = song_dir(&app, &song_id)?.join(file_name(&which)?);
    let valid = end_ms.is_finite()
        && start_ms.is_finite()
        && end_ms > start_ms
        && speed.is_finite()
        && speed > 0.0;
    if !valid || sample_rate == 0 {
        return Err("Invalid segment.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = command("ffmpeg");
        cmd.args([
            "-v",
            "error",
            "-ss",
            &format!("{:.4}", start_ms.max(0.0) / 1000.0),
        ])
        .args([
            "-t",
            &format!("{:.4}", (end_ms - start_ms.max(0.0)) / 1000.0),
            "-i",
        ])
        .arg(&path);
        if (speed - 1.0).abs() > 1e-6 {
            cmd.args(["-af", &atempo_chain(speed)]);
        }
        let mut child = cmd
            .args([
                "-ar",
                &sample_rate.to_string(),
                "-ac",
                "2",
                "-f",
                "s16le",
                "-",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("ffmpeg could not start: {e}"))?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or("no output")?
            .read_to_end(&mut bytes)
            .map_err(|e: io::Error| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        check(&out, "The backing could not be cut")?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// ffmpeg's atempo takes 0.5..100 per filter: slower speeds are a chain.
fn atempo_chain(speed: f64) -> String {
    let mut rest = speed;
    let mut parts = Vec::new();
    while rest < 0.5 {
        parts.push("atempo=0.5".to_string());
        rest /= 0.5;
    }
    parts.push(format!("atempo={rest:.6}"));
    parts.join(",")
}

#[tauri::command]
pub async fn song_audio_delete(app: AppHandle, song_id: String) -> Result<(), String> {
    let dir = song_dir(&app, &song_id)?;
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_files_and_the_mixes() {
        assert_eq!(file_name("no-guitar").unwrap(), "no-guitar.flac");
        assert_eq!(file_name("mix-35").unwrap(), "guitar-at-35.flac");
        assert_eq!(file_name("mix-035").unwrap(), "guitar-at-35.flac");
        assert_eq!(file_name("mix-0").unwrap(), "guitar-at-0.flac");
        for bad in ["mix-100", "mix-", "mix-+5", "mix-5.5", "mix-../x", "other"] {
            assert!(file_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn mixes_the_guitar_in_at_its_level_and_keeps_the_newest_mixes() {
        if find_program("ffmpeg").is_none() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("riffstreak-mix-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // Half a second of a 1 kHz tone each.
        for (name, volume) in [("no-guitar.flac", "0.2"), ("guitar.flac", "0.4")] {
            let out = command("ffmpeg")
                .args(["-v", "error", "-f", "lavfi", "-i"])
                .arg(format!(
                    "sine=frequency=1000:sample_rate=44100:duration=0.5,volume={volume}"
                ))
                .args(["-ac", "2", "-c:a", "flac"])
                .arg(dir.join(name))
                .output()
                .unwrap();
            check(&out, "test file").unwrap();
        }
        let peak = |name: &str| -> u16 {
            let out = command("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(dir.join(name))
                .args(["-f", "s16le", "-"])
                .output()
                .unwrap();
            out.stdout
                .chunks_exact(2)
                .map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs())
                .max()
                .unwrap()
        };
        // no-guitar.flac was scaled down to 0.5: the mixes put it back.
        fs::write(
            dir.join("recording.json"),
            r#"{"separation":{"backingScale":0.5}}"#,
        )
        .unwrap();
        fs::write(dir.join("mix-60.flac"), b"a first mix").unwrap();
        make_mix(&dir, 50).unwrap();
        // The tones are in phase: the peaks add up (under the limiter's ceiling).
        let expected =
            2.0 * f64::from(peak("no-guitar.flac")) + 0.5 * f64::from(peak("guitar.flac"));
        let mixed = f64::from(peak("guitar-at-50.flac"));
        assert!((mixed - expected).abs() < 40.0, "{mixed} vs {expected}");

        for percent in [0, 10, 20, 30] {
            std::thread::sleep(std::time::Duration::from_millis(20));
            make_mix(&dir, percent).unwrap();
        }
        let mut left: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("mix-") || n.starts_with("guitar-at-"))
            .collect();
        left.sort();
        assert_eq!(
            left,
            [
                "guitar-at-0.flac",
                "guitar-at-10.flac",
                "guitar-at-20.flac",
                "guitar-at-30.flac"
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn slow_speeds_chain_atempo_filters() {
        assert_eq!(atempo_chain(0.75), "atempo=0.750000");
        assert_eq!(atempo_chain(0.3), "atempo=0.5,atempo=0.600000");
        assert_eq!(atempo_chain(1.25), "atempo=1.250000");
    }

    #[test]
    fn reads_the_prepare_body() {
        let header = br#"{"songId":"abc-1","source":{"kind":"youtube","id":"x","title":"t","channel":"c"},"bars":[],"tabSampleRate":44100}"#;
        let mut body = (header.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(header);
        body.extend_from_slice(&[1, 0, 2, 0]);
        let (h, upload, tab) = parse_prepare_body(&body).unwrap();
        assert!(upload.is_empty());
        assert_eq!(h.song_id, "abc-1");
        assert_eq!(h.tab_sample_rate, 44100);
        assert!(matches!(h.source, Source::Youtube { ref id, .. } if id == "x"));
        assert_eq!(tab, vec![1, 0, 2, 0]);
        assert!(parse_prepare_body(&body[..10]).is_err());

        let header = br#"{"songId":"a","source":{"kind":"upload","name":"song.mp3","size":3},"bars":[],"tabSampleRate":44100}"#;
        let mut body = (header.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(header);
        body.extend_from_slice(&[7, 8, 9, 1, 0]);
        let (_, upload, tab) = parse_prepare_body(&body).unwrap();
        assert_eq!(upload, vec![7, 8, 9]);
        assert!(tab.len() == 2 && tab == vec![1, 0]);
        assert!(parse_prepare_body(&body[..body.len() - 3]).is_err());
    }

    #[test]
    fn finds_the_summary_line() {
        let out = b"....\nsome log\n{\"syncPoints\": 3}\n";
        assert_eq!(last_json(out).unwrap()["syncPoints"], 3);
        assert!(last_json(b"no json").is_none());
    }

    /// The whole preparation on real files (needs the tools):
    /// SONG_AUDIO_SOURCE=<audio file> SONG_AUDIO_TAB=<tab, 16-bit mono 44.1 kHz WAV>
    /// SONG_AUDIO_BARS=<render_tab.mjs bars.json> SONG_AUDIO_OUT=<dir>
    /// cargo test full_preparation -- --ignored --nocapture
    #[test]
    #[ignore]
    fn full_preparation() {
        let var = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k} is not set"));
        let bars: Value =
            serde_json::from_slice(&fs::read(var("SONG_AUDIO_BARS")).unwrap()).unwrap();
        let tab = fs::read(var("SONG_AUDIO_TAB")).unwrap()[44..].to_vec();
        let header = PrepareHeader {
            song_id: "probe".into(),
            source: Source::File {
                path: var("SONG_AUDIO_SOURCE"),
            },
            bars: bars["bars"].clone(),
            tab_sample_rate: 44100,
        };
        let dir = PathBuf::from(var("SONG_AUDIO_OUT"));
        let work = dir.join(".work");
        let started = std::time::Instant::now();
        let info = prepare(&dir, &work, &header, &[], &tab, &|step| {
            println!("step: {step} ({:.0?})", started.elapsed())
        });
        let _ = fs::remove_dir_all(&work);
        let info = info.unwrap();
        println!("separation: {}", info["separation"]);
        println!("alignment: {}", info["alignment"]);
        assert_eq!(
            read_info(&dir).unwrap().unwrap()["syncPoints"],
            info["syncPoints"]
        );
    }

    #[test]
    fn writes_a_wav_header() {
        let wav = wav_bytes(44100, 1, &[0, 0, 1, 0]);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]), 4);
        assert_eq!(wav.len(), 48);
    }
}
