//! Recordings the user kept ("Save Audio" in the session report).
//!
//! Keeping a take converts its temporary WAV to AAC (.m4a, about 2 MB a minute) in the library
//! folder and writes a JSON file next to it with what the take was: song, date, accuracy. The
//! library lives on this computer only, in both data modes, so the database schema is untouched.
//!
//!   <library>/Song Title – 2 Dec 2026, 21.14.m4a
//!   <library>/Song Title – 2 Dec 2026, 21.14.json

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::mix::{self, Mix, MixGains};
use super::wav;

const AUDIO_EXTENSION: &str = "m4a";
const META_EXTENSION: &str = "json";
const META_VERSION: u32 = 1;
const MAX_NAME_CHARS: usize = 120;

/// What the frontend knows about the take (copied from its session report).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeInfo {
    pub song_id: Option<String>,
    pub song_title: String,
    pub artist: Option<String>,
    /// ISO time the take started (SessionReport.startedAt).
    pub take_started_at: String,
    pub accuracy_pct: Option<f64>,
    pub mode: Option<String>,
    pub speed: Option<f64>,
    /// Inclusive score bar range, None for the whole song.
    pub bar_range: Option<[u32; 2]>,
}

/// The JSON file next to each kept recording.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetaFile {
    version: u32,
    kept_at_ms: u64,
    duration_secs: f64,
    /// Missing in files from before mixes existed: those are the guitar alone.
    #[serde(default)]
    mix: Mix,
    /// The gain of each stem it was mixed with; missing in files from before the stems.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gains: Option<MixGains>,
    #[serde(flatten)]
    take: TakeInfo,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptRecording {
    /// File name without extension; identifies the recording in the other commands.
    pub id: String,
    pub file_name: String,
    pub kept_at_ms: u64,
    pub duration_secs: f64,
    pub mix: Mix,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gains: Option<MixGains>,
    #[serde(flatten)]
    pub take: TakeInfo,
}

/// A file name from the user's song title: no path separators or characters Finder or Windows
/// refuse, at most MAX_NAME_CHARS characters.
pub fn safe_file_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => ' ',
            c => c,
        })
        .take(MAX_NAME_CHARS)
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim();
    if trimmed.is_empty() {
        "Practice recording".into()
    } else {
        trimmed.to_string()
    }
}

/// `stem`, else `stem 2`, `stem 3`, ... whichever has neither an audio nor a meta file yet.
fn unique_stem(dir: &Path, stem: &str) -> String {
    let free = |s: &str| {
        !dir.join(format!("{s}.{AUDIO_EXTENSION}")).exists()
            && !dir.join(format!("{s}.{META_EXTENSION}")).exists()
    };
    if free(stem) {
        return stem.to_string();
    }
    (2..10_000)
        .map(|i| format!("{stem} {i}"))
        .find(|s| free(s))
        .unwrap_or_else(|| format!("{stem} {}", now_ms()))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The audio file of recording `id`, which must be a plain name inside `dir`.
pub fn audio_path(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.contains(['/', '\\']) || id.starts_with('.') {
        return Err("Unknown recording.".into());
    }
    let path = dir.join(format!("{id}.{AUDIO_EXTENSION}"));
    if path.is_file() {
        Ok(path)
    } else {
        Err("This recording no longer exists.".into())
    }
}

/// Checks that `wav` is one of the recorder's temporary files in `temp_dir`, so the frontend
/// cannot make the app read or move arbitrary files.
pub fn checked_temp_wav(temp_dir: &Path, wav: &Path) -> Result<PathBuf, String> {
    let unknown = || "Unknown recording.".to_string();
    let file = wav.canonicalize().map_err(|_| "This recording has expired.".to_string())?;
    let dir = temp_dir.canonicalize().map_err(|_| unknown())?;
    let name = file.file_name().and_then(|n| n.to_str()).ok_or_else(unknown)?;
    if file.parent() != Some(dir.as_path())
        || !name.starts_with(super::FILE_PREFIX)
        || !name.ends_with(super::FILE_EXTENSION)
    {
        return Err(unknown());
    }
    Ok(file)
}

/// Converts the mix with `gains` of the temporary WAV to AAC in `library_dir`, writes its JSON and deletes the
/// WAV.
pub fn keep(
    temp_dir: &Path,
    wav_path: &Path,
    library_dir: &Path,
    name: &str,
    take: TakeInfo,
    gains: MixGains,
) -> Result<KeptRecording, String> {
    let wav_path = checked_temp_wav(temp_dir, wav_path)?;
    let duration_secs = wav::duration_secs(&wav_path)
        .map_err(|err| format!("Could not read the recording: {err}"))?;
    std::fs::create_dir_all(library_dir)
        .map_err(|err| format!("Could not create the recordings folder: {err}"))?;

    let stem = unique_stem(library_dir, &safe_file_stem(name));
    let file_name = format!("{stem}.{AUDIO_EXTENSION}");
    let audio = library_dir.join(&file_name);
    // Mixed and converted under temporary names, so a half-written file never looks like a
    // recording.
    let mixed = library_dir.join(format!(".{stem}.partial.wav"));
    let partial = library_dir.join(format!(".{stem}.partial.{AUDIO_EXTENSION}"));
    let converted = write_mix_file(&wav_path, &gains, &mixed)
        .and_then(|()| encode_aac(&mixed, &partial))
        .and_then(|()| {
            std::fs::rename(&partial, &audio)
                .map_err(|err| format!("Could not save the audio: {err}"))
        });
    let _ = std::fs::remove_file(&mixed);
    if let Err(err) = converted {
        let _ = std::fs::remove_file(&partial);
        return Err(err);
    }

    let mix = gains.kind();
    let meta = MetaFile {
        version: META_VERSION,
        kept_at_ms: now_ms(),
        duration_secs,
        mix,
        gains: Some(gains),
        take,
    };
    let json = serde_json::to_vec_pretty(&meta).map_err(|err| err.to_string())?;
    if let Err(err) = std::fs::write(library_dir.join(format!("{stem}.{META_EXTENSION}")), json) {
        let _ = std::fs::remove_file(&audio);
        return Err(format!("Could not save the recording details: {err}"));
    }
    // Kept now: the temporary copy is no longer needed.
    let _ = std::fs::remove_file(&wav_path);

    Ok(KeptRecording {
        id: stem,
        file_name,
        kept_at_ms: meta.kept_at_ms,
        duration_secs,
        mix,
        gains: meta.gains,
        take: meta.take,
    })
}

fn write_mix_file(wav: &Path, gains: &MixGains, out: &Path) -> Result<(), String> {
    let written = std::fs::File::create(out).and_then(|file| {
        let mut writer = std::io::BufWriter::with_capacity(256 * 1024, file);
        mix::write_mix(wav, gains, &mut writer)?;
        std::io::Write::flush(&mut writer)
    });
    written.map_err(|err| format!("Could not mix the recording: {err}"))
}

#[cfg(target_os = "macos")]
fn encode_aac(wav: &Path, out: &Path) -> Result<(), String> {
    // afconvert ships with macOS: MPEG-4 container, AAC at 256 kbit/s.
    let output = std::process::Command::new("/usr/bin/afconvert")
        .args(["-f", "m4af", "-d", "aac", "-b", "256000"])
        .arg(wav)
        .arg(out)
        .output()
        .map_err(|err| format!("Could not start the audio converter: {err}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Converting the recording failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

#[cfg(not(target_os = "macos"))]
fn encode_aac(_wav: &Path, _out: &Path) -> Result<(), String> {
    Err("Saving recordings is only available on macOS.".into())
}

/// Kept recordings, newest first. Entries whose audio file is gone are skipped.
pub fn list(library_dir: &Path) -> Vec<KeptRecording> {
    let Ok(entries) = std::fs::read_dir(library_dir) else {
        return Vec::new();
    };
    let mut recordings: Vec<KeptRecording> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some(META_EXTENSION) {
                return None;
            }
            let stem = path.file_stem()?.to_str()?.to_string();
            let file_name = format!("{stem}.{AUDIO_EXTENSION}");
            if !library_dir.join(&file_name).is_file() {
                return None;
            }
            let meta: MetaFile = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
            Some(KeptRecording {
                id: stem,
                file_name,
                kept_at_ms: meta.kept_at_ms,
                duration_secs: meta.duration_secs,
                mix: meta.mix,
                gains: meta.gains,
                take: meta.take,
            })
        })
        .collect();
    recordings.sort_by(|a, b| b.kept_at_ms.cmp(&a.kept_at_ms));
    recordings
}

/// Deletes the audio and the JSON of recording `id`.
pub fn delete(library_dir: &Path, id: &str) -> Result<(), String> {
    let audio = audio_path(library_dir, id)?;
    std::fs::remove_file(&audio).map_err(|err| format!("Could not delete the recording: {err}"))?;
    let _ = std::fs::remove_file(library_dir.join(format!("{id}.{META_EXTENSION}")));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recording::wav::WavWriter;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join(format!("riffstreak-library-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn take() -> TakeInfo {
        TakeInfo {
            song_id: Some("song-1".into()),
            song_title: "Enter Sandman".into(),
            artist: Some("Metallica".into()),
            take_started_at: "2026-12-02T18:14:00.000Z".into(),
            accuracy_pct: Some(87.5),
            mode: Some("realtime".into()),
            speed: Some(0.8),
            bar_range: Some([4, 12]),
        }
    }

    #[test]
    fn file_names_keep_the_title_but_never_leave_the_folder() {
        assert_eq!(safe_file_stem("Şarkı – 2 Dec 2026, 21.14"), "Şarkı – 2 Dec 2026, 21.14");
        assert_eq!(safe_file_stem("../../etc/passwd"), "-..-etc-passwd");
        assert_eq!(safe_file_stem("AC/DC: Back in Black?"), "AC-DC- Back in Black-");
        assert_eq!(safe_file_stem("  ...  "), "Practice recording");
        assert_eq!(safe_file_stem(&"x".repeat(500)).chars().count(), MAX_NAME_CHARS);
    }

    #[test]
    fn only_recorder_temp_files_can_be_kept() {
        let temp = temp_dir("guard");
        let outside = temp_dir("guard-outside");
        let other = outside.join("session-a-1.wav");
        std::fs::write(&other, b"x").unwrap();
        let named_wrong = temp.join("notes.wav");
        std::fs::write(&named_wrong, b"x").unwrap();
        assert!(checked_temp_wav(&temp, &other).is_err());
        assert!(checked_temp_wav(&temp, &named_wrong).is_err());
        assert!(checked_temp_wav(&temp, &temp.join("session-gone-1.wav")).is_err());
        let fine = temp.join("session-a-1.wav");
        std::fs::write(&fine, b"x").unwrap();
        // A detour through `..` still resolves to the same file.
        let detour = temp.join("..").join(temp.file_name().unwrap()).join("session-a-1.wav");
        assert!(checked_temp_wav(&temp, &detour).is_ok());
    }

    #[test]
    fn ids_cannot_point_outside_the_library() {
        let dir = temp_dir("ids");
        std::fs::write(dir.join("Take.m4a"), b"x").unwrap();
        assert!(audio_path(&dir, "Take").is_ok());
        assert!(audio_path(&dir, "../Take").is_err());
        assert!(audio_path(&dir, ".hidden").is_err());
        assert!(audio_path(&dir, "Missing").is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn recordings_kept_before_mixes_existed_are_the_guitar() {
        let library = temp_dir("old-meta");
        std::fs::write(library.join("Old.m4a"), b"audio").unwrap();
        std::fs::write(
            library.join("Old.json"),
            br#"{"version":1,"keptAtMs":5,"durationSecs":2.0,"songId":null,"songTitle":"Old","artist":null,"takeStartedAt":"x","accuracyPct":null,"mode":null,"speed":null,"barRange":null}"#,
        )
        .unwrap();
        let listed = list(&library);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].mix, Mix::Guitar);
    }

    #[test]
    fn keeps_a_take_as_aac_with_its_details_then_lists_and_deletes_it() {
        let temp = temp_dir("keep-temp");
        let library = temp_dir("keep-library");
        let tone: Vec<f32> = (0..48_000 * 2)
            .map(|i| 0.2 * ((i / 2) as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin())
            .collect();
        let write_take = |name: &str| {
            let path = temp.join(name);
            let mut writer = WavWriter::create(&path, 48_000, 2).unwrap();
            writer.write_samples(&tone).unwrap();
            writer.finish().unwrap();
            path
        };
        let wav_path = write_take("session-take-1.wav");

        let kept =
            keep(&temp, &wav_path, &library, "Enter Sandman – 2 Dec", take(), MixGains::guitar_only()).unwrap();
        assert_eq!(kept.id, "Enter Sandman – 2 Dec");
        assert_eq!(kept.file_name, "Enter Sandman – 2 Dec.m4a");
        assert_eq!(kept.duration_secs, 1.0);
        assert!(!wav_path.exists(), "the temporary WAV is removed once kept");
        let audio = std::fs::read(library.join(&kept.file_name)).unwrap();
        assert_eq!(&audio[4..8], b"ftyp", "an MPEG-4 file");

        // Same name again: a second file, not an overwrite.
        let second_wav = write_take("session-take-2.wav");
        let second =
            keep(&temp, &second_wav, &library, "Enter Sandman – 2 Dec", take(), MixGains::full()).unwrap();
        assert_eq!(second.id, "Enter Sandman – 2 Dec 2");
        assert!(
            std::fs::read_dir(&library).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains("partial")),
            "no temporary mix or conversion is left behind"
        );

        let listed = list(&library);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed.iter().find(|r| r.id == kept.id).unwrap().take, take());
        assert_eq!(listed.iter().find(|r| r.id == second.id).unwrap().mix, Mix::Full);

        delete(&library, &kept.id).unwrap();
        assert_eq!(list(&library).len(), 1);
        assert!(!library.join("Enter Sandman – 2 Dec.json").exists());
    }
}
