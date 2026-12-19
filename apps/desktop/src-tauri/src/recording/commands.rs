//! Tauri commands for practice recordings. One recording runs at a time; it records Logic Pro, or
//! the app's audio input while Logic Pro is not running.
//!
//! Core Audio setup and the final flush block for a few milliseconds, so the work runs on the
//! blocking pool instead of the async runtime.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

use super::backing;
use super::library::{self, KeptRecording, TakeInfo};
use super::mix::{self, MixGains};
use super::permission::{self, Permission};
use super::{CaptureTarget, InputChoice, Recorder, RETENTION};

/// How long `recording_request_permission` waits for the user to answer the system prompt.
const PERMISSION_PROMPT_TIMEOUT: Duration = Duration::from_secs(120);
const SILENT_DB: f64 = -100.0;

#[derive(Default)]
pub struct RecordingState(Mutex<Option<ActiveRecording>>);

pub struct ActiveRecording {
    session_id: String,
    recorder: Recorder,
    source: TakeSource,
}

/// Where a take's guitar comes from: `{"kind": "logic"}` or `{"kind": "input", "name": ...}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TakeSource {
    /// What Logic Pro plays: the processed tone.
    Logic,
    /// The audio input the practice page listens to (named as Core Audio names it), while Logic
    /// Pro is not running.
    Input { name: String },
}

impl ActiveRecording {
    fn started(&self) -> RecordingStarted {
        let format = self.recorder.format();
        RecordingStarted {
            session_id: self.session_id.clone(),
            path: self.recorder.path().to_path_buf(),
            sample_rate: format.sample_rate,
            channels: format.channels,
            source: self.source.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSupport {
    /// This macOS can record another app (14.2 or later).
    supported: bool,
    permission: Permission,
    logic_running: bool,
    /// Logic Pro is sending audio to an output right now.
    logic_playing: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStarted {
    session_id: String,
    path: PathBuf,
    sample_rate: u32,
    channels: u16,
    source: TakeSource,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    session_id: String,
    elapsed_secs: f64,
    recorded_secs: f64,
    /// Loudest sample since the previous status call, in dBFS (-100 = silence).
    level_db: f64,
    dropped_frames: u64,
    /// Core Audio is calling the recorder. False a second after start means nothing is coming.
    receiving: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSummary {
    session_id: String,
    path: PathBuf,
    duration_secs: f64,
    sample_rate: u32,
    channels: u16,
    peak_db: f64,
    dropped_frames: u64,
    source: TakeSource,
    /// No audible guitar was recorded: Logic (or the input) played nothing, or a permission is
    /// missing.
    silent: bool,
    /// RiffStreak's own output (backing track, metronome, count-in) was recorded and audible,
    /// so a "with backing" mix exists.
    has_backing: bool,
}

/// Below the 16-bit file's smallest step (about -90 dBFS), so the saved file would be all zeros.
/// Logic's idle noise floor (around -140 dBFS) counts as silence.
const SILENCE_DB: f64 = -90.0;

/// RiffStreak's output quieter than this throughout counts as no backing (nothing played).
const BACKING_MIN_DB: f64 = -70.0;

/// Loudest of `channels` in a recording's per-channel peaks (0 when it has no such channels).
fn stem_peak(peaks: &[f32], channels: std::ops::Range<usize>) -> f32 {
    peaks.get(channels).map_or(0.0, |stem| stem.iter().copied().fold(0.0, f32::max))
}

fn to_db(peak: f32) -> f64 {
    if peak > 0.0 {
        (20.0 * f64::from(peak).log10()).max(SILENT_DB)
    } else {
        SILENT_DB
    }
}

/// Temporary recordings live in the cache folder: everything there may be deleted.
pub fn recordings_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("recordings"))
        .map_err(|err| format!("Could not find the cache folder: {err}"))
}

/// Kept recordings live in the app's data folder.
pub fn library_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("recordings"))
        .map_err(|err| format!("Could not find the app data folder: {err}"))
}

/// Deletes unkept recordings older than RETENTION, off the main thread.
pub fn delete_stale_on_startup(app: &AppHandle) {
    let Ok(dir) = recordings_dir(app) else {
        return;
    };
    std::thread::spawn(move || {
        let deleted = super::delete_stale_recordings(&dir, RETENTION);
        if deleted > 0 {
            log::info!("Deleted {deleted} practice recording(s) older than 24 hours");
        }
    });
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| format!("Recording task failed: {err}"))?
}

fn summarize(active: ActiveRecording) -> Result<RecordingSummary, String> {
    let summary = active.recorder.stop()?;
    Ok(RecordingSummary {
        session_id: active.session_id,
        duration_secs: summary.duration_secs(),
        sample_rate: summary.format.sample_rate,
        channels: summary.format.channels,
        peak_db: to_db(summary.peak),
        dropped_frames: summary.capture.dropped_frames,
        source: active.source,
        silent: to_db(stem_peak(&summary.channel_peaks, mix::GUITAR_CHANNELS)) <= SILENCE_DB,
        has_backing: to_db(stem_peak(&summary.channel_peaks, mix::APP_CHANNELS)) > BACKING_MIN_DB,
        path: summary.path,
    })
}

/// (supported, Logic Pro running, Logic Pro playing).
#[cfg(target_os = "macos")]
fn logic_pro_state() -> Result<(bool, bool, bool), String> {
    use super::process_tap;
    if !process_tap::is_supported() {
        return Ok((false, false, false));
    }
    let logic: Vec<_> = process_tap::list_processes()?
        .into_iter()
        .filter(|p| p.bundle_id == super::LOGIC_PRO_BUNDLE_ID)
        .collect();
    Ok((true, !logic.is_empty(), logic.iter().any(|p| p.is_running_output)))
}

#[cfg(not(target_os = "macos"))]
fn logic_pro_state() -> Result<(bool, bool, bool), String> {
    Ok((false, false, false))
}

#[tauri::command]
pub async fn recording_support() -> Result<RecordingSupport, String> {
    blocking(|| {
        let (supported, logic_running, logic_playing) = logic_pro_state()?;
        Ok(RecordingSupport { supported, permission: permission::status(), logic_running, logic_playing })
    })
    .await
}

#[tauri::command]
pub async fn recording_request_permission() -> Result<Permission, String> {
    blocking(|| Ok(permission::request(PERMISSION_PROMPT_TIMEOUT))).await
}

/// Opens System Settings at Privacy & Security > Screen & System Audio Recording, where a denied
/// permission can be turned back on.
#[tauri::command]
pub async fn recording_open_privacy_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("Could not open System Settings: {err}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Only available on macOS.".into())
    }
}

/// Starts recording the take `session_id`: what Logic Pro plays while it runs, otherwise the
/// audio input `input` (the one the practice page listens to). Calling it again for the same
/// session returns the running recording; a recording of another session is finished first (and
/// kept until it expires like any other).
#[tauri::command]
pub async fn recording_start(
    app: AppHandle,
    session_id: String,
    input: Option<InputChoice>,
) -> Result<RecordingStarted, String> {
    blocking(move || {
        let dir = recordings_dir(&app)?;
        let state = app.state::<RecordingState>();
        let mut slot = state.0.lock().map_err(|_| "Recording state is unavailable.")?;
        if let Some(active) = slot.as_ref().filter(|active| active.session_id == session_id) {
            return Ok(active.started());
        }
        if let Some(previous) = slot.take() {
            if let Err(err) = summarize(previous) {
                log::warn!("Finishing the previous recording failed: {err}");
            }
        }
        let active = start_take(&dir, session_id, input.as_ref())?;
        let started = active.started();
        *slot = Some(active);
        Ok(started)
    })
    .await
}

/// The guitar from Logic Pro when it runs, otherwise from `input`; then what RiffStreak plays
/// (backing track, metronome, count-in) when the permission allows.
fn start_take(
    dir: &Path,
    session_id: String,
    input: Option<&InputChoice>,
) -> Result<ActiveRecording, String> {
    let permission = permission::status();
    let logic = CaptureTarget::logic_pro();
    let input = match input {
        Some(input) if !logic.is_running() => input,
        _ => {
            if permission == Permission::Denied {
                return Err(PERMISSION_DENIED.into());
            }
            let stems = [logic, CaptureTarget::this_app()];
            let recorder = super::start_app_recording(&stems, dir, &session_id)?;
            return Ok(ActiveRecording { session_id, recorder, source: TakeSource::Logic });
        }
    };
    // Without the permission the input is still recorded, only without the backing track.
    let backing = (permission != Permission::Denied).then(CaptureTarget::this_app);
    let (recorder, name) = super::start_input_recording(input, backing.as_ref(), dir, &session_id)?;
    Ok(ActiveRecording { session_id, recorder, source: TakeSource::Input { name } })
}

const PERMISSION_DENIED: &str = "RiffStreak may not record system audio. Allow it in System \
                                 Settings > Privacy & Security > Screen & System Audio Recording.";

/// The running recording, or None.
#[tauri::command]
pub async fn recording_status(app: AppHandle) -> Result<Option<RecordingStatus>, String> {
    blocking(move || {
        let state = app.state::<RecordingState>();
        let slot = state.0.lock().map_err(|_| "Recording state is unavailable.")?;
        Ok(slot.as_ref().map(|active| {
            let status = active.recorder.status();
            let sample_rate = f64::from(active.recorder.format().sample_rate);
            RecordingStatus {
                session_id: active.session_id.clone(),
                elapsed_secs: status.elapsed.as_secs_f64(),
                recorded_secs: status.frames_written as f64 / sample_rate,
                level_db: to_db(status.recent_peak),
                dropped_frames: status.capture.dropped_frames,
                receiving: status.capture.callbacks > 0,
            }
        }))
    })
    .await
}

/// Finishes the running recording and closes its file. None when nothing was recording.
#[tauri::command]
pub async fn recording_stop(app: AppHandle) -> Result<Option<RecordingSummary>, String> {
    blocking(move || {
        let state = app.state::<RecordingState>();
        let active = state.0.lock().map_err(|_| "Recording state is unavailable.")?.take();
        active.map(summarize).transpose()
    })
    .await
}

/// Keeps the mix with `gains` of the finished take recorded at `path` (from `recording_stop`):
/// converts it to AAC in the library under `name` with the take's details.
#[tauri::command]
pub async fn recording_keep(
    app: AppHandle,
    path: PathBuf,
    name: String,
    take: TakeInfo,
    gains: MixGains,
) -> Result<KeptRecording, String> {
    blocking(move || {
        ensure_not_recording(&app, &path)?;
        library::keep(&recordings_dir(&app)?, &path, &library_dir(&app)?, &name, take, gains)
    })
    .await
}

/// The file being written right now cannot be played or kept yet.
fn ensure_not_recording(app: &AppHandle, path: &Path) -> Result<(), String> {
    let state = app.state::<RecordingState>();
    let recording_now = state
        .0
        .lock()
        .map_err(|_| "Recording state is unavailable.")?
        .as_ref()
        .is_some_and(|active| active.recorder.path() == path);
    if recording_now {
        Err("This take is still being recorded.".into())
    } else {
        Ok(())
    }
}

/// The mix with `gains` of an unkept take as a stereo WAV, raw bytes for a Blob URL: listening before
/// "Save Audio".
#[tauri::command]
pub async fn recording_take_audio(
    app: AppHandle,
    path: PathBuf,
    gains: MixGains,
) -> Result<Response, String> {
    blocking(move || {
        ensure_not_recording(&app, &path)?;
        let wav = library::checked_temp_wav(&recordings_dir(&app)?, &path)?;
        let bytes =
            mix::mix_bytes(&wav, &gains).map_err(|err| format!("Could not read the take: {err}"))?;
        Ok(Response::new(bytes))
    })
    .await
}

/// What `recording_replace_backing` left in the take.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackingReplaced {
    /// The take still has more than the guitar.
    has_backing: bool,
    /// Stems the take holds besides the guitar: those sent, in order, or none.
    stems: usize,
}

/// Puts the backing rendered again without the metronome, in stems, in place of a finished take's
/// recorded app stem (backing, metronome and count-in), or drops the stem when nothing was
/// rendered or it could not be placed.
///
/// Raw body, little endian: u32 path length, the take's path (UTF-8), then each stem (at most
/// `mix::MAX_STEMS`): f32 its gain in what the take played (0: not heard), u32 frames of the
/// first pass, u32 frames of the loop pass (0 for a take that does not loop), then its 16-bit
/// stereo samples at the take's rate. No stem: the take keeps the guitar only.
#[tauri::command]
pub async fn recording_replace_backing(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<BackingReplaced, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("Expected the rendered backing as raw bytes.".into());
    };
    let (path, stems) = parse_backing_body(body)?;
    blocking(move || {
        ensure_not_recording(&app, &path)?;
        let wav = library::checked_temp_wav(&recordings_dir(&app)?, &path)?;
        let fail = |err: std::io::Error| format!("Could not update the take: {err}");
        let dropped = || BackingReplaced { has_backing: false, stems: 0 };
        if stems.is_empty() {
            backing::remove(&wav).map_err(fail)?;
            return Ok(dropped());
        }
        match backing::replace(&wav, &stems).map_err(fail)? {
            Some(replaced) => {
                log::info!(
                    "Backing re-rendered without the metronome: {} stem(s), {} pass(es), gain {:.2}",
                    stems.len(),
                    replaced.pass_starts.len(),
                    replaced.gain
                );
                Ok(BackingReplaced { has_backing: true, stems: stems.len() })
            }
            None => {
                // Better no backing than one with the metronome the player did not want kept.
                log::warn!("The rendered backing was not found in the take; keeping the guitar only");
                backing::remove(&wav).map_err(fail)?;
                Ok(dropped())
            }
        }
    })
    .await
}

fn parse_backing_body(body: &[u8]) -> Result<(PathBuf, Vec<backing::Stem>), String> {
    let invalid = || "The rendered backing is malformed.".to_string();
    let word_at = |at: usize| -> Result<[u8; 4], String> {
        Ok(body.get(at..at + 4).ok_or_else(invalid)?.try_into().unwrap())
    };
    let u32_at = |at: usize| -> Result<usize, String> { Ok(u32::from_le_bytes(word_at(at)?) as usize) };
    let samples_at = |at: usize, frames: usize| -> Result<Vec<i16>, String> {
        let bytes = body.get(at..at + frames * 4).ok_or_else(invalid)?;
        Ok(bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect())
    };
    let path_len = u32_at(0)?;
    let path = body.get(4..4 + path_len).ok_or_else(invalid)?;
    let path = PathBuf::from(std::str::from_utf8(path).map_err(|_| invalid())?);
    let mut at = 4 + path_len;
    let mut stems = Vec::new();
    while at < body.len() {
        if stems.len() == mix::MAX_STEMS {
            return Err(invalid());
        }
        let played = f32::from_le_bytes(word_at(at)?);
        let (first_frames, loop_frames) = (u32_at(at + 4)?, u32_at(at + 8)?);
        at += 12;
        let first = samples_at(at, first_frames)?;
        at += first_frames * 4;
        let looped = samples_at(at, loop_frames)?;
        at += loop_frames * 4;
        let played = if played.is_finite() { played.max(0.0) } else { 0.0 };
        let render = backing::Render { first, looped: Some(looped).filter(|l| !l.is_empty()) };
        stems.push(backing::Stem { render, played });
    }
    Ok((path, stems))
}

#[tauri::command]
pub async fn recording_list(app: AppHandle) -> Result<Vec<KeptRecording>, String> {
    blocking(move || Ok(library::list(&library_dir(&app)?))).await
}

/// The kept recording's audio (AAC in MPEG-4), as raw bytes for a Blob URL.
#[tauri::command]
pub async fn recording_audio(app: AppHandle, id: String) -> Result<Response, String> {
    blocking(move || {
        let path = library::audio_path(&library_dir(&app)?, &id)?;
        let bytes = std::fs::read(path).map_err(|err| format!("Could not read the recording: {err}"))?;
        Ok(Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn recording_reveal(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        crate::share::reveal(&library::audio_path(&library_dir(&app)?, &id)?);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn recording_delete(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || library::delete(&library_dir(&app)?, &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_convert_to_dbfs() {
        assert_eq!(to_db(0.0), SILENT_DB);
        assert_eq!(to_db(1.0), 0.0);
        assert!((to_db(0.5) - -6.0206).abs() < 1e-3);
        assert_eq!(to_db(1e-9), SILENT_DB);
    }

    #[test]
    fn parses_the_rendered_backing_body() {
        let path = "/cache/recordings/session-a-1.wav";
        let mut body = (path.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(path.as_bytes());
        let mut stem = |played: f32, first: &[i16], looped: &[i16]| {
            body.extend_from_slice(&played.to_le_bytes());
            body.extend_from_slice(&(first.len() as u32 / 2).to_le_bytes());
            body.extend_from_slice(&(looped.len() as u32 / 2).to_le_bytes());
            for sample in first.iter().chain(looped) {
                body.extend_from_slice(&sample.to_le_bytes());
            }
        };
        stem(1.0, &[1, -2, 3, -4], &[]);
        stem(0.25, &[5, 6], &[7, 8]);
        let (parsed, stems) = parse_backing_body(&body).unwrap();
        assert_eq!(parsed, PathBuf::from(path));
        assert_eq!(
            stems,
            vec![
                backing::Stem {
                    render: backing::Render { first: vec![1, -2, 3, -4], looped: None },
                    played: 1.0
                },
                backing::Stem {
                    render: backing::Render { first: vec![5, 6], looped: Some(vec![7, 8]) },
                    played: 0.25
                },
            ]
        );
        let path_only = 4 + path.len();
        assert_eq!(parse_backing_body(&body[..path_only]).unwrap().1, vec![]);
        assert!(parse_backing_body(&body[..body.len() - 1]).is_err());
        assert!(parse_backing_body(&[9, 0, 0, 0, b'x']).is_err());
    }

    #[test]
    fn take_sources_serialize_for_the_web_view() {
        let json = |source: TakeSource| serde_json::to_string(&source).unwrap();
        assert_eq!(json(TakeSource::Logic), r#"{"kind":"logic"}"#);
        assert_eq!(
            json(TakeSource::Input { name: "UMC202HD 192k".into() }),
            r#"{"kind":"input","name":"UMC202HD 192k"}"#
        );
    }

    #[test]
    fn input_choices_deserialize_from_the_web_view() {
        let choice: InputChoice =
            serde_json::from_str(r#"{"deviceName":"UMC202HD 192k","channel":"right"}"#).unwrap();
        assert_eq!(choice.device_name.as_deref(), Some("UMC202HD 192k"));
        assert_eq!(choice.channel, super::super::InputChannel::Right);
        let default: InputChoice = serde_json::from_str(r#"{"deviceName":"","channel":"mix"}"#).unwrap();
        assert_eq!(default.device_name.as_deref(), Some(""));
    }
}
