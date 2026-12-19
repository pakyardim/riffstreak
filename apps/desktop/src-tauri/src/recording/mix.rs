//! Stereo mixes of a take WAV: the guitar and the take's other stems, each at its own gain.
//!
//! Take layout: channels 0-1 are the guitar (Logic Pro). A 4-channel take adds RiffStreak's own
//! output on channels 2-3, sample-aligned with the guitar (both come from the same capture).
//! After the take the page can replace that with stems rendered again (`backing::replace`): the
//! song without its own part, and that part, a stereo pair each from channel 2 on.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::wav::{header_bytes, HEADER_LEN};

/// What a kept recording holds, as the library names it.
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
/// Stereo stems a take holds at most besides the guitar.
pub const MAX_STEMS: usize = 3;
/// Highest gain of a stem in a mix.
const MAX_GAIN: f32 = 2.0;

/// Gain of each stem in a take's stereo mix: the guitar, then the take's other stems in channel
/// order (missing ones are left out). The sum is turned down as a whole if it would clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixGains {
    pub guitar: f32,
    #[serde(default)]
    pub stems: Vec<f32>,
}

impl MixGains {
    pub fn guitar_only() -> Self {
        Self { guitar: 1.0, stems: Vec::new() }
    }

    /// Every stem at full level.
    pub fn full() -> Self {
        Self { guitar: 1.0, stems: vec![1.0; MAX_STEMS] }
    }

    /// Whether more than the guitar is heard.
    pub fn kind(&self) -> Mix {
        if self.stems.iter().any(|g| *g > 0.0) {
            Mix::Full
        } else {
            Mix::Guitar
        }
    }

    /// The gain of each of a take's `channels` (stereo pairs share theirs).
    fn per_channel(&self, channels: usize) -> Vec<f32> {
        let clamp = |g: f32| if g.is_finite() { g.clamp(0.0, MAX_GAIN) } else { 0.0 };
        (0..channels)
            .map(|c| match c / 2 {
                0 => clamp(self.guitar),
                stem => self.stems.get(stem - 1).copied().map_or(0.0, clamp),
            })
            .collect()
    }
}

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
    if sample_rate == 0 || bits != 16 || channels < 2 || channels % 2 != 0 || channels > 2 + 2 * MAX_STEMS {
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

/// Writes the mix of the take at `path` with `gains` as a 16-bit stereo WAV into `out`. Returns
/// the number of frames.
pub fn write_mix(path: &Path, gains: &MixGains, out: &mut impl Write) -> io::Result<u64> {
    let mut take = open(path)?;
    let channels = take.channels;
    let gain_of = gains.per_channel(channels);
    let mix_frame = |frame: &[i16], scale: f32| -> (f32, f32) {
        let (mut left, mut right) = (0.0_f32, 0.0_f32);
        for (pair, gain) in frame.chunks_exact(2).zip(gain_of.chunks_exact(2)) {
            left += f32::from(pair[0]) * gain[0];
            right += f32::from(pair[1]) * gain[1];
        }
        (left * scale, right * scale)
    };

    // The stems can add up past full scale: find the loudest summed sample first.
    let mut scale = 1.0_f32;
    if gain_of.iter().skip(2).any(|g| *g > 0.0) || gain_of[0] > 1.0 {
        let mut peak = 0.0_f32;
        for_each_chunk(&mut take, |samples| {
            for frame in samples.chunks_exact(channels) {
                let (left, right) = mix_frame(frame, 1.0);
                peak = peak.max(left.abs()).max(right.abs());
            }
        })?;
        if peak > MIX_CEILING {
            scale = MIX_CEILING / peak;
        }
    }

    let data_bytes = u32::try_from(take.frames * 4).map_err(|_| invalid("recording too long"))?;
    out.write_all(&header_bytes(take.sample_rate, 2, data_bytes))?;
    let mut bytes = Vec::with_capacity(CHUNK_FRAMES * 4);
    let mut result = Ok(());
    for_each_chunk(&mut take, |samples| {
        if result.is_err() {
            return;
        }
        bytes.clear();
        for frame in samples.chunks_exact(channels) {
            let (left, right) = mix_frame(frame, scale);
            for value in [left, right] {
                let sample = value.round().clamp(-32768.0, 32767.0) as i16;
                bytes.extend_from_slice(&sample.to_le_bytes());
            }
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

/// The mix of the take with `gains` as the bytes of a stereo WAV file (for a Blob URL).
pub fn mix_bytes(path: &Path, gains: &MixGains) -> io::Result<Vec<u8>> {
    let take = open(path)?;
    let mut out = Vec::with_capacity(HEADER_LEN + take.frames as usize * 4);
    drop(take);
    write_mix(path, gains, &mut out)?;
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
        let wav = mix_bytes(&path, &MixGains::guitar_only()).unwrap();
        assert_eq!(stereo_samples(&wav), vec![HALF, -HALF, 0, HALF]);
    }

    #[test]
    fn full_mix_adds_the_app_audio() {
        let path = take("full.wav", 4, &[0.25, -0.25, 0.25, 0.0]);
        let wav = mix_bytes(&path, &MixGains::full()).unwrap();
        assert_eq!(stereo_samples(&wav), vec![HALF, -8192]);
    }

    #[test]
    fn a_full_mix_that_would_clip_is_turned_down_as_a_whole() {
        // 0.75 + 0.75 = 1.5: scaled to the ceiling, the quieter frame by the same factor.
        let path = take("loud.wav", 4, &[0.75, 0.0, 0.75, 0.0, 0.25, 0.0, 0.25, 0.0]);
        let samples = stereo_samples(&mix_bytes(&path, &MixGains::full()).unwrap());
        assert!((f32::from(samples[0]) - MIX_CEILING).abs() <= 1.0, "{samples:?}");
        let ratio = f32::from(samples[2]) / f32::from(samples[0]);
        assert!((ratio - 1.0 / 3.0).abs() < 1e-3, "{samples:?}");
    }

    #[test]
    fn a_guitar_only_take_is_the_same_in_every_mix() {
        let path = take("stereo.wav", 2, &[0.5, -0.5]);
        assert_eq!(mix_bytes(&path, &MixGains::full()).unwrap(), mix_bytes(&path, &MixGains::guitar_only()).unwrap());
        assert_eq!(stereo_samples(&mix_bytes(&path, &MixGains::full()).unwrap()), vec![HALF, -HALF]);
    }

    #[test]
    fn writes_the_mix_of_a_long_take_across_chunks() {
        let frames = CHUNK_FRAMES * 2 + 7;
        let samples: Vec<f32> =
            (0..frames).flat_map(|i| [(i % 100) as f32 / 1000.0, 0.0, 0.01, 0.0]).collect();
        let path = take("long.wav", 4, &samples);
        let out = stereo_samples(&mix_bytes(&path, &MixGains::full()).unwrap());
        assert_eq!(out.len(), frames * 2);
        let expected = ((99.0 / 1000.0 + 0.01) * f32::from(i16::MAX)).round() as i16;
        assert!((out[99 * 2] - expected).abs() <= 1);
    }

    #[test]
    fn mixes_each_stem_at_its_gain() {
        // Guitar 0.25, song 0.5, part 0.25 (left channel; right silent).
        let path = take("stems.wav", 6, &[0.25, 0.0, 0.5, 0.0, 0.25, 0.0]);
        let mix = |guitar: f32, stems: Vec<f32>| {
            stereo_samples(&mix_bytes(&path, &MixGains { guitar, stems }).unwrap())[0]
        };
        assert_eq!(mix(1.0, vec![1.0, 0.0]), 24576); // 0.75
        assert_eq!(mix(1.0, vec![0.5, 1.0]), HALF + 8192); // 0.25 + 0.25 + 0.25
        assert_eq!(mix(0.0, vec![0.0, 0.5]), 4096);
        // A missing stem gain is silent; a bad one too.
        assert_eq!(mix(1.0, vec![]), 8192);
        assert_eq!(mix(f32::NAN, vec![f32::INFINITY, 0.0]), 0);
        assert_eq!(MixGains { guitar: 1.0, stems: vec![0.0, 0.0] }.kind(), Mix::Guitar);
        assert_eq!(MixGains { guitar: 1.0, stems: vec![0.0, 0.3] }.kind(), Mix::Full);
    }

    #[test]
    fn rejects_files_that_are_not_takes() {
        let path = temp_path("junk.wav");
        std::fs::write(&path, b"not a wav file at all, just some text bytes here..").unwrap();
        assert!(mix_bytes(&path, &MixGains::guitar_only()).is_err());
        let mono = take("mono.wav", 1, &[0.1]);
        assert!(mix_bytes(&mono, &MixGains::guitar_only()).is_err());
        let odd = take("odd.wav", 3, &[0.1, 0.1, 0.1]);
        assert!(mix_bytes(&odd, &MixGains::guitar_only()).is_err());
    }
}
