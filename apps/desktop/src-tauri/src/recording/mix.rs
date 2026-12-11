//! Stereo mixes of a take WAV: the guitar alone, or the guitar with what RiffStreak played (the
//! backing track, metronome and count-in), balanced as the player heard them.
//!
//! Take layout: channels 0-1 are the guitar (Logic Pro). A 4-channel take adds RiffStreak's own
//! output on channels 2-3, sample-aligned with the guitar (both come from the same capture).

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::wav::{header_bytes, HEADER_LEN};

/// Which stems a mix contains.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mix {
    #[default]
    Guitar,
    /// Guitar plus RiffStreak's output.
    Full,
}

/// Channels of a take that hold the guitar.
pub const GUITAR_CHANNELS: std::ops::Range<usize> = 0..2;
/// Channels of a 4-channel take that hold RiffStreak's own output.
pub const APP_CHANNELS: std::ops::Range<usize> = 2..4;

/// A summed mix louder than this (just under full scale) is turned down as a whole.
const MIX_CEILING: f32 = 0.98 * i16::MAX as f32;
/// Frames read per chunk.
const CHUNK_FRAMES: usize = 16 * 1024;

struct TakeWav {
    file: BufReader<File>,
    sample_rate: u32,
    channels: usize,
    frames: u64,
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

/// Opens a take written by `wav::WavWriter` (also one whose header was never updated).
fn open(path: &Path) -> io::Result<TakeWav> {
    let mut file = File::open(path)?;
    let mut header = [0u8; HEADER_LEN];
    file.read_exact(&mut header)?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" || &header[36..40] != b"data" {
        return Err(invalid("not a RiffStreak recording"));
    }
    let field = |offset: usize| u32::from_le_bytes(header[offset..offset + 4].try_into().unwrap());
    let channels = usize::from(u16::from_le_bytes([header[22], header[23]]));
    let sample_rate = field(24);
    let bits = u16::from_le_bytes([header[34], header[35]]);
    if sample_rate == 0 || bits != 16 || !(channels == 2 || channels == 4) {
        return Err(invalid("unsupported recording format"));
    }
    let on_disk = file.metadata()?.len().saturating_sub(HEADER_LEN as u64);
    let data_bytes = match u64::from(field(40)) {
        0 => on_disk,
        declared => declared.min(on_disk),
    };
    Ok(TakeWav {
        file: BufReader::with_capacity(256 * 1024, file),
        sample_rate,
        channels,
        frames: data_bytes / (2 * channels as u64),
    })
}

/// Calls `each` with every chunk of whole frames (interleaved samples), from the start.
fn for_each_chunk(take: &mut TakeWav, mut each: impl FnMut(&[i16])) -> io::Result<()> {
    take.file.seek(SeekFrom::Start(HEADER_LEN as u64))?;
    let frame_bytes = 2 * take.channels;
    let mut bytes = vec![0u8; CHUNK_FRAMES * frame_bytes];
    let mut samples = Vec::with_capacity(CHUNK_FRAMES * take.channels);
    let mut left = take.frames;
    while left > 0 {
        let frames = (left as usize).min(CHUNK_FRAMES);
        let chunk = &mut bytes[..frames * frame_bytes];
        take.file.read_exact(chunk)?;
        samples.clear();
        samples.extend(chunk.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
        each(&samples);
        left -= frames as u64;
    }
    Ok(())
}

/// Writes `mix` of the take at `path` as a 16-bit stereo WAV into `out`. A 2-channel take has
/// only the guitar, so every mix of it is the guitar. Returns the number of frames.
pub fn write_mix(path: &Path, mix: Mix, out: &mut impl Write) -> io::Result<u64> {
    let mut take = open(path)?;
    let with_app = mix == Mix::Full && take.channels == 4;

    // Guitar and backing can add up past full scale: find the loudest summed sample first.
    let mut gain = 1.0_f32;
    if with_app {
        let mut peak = 0_i32;
        for_each_chunk(&mut take, |samples| {
            for frame in samples.chunks_exact(4) {
                let left = i32::from(frame[0]) + i32::from(frame[2]);
                let right = i32::from(frame[1]) + i32::from(frame[3]);
                peak = peak.max(left.abs()).max(right.abs());
            }
        })?;
        if peak as f32 > MIX_CEILING {
            gain = MIX_CEILING / peak as f32;
        }
    }

    let data_bytes = u32::try_from(take.frames * 4).map_err(|_| invalid("recording too long"))?;
    out.write_all(&header_bytes(take.sample_rate, 2, data_bytes))?;
    let channels = take.channels;
    let mut bytes = Vec::with_capacity(CHUNK_FRAMES * 4);
    let mut result = Ok(());
    for_each_chunk(&mut take, |samples| {
        if result.is_err() {
            return;
        }
        bytes.clear();
        for frame in samples.chunks_exact(channels) {
            let (left, right) = if with_app {
                let mixed = |a: i16, b: i16| {
                    ((f32::from(a) + f32::from(b)) * gain).round().clamp(-32768.0, 32767.0) as i16
                };
                (mixed(frame[0], frame[2]), mixed(frame[1], frame[3]))
            } else {
                (frame[0], frame[1])
            };
            bytes.extend_from_slice(&left.to_le_bytes());
            bytes.extend_from_slice(&right.to_le_bytes());
        }
        result = out.write_all(&bytes);
    })?;
    result?;
    Ok(take.frames)
}

/// The whole take: (sample rate, channels, interleaved samples).
pub(super) fn read_take(path: &Path) -> io::Result<(u32, usize, Vec<i16>)> {
    let mut take = open(path)?;
    let mut all = Vec::with_capacity(take.frames as usize * take.channels);
    for_each_chunk(&mut take, |samples| all.extend_from_slice(samples))?;
    Ok((take.sample_rate, take.channels, all))
}

/// `mix` of the take as the bytes of a stereo WAV file (for a Blob URL).
pub fn mix_bytes(path: &Path, mix: Mix) -> io::Result<Vec<u8>> {
    let take = open(path)?;
    let mut out = Vec::with_capacity(HEADER_LEN + take.frames as usize * 4);
    drop(take);
    write_mix(path, mix, &mut out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recording::wav::WavWriter;

    fn temp_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("riffstreak-mix-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    fn take(name: &str, channels: u16, samples: &[f32]) -> std::path::PathBuf {
        let path = temp_path(name);
        let mut wav = WavWriter::create(&path, 48_000, channels).unwrap();
        wav.write_samples(samples).unwrap();
        wav.finish().unwrap();
        path
    }

    fn stereo_samples(wav: &[u8]) -> Vec<i16> {
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 2);
        let declared = u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize;
        assert_eq!(declared, wav.len() - HEADER_LEN);
        wav[HEADER_LEN..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    const HALF: i16 = 16384; // 0.5 in 16-bit

    #[test]
    fn guitar_mix_keeps_only_the_first_two_channels() {
        let path = take("guitar.wav", 4, &[0.5, -0.5, 0.25, 0.25, 0.0, 0.5, 0.25, 0.25]);
        let wav = mix_bytes(&path, Mix::Guitar).unwrap();
        assert_eq!(stereo_samples(&wav), vec![HALF, -HALF, 0, HALF]);
    }

    #[test]
    fn full_mix_adds_the_app_audio() {
        let path = take("full.wav", 4, &[0.25, -0.25, 0.25, 0.0]);
        let wav = mix_bytes(&path, Mix::Full).unwrap();
        assert_eq!(stereo_samples(&wav), vec![HALF, -8192]);
    }

    #[test]
    fn a_full_mix_that_would_clip_is_turned_down_as_a_whole() {
        // 0.75 + 0.75 = 1.5: scaled to the ceiling, the quieter frame by the same factor.
        let path = take("loud.wav", 4, &[0.75, 0.0, 0.75, 0.0, 0.25, 0.0, 0.25, 0.0]);
        let samples = stereo_samples(&mix_bytes(&path, Mix::Full).unwrap());
        assert!((f32::from(samples[0]) - MIX_CEILING).abs() <= 1.0, "{samples:?}");
        let ratio = f32::from(samples[2]) / f32::from(samples[0]);
        assert!((ratio - 1.0 / 3.0).abs() < 1e-3, "{samples:?}");
    }

    #[test]
    fn a_guitar_only_take_is_the_same_in_every_mix() {
        let path = take("stereo.wav", 2, &[0.5, -0.5]);
        assert_eq!(mix_bytes(&path, Mix::Full).unwrap(), mix_bytes(&path, Mix::Guitar).unwrap());
        assert_eq!(stereo_samples(&mix_bytes(&path, Mix::Full).unwrap()), vec![HALF, -HALF]);
    }

    #[test]
    fn writes_the_mix_of_a_long_take_across_chunks() {
        let frames = CHUNK_FRAMES * 2 + 7;
        let samples: Vec<f32> =
            (0..frames).flat_map(|i| [(i % 100) as f32 / 1000.0, 0.0, 0.01, 0.0]).collect();
        let path = take("long.wav", 4, &samples);
        let out = stereo_samples(&mix_bytes(&path, Mix::Full).unwrap());
        assert_eq!(out.len(), frames * 2);
        let expected = ((99.0 / 1000.0 + 0.01) * f32::from(i16::MAX)).round() as i16;
        assert!((out[99 * 2] - expected).abs() <= 1);
    }

    #[test]
    fn rejects_files_that_are_not_takes() {
        let path = temp_path("junk.wav");
        std::fs::write(&path, b"not a wav file at all, just some text bytes here..").unwrap();
        assert!(mix_bytes(&path, Mix::Guitar).is_err());
        let mono = take("mono.wav", 1, &[0.1]);
        assert!(mix_bytes(&mono, Mix::Guitar).is_err());
    }
}
