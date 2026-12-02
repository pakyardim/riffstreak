//! Streaming 16-bit PCM WAV writer for practice recordings.
//!
//! The header is rewritten by `update_header` (the recorder does it about once a second), so a
//! crash or a killed app still leaves a playable file with everything written up to that point.

use std::fs::File;
use std::io::{self, BufWriter, Seek, SeekFrom, Write};
use std::path::Path;

pub(crate) const HEADER_LEN: usize = 44;
const BYTES_PER_SAMPLE: u64 = 2;

/// Interleaved 16-bit PCM WAV file that grows as samples arrive.
pub struct WavWriter {
    out: BufWriter<File>,
    sample_rate: u32,
    channels: u16,
    data_bytes: u64,
    /// The RIFF size fields are 32-bit: the file stops growing at the last whole frame that fits
    /// (about 6 hours of 48 kHz stereo).
    max_data_bytes: u64,
    peak: f32,
    channel_peaks: Vec<f32>,
    scratch: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WavSummary {
    pub frames: u64,
    /// Largest absolute sample value before clipping (1.0 = full scale).
    pub peak: f32,
    /// The same per channel.
    pub channel_peaks: Vec<f32>,
}

impl WavWriter {
    pub fn create(path: &Path, sample_rate: u32, channels: u16) -> io::Result<Self> {
        if sample_rate == 0 || channels == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "a WAV file needs a sample rate and at least one channel",
            ));
        }
        let block_align = BYTES_PER_SAMPLE * u64::from(channels);
        let max_data_bytes = (u64::from(u32::MAX) - (HEADER_LEN as u64 - 8)) / block_align * block_align;
        let mut writer = Self {
            out: BufWriter::with_capacity(256 * 1024, File::create(path)?),
            sample_rate,
            channels,
            data_bytes: 0,
            max_data_bytes,
            peak: 0.0,
            channel_peaks: vec![0.0; usize::from(channels)],
            scratch: Vec::new(),
        };
        let header = header_bytes(sample_rate, channels, 0);
        writer.out.write_all(&header)?;
        Ok(writer)
    }

    pub fn frames(&self) -> u64 {
        self.data_bytes / (BYTES_PER_SAMPLE * u64::from(self.channels))
    }

    /// Appends interleaved samples (they may start or end mid-frame; frames continue across
    /// calls). Values outside [-1, 1] are clipped. Returns the largest absolute value in `samples`.
    pub fn write_samples(&mut self, samples: &[f32]) -> io::Result<f32> {
        let room = ((self.max_data_bytes - self.data_bytes) / BYTES_PER_SAMPLE) as usize;
        let samples = &samples[..samples.len().min(room)];
        let mut chunk_peak = 0.0_f32;
        let channels = self.channel_peaks.len();
        // Writes may end mid-frame, so the first sample's channel follows from what is written.
        let mut channel = (self.data_bytes / BYTES_PER_SAMPLE) as usize % channels;
        self.scratch.clear();
        self.scratch.reserve(samples.len() * BYTES_PER_SAMPLE as usize);
        for &sample in samples {
            // NaN never wins the comparison and converts to 0 below.
            let magnitude = sample.abs();
            if magnitude > chunk_peak {
                chunk_peak = magnitude;
            }
            if magnitude > self.channel_peaks[channel] {
                self.channel_peaks[channel] = magnitude;
            }
            channel = if channel + 1 == channels { 0 } else { channel + 1 };
            let value = (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16;
            self.scratch.extend_from_slice(&value.to_le_bytes());
        }
        self.out.write_all(&self.scratch)?;
        self.data_bytes += self.scratch.len() as u64;
        if chunk_peak > self.peak {
            self.peak = chunk_peak;
        }
        Ok(chunk_peak)
    }

    /// Writes the current sizes into the header so the file is valid up to here.
    pub fn update_header(&mut self) -> io::Result<()> {
        // Only whole frames count, in case the last write ended mid-frame.
        let block_align = BYTES_PER_SAMPLE * u64::from(self.channels);
        let data_bytes = self.data_bytes / block_align * block_align;
        let header = header_bytes(self.sample_rate, self.channels, data_bytes as u32);
        self.out.flush()?;
        let file = self.out.get_mut();
        file.seek(SeekFrom::Start(0))?;
        file.write_all(&header)?;
        file.seek(SeekFrom::End(0))?;
        Ok(())
    }

    pub fn finish(mut self) -> io::Result<WavSummary> {
        self.update_header()?;
        self.out.get_ref().sync_all()?;
        Ok(WavSummary { frames: self.frames(), peak: self.peak, channel_peaks: self.channel_peaks })
    }
}

/// Length of a WAV this module wrote. A file whose header was never updated (the app crashed
/// before its first refresh) counts everything after the header.
pub fn duration_secs(path: &Path) -> io::Result<f64> {
    use std::io::Read;
    let mut file = File::open(path)?;
    let mut header = [0u8; HEADER_LEN];
    file.read_exact(&mut header)?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" || &header[36..40] != b"data" {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "not a RiffStreak recording"));
    }
    let field = |offset: usize| u32::from_le_bytes(header[offset..offset + 4].try_into().unwrap());
    let sample_rate = field(24);
    let block_align = u16::from_le_bytes([header[32], header[33]]);
    if sample_rate == 0 || block_align == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "broken WAV header"));
    }
    let on_disk = file.metadata()?.len().saturating_sub(HEADER_LEN as u64);
    let data_bytes = match u64::from(field(40)) {
        0 => on_disk,
        declared => declared.min(on_disk),
    };
    Ok((data_bytes / u64::from(block_align)) as f64 / f64::from(sample_rate))
}

pub(crate) fn header_bytes(sample_rate: u32, channels: u16, data_bytes: u32) -> [u8; HEADER_LEN] {
    let block_align = channels * BYTES_PER_SAMPLE as u16;
    let byte_rate = sample_rate * u32::from(block_align);
    let mut header = [0u8; HEADER_LEN];
    let fields: [&[u8]; 13] = [
        b"RIFF",
        &(data_bytes + (HEADER_LEN as u32 - 8)).to_le_bytes(),
        b"WAVE",
        b"fmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(), // PCM
        &channels.to_le_bytes(),
        &sample_rate.to_le_bytes(),
        &byte_rate.to_le_bytes(),
        &block_align.to_le_bytes(),
        &16u16.to_le_bytes(),
        b"data",
        &data_bytes.to_le_bytes(),
    ];
    let mut offset = 0;
    for field in fields {
        header[offset..offset + field.len()].copy_from_slice(field);
        offset += field.len();
    }
    debug_assert_eq!(offset, HEADER_LEN);
    header
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("riffstreak-wav-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    fn u32_at(bytes: &[u8], offset: usize) -> u32 {
        u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
    }

    fn u16_at(bytes: &[u8], offset: usize) -> u16 {
        u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
    }

    fn i16_samples(bytes: &[u8]) -> Vec<i16> {
        bytes[HEADER_LEN..]
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]))
            .collect()
    }

    #[test]
    fn writes_a_valid_stereo_header_and_samples() {
        let path = temp_path("stereo.wav");
        let mut writer = WavWriter::create(&path, 48_000, 2).unwrap();
        // Frames continue across calls even when a call ends mid-frame.
        writer.write_samples(&[0.0, 0.5, -0.5]).unwrap();
        writer.write_samples(&[1.0]).unwrap();
        let summary = writer.finish().unwrap();
        assert_eq!(summary.frames, 2);
        assert_eq!(summary.peak, 1.0);

        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(u32_at(&bytes, 4), 36 + 8);
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(u16_at(&bytes, 20), 1);
        assert_eq!(u16_at(&bytes, 22), 2);
        assert_eq!(u32_at(&bytes, 24), 48_000);
        assert_eq!(u32_at(&bytes, 28), 48_000 * 4);
        assert_eq!(u16_at(&bytes, 32), 4);
        assert_eq!(u16_at(&bytes, 34), 16);
        assert_eq!(&bytes[36..40], b"data");
        assert_eq!(u32_at(&bytes, 40), 8);
        assert_eq!(i16_samples(&bytes), vec![0, 16384, -16384, 32767]);
    }

    #[test]
    fn clips_out_of_range_samples_but_reports_the_real_peak() {
        let path = temp_path("clip.wav");
        let mut writer = WavWriter::create(&path, 44_100, 1).unwrap();
        let peak = writer.write_samples(&[1.5, -2.0, f32::NAN]).unwrap();
        assert_eq!(peak, 2.0);
        writer.finish().unwrap();
        assert_eq!(i16_samples(&std::fs::read(&path).unwrap()), vec![32767, -32767, 0]);
    }

    #[test]
    fn header_update_makes_the_file_readable_while_recording() {
        let path = temp_path("partial.wav");
        let mut writer = WavWriter::create(&path, 48_000, 1).unwrap();
        writer.write_samples(&[0.25; 10]).unwrap();
        writer.update_header().unwrap();
        writer.write_samples(&[0.25; 5]).unwrap();
        // Not finished yet (as after a crash): the header describes the first 10 samples.
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(u32_at(&bytes, 40), 20);
        drop(writer);
    }

    #[test]
    fn tracks_the_peak_of_each_channel_across_writes_that_split_frames() {
        let path = temp_path("channels.wav");
        let mut writer = WavWriter::create(&path, 48_000, 4).unwrap();
        writer.write_samples(&[0.1, 0.2, 0.3]).unwrap(); // ends mid-frame
        writer.write_samples(&[-0.4, 0.5, 0.0, 0.0, -0.9]).unwrap();
        let summary = writer.finish().unwrap();
        assert_eq!(summary.frames, 2);
        assert_eq!(summary.channel_peaks, vec![0.5, 0.2, 0.3, 0.9]);
        assert_eq!(summary.peak, 0.9);
    }

    #[test]
    fn an_empty_recording_is_still_a_valid_file() {
        let path = temp_path("empty.wav");
        let summary = WavWriter::create(&path, 48_000, 2).unwrap().finish().unwrap();
        assert_eq!(summary, WavSummary { frames: 0, peak: 0.0, channel_peaks: vec![0.0, 0.0] });
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes.len(), HEADER_LEN);
        assert_eq!(u32_at(&bytes, 4), 36);
    }

    #[test]
    fn reads_the_duration_back_even_without_a_header_update() {
        let path = temp_path("duration.wav");
        let mut writer = WavWriter::create(&path, 48_000, 2).unwrap();
        writer.write_samples(&[0.1; 48_000 * 2]).unwrap();
        writer.finish().unwrap();
        assert_eq!(duration_secs(&path).unwrap(), 1.0);

        // As after a crash before the first header refresh: sizes are still 0.
        let crashed = temp_path("crashed.wav");
        let mut writer = WavWriter::create(&crashed, 48_000, 1).unwrap();
        writer.write_samples(&[0.1; 24_000]).unwrap();
        drop(writer);
        assert_eq!(duration_secs(&crashed).unwrap(), 0.5);
        assert!(duration_secs(&temp_path("missing.wav")).is_err());
    }

    #[test]
    fn rejects_a_format_without_channels() {
        assert!(WavWriter::create(&temp_path("bad.wav"), 48_000, 0).is_err());
    }
}
