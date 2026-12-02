//! Practice-session recording: what Logic Pro plays during a session (the processed guitar
//! tone) is captured into a temporary WAV. The session report offers to keep it; files that are
//! not kept are deleted `RETENTION` after they were last written.
//!
//! macOS pipeline: `process_tap` (Core Audio real-time thread) -> lock-free ring -> `recorder`
//! (writer thread) -> `wav`. Other platforms report recording as unsupported.

pub mod commands;
pub mod library;
pub mod permission;
#[cfg(target_os = "macos")]
pub mod process_tap;
pub mod recorder;
pub mod wav;

use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub use recorder::{Recorder, RecorderStatus, RecorderSummary};

pub const LOGIC_PRO_BUNDLE_ID: &str = "com.apple.logic10";

/// Unkept recordings are deleted this long after they were last written.
pub const RETENTION: Duration = Duration::from_secs(24 * 60 * 60);

/// Audio the ring between the IO thread and the writer can hold before frames are dropped.
#[cfg(target_os = "macos")]
const RING_SECONDS: f64 = 4.0;

const FILE_PREFIX: &str = "session-";
const FILE_EXTENSION: &str = ".wav";

/// Which app to record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureTarget {
    BundleId(String),
    /// For apps without a bundle (command-line tools), e.g. `afplay` in a test.
    Pid(i32),
}

impl CaptureTarget {
    pub fn logic_pro() -> Self {
        Self::BundleId(LOGIC_PRO_BUNDLE_ID.into())
    }

    #[cfg(target_os = "macos")]
    fn not_running_message(&self) -> String {
        match self {
            Self::BundleId(id) if id == LOGIC_PRO_BUNDLE_ID => {
                "Logic Pro is not running. Open it to record your tone.".into()
            }
            Self::BundleId(id) => format!("No running app with the bundle ID {id} plays audio."),
            Self::Pid(pid) => format!("Process {pid} has not opened audio."),
        }
    }
}

/// Starts recording what `target` plays into a new WAV in `dir`.
pub fn start_app_recording(
    target: &CaptureTarget,
    dir: &Path,
    session_id: &str,
) -> Result<Recorder, String> {
    #[cfg(target_os = "macos")]
    {
        let processes: Vec<u32> = process_tap::list_processes()?
            .into_iter()
            .filter(|process| match target {
                CaptureTarget::BundleId(id) => process.bundle_id == *id,
                CaptureTarget::Pid(pid) => process.pid == *pid,
            })
            .map(|process| process.object_id)
            .collect();
        if processes.is_empty() {
            return Err(target.not_running_message());
        }
        std::fs::create_dir_all(dir)
            .map_err(|err| format!("Could not create the recordings folder: {err}"))?;
        // Also expire old takes here, for an app that stays open for days.
        delete_stale_recordings(dir, RETENTION);
        let path = dir.join(recording_file_name(session_id, unix_millis()));
        let (capture, consumer, format) =
            process_tap::ProcessTapCapture::start(&processes, RING_SECONDS)?;
        Recorder::start(Box::new(capture), consumer, format, path)
            .map_err(|err| format!("Could not create the recording file: {err}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (target, dir, session_id);
        Err("Recording what Logic Pro plays is only available on macOS.".into())
    }
}

#[cfg(target_os = "macos")]
fn unix_millis() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// `session-<id>-<unix ms>.wav`, with the id reduced to ASCII letters, digits, `-` and `_`.
pub fn recording_file_name(session_id: &str, unix_ms: u128) -> String {
    let id: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(64)
        .collect();
    let id = id.trim_matches('-');
    let id = if id.is_empty() { "unknown" } else { id };
    format!("{FILE_PREFIX}{id}-{unix_ms}{FILE_EXTENSION}")
}

/// Deletes recordings in `dir` last written more than `max_age` ago. Only touches files named
/// like `recording_file_name`. Returns how many were deleted.
pub fn delete_stale_recordings(dir: &Path, max_age: Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let now = SystemTime::now();
    entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with(FILE_PREFIX) && name.ends_with(FILE_EXTENSION)
        })
        .filter(|entry| {
            let modified = entry.metadata().and_then(|m| m.modified());
            matches!(modified.map(|m| now.duration_since(m)), Ok(Ok(age)) if age > max_age)
        })
        .filter(|entry| std::fs::remove_file(entry.path()).is_ok())
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{File, FileTimes};

    #[test]
    fn file_names_are_safe_and_unique_per_start() {
        assert_eq!(recording_file_name("abc-123", 42), "session-abc-123-42.wav");
        assert_eq!(recording_file_name("../../etc", 1), "session-etc-1.wav");
        assert_eq!(recording_file_name("", 1), "session-unknown-1.wav");
    }

    #[test]
    fn deletes_only_old_recordings() {
        let dir = std::env::temp_dir().join(format!("riffstreak-cleanup-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("session-a-1.wav");
        let fresh = dir.join("session-b-2.wav");
        let other = dir.join("notes.wav");
        for path in [&old, &fresh, &other] {
            File::create(path).unwrap();
        }
        let two_days_ago = SystemTime::now() - Duration::from_secs(48 * 60 * 60);
        for path in [&old, &other] {
            File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(two_days_ago))
                .unwrap();
        }
        assert_eq!(delete_stale_recordings(&dir, RETENTION), 1);
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(other.exists(), "files the recorder did not name are left alone");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
