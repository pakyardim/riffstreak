//! Drains a capture source's ring buffer into a WAV file on a writer thread.
//!
//! The capture side (Core Audio's real-time thread) only pushes interleaved f32 samples into a
//! lock-free ring; everything that can block (conversion, disk I/O) happens here.

use std::collections::VecDeque;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rtrb::Consumer;

use super::wav::{WavSummary, WavWriter};

/// How often the writer wakes up to drain the ring.
const DRAIN_INTERVAL: Duration = Duration::from_millis(20);
/// How often the WAV header is refreshed, i.e. how much a crash can lose at most.
const HEADER_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CaptureFormat {
    pub sample_rate: u32,
    pub channels: u16,
}

/// Counters kept by the capture side.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CaptureStats {
    /// Frames pushed into the ring.
    pub frames: u64,
    /// Frames lost because the ring was full (the writer fell behind).
    pub dropped_frames: u64,
    /// IO cycles seen. 0 after a second or so means the capture is not running at all.
    pub callbacks: u64,
}

/// Something that fills the ring buffer handed to `Recorder::start` (a Core Audio process tap).
/// Dropping the producer side of the ring tells the writer that no more audio will come.
pub trait CaptureSource: Send {
    fn stats(&self) -> CaptureStats;
    /// Stops capturing and releases the ring's producer. Must be idempotent.
    fn stop(&mut self);
}

/// Written by the writer thread, read by `status()`.
#[derive(Default)]
struct LiveCounters {
    frames_written: AtomicU64,
    /// Largest absolute sample since the last `status()` call, as f32 bits (non-negative floats
    /// order like their bit patterns, so `fetch_max` works).
    recent_peak_bits: AtomicU32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RecorderStatus {
    pub elapsed: Duration,
    pub frames_written: u64,
    /// Largest absolute sample since the previous status call (1.0 = full scale).
    pub recent_peak: f32,
    pub capture: CaptureStats,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RecorderSummary {
    pub path: PathBuf,
    pub format: CaptureFormat,
    pub frames: u64,
    pub peak: f32,
    /// Peak per channel (1.0 = full scale).
    pub channel_peaks: Vec<f32>,
    pub capture: CaptureStats,
}

impl RecorderSummary {
    pub fn duration_secs(&self) -> f64 {
        self.frames as f64 / f64::from(self.format.sample_rate)
    }
}

pub struct Recorder {
    source: Box<dyn CaptureSource>,
    writer: Option<JoinHandle<io::Result<WavSummary>>>,
    live: Arc<LiveCounters>,
    path: PathBuf,
    format: CaptureFormat,
    started: Instant,
}

/// Channels written `frames` frames later than they were captured (silence first), e.g. the
/// backing track of an input recording, so it lines up with the guitar as the player heard it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChannelDelay {
    pub channels: std::ops::Range<usize>,
    pub frames: usize,
}

/// Applies a `ChannelDelay` to interleaved frames.
struct DelayLine {
    channels: std::ops::Range<usize>,
    line: VecDeque<f32>,
}

impl DelayLine {
    fn new(delay: &ChannelDelay) -> Self {
        Self {
            channels: delay.channels.clone(),
            line: VecDeque::from(vec![0.0; delay.frames * delay.channels.len()]),
        }
    }

    /// Each delayed channel's sample is swapped for the one `frames` frames earlier.
    fn apply(&mut self, samples: &mut [f32], frame_channels: usize) {
        for frame in samples.chunks_exact_mut(frame_channels) {
            for channel in self.channels.clone() {
                self.line.push_back(frame[channel]);
                frame[channel] = self.line.pop_front().unwrap_or(0.0);
            }
        }
    }
}

impl Recorder {
    /// Creates the WAV file and starts draining `consumer` into it. On error the source is
    /// dropped, which stops it.
    pub fn start(
        source: Box<dyn CaptureSource>,
        consumer: Consumer<f32>,
        format: CaptureFormat,
        path: PathBuf,
    ) -> io::Result<Self> {
        Self::start_with_delay(source, consumer, format, path, None)
    }

    /// `start`, with some channels delayed.
    pub fn start_with_delay(
        source: Box<dyn CaptureSource>,
        consumer: Consumer<f32>,
        format: CaptureFormat,
        path: PathBuf,
        delay: Option<ChannelDelay>,
    ) -> io::Result<Self> {
        let channels = usize::from(format.channels);
        let delay = delay
            .filter(|d| d.frames > 0 && !d.channels.is_empty() && d.channels.end <= channels)
            .map(|d| DelayLine::new(&d));
        let wav = WavWriter::create(&path, format.sample_rate, format.channels)?;
        let live = Arc::new(LiveCounters::default());
        let writer = thread::Builder::new().name("riffstreak-recorder".into()).spawn({
            let live = Arc::clone(&live);
            move || drain(consumer, wav, channels, delay, &live)
        })?;
        Ok(Self { source, writer: Some(writer), live, path, format, started: Instant::now() })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn format(&self) -> CaptureFormat {
        self.format
    }

    pub fn status(&self) -> RecorderStatus {
        let frames_written = self.live.frames_written.load(Ordering::Acquire);
        RecorderStatus {
            elapsed: self.started.elapsed(),
            frames_written,
            recent_peak: f32::from_bits(self.live.recent_peak_bits.swap(0, Ordering::Relaxed)),
            capture: self.source.stats(),
        }
    }

    /// Stops the capture, writes what is still in the ring and closes the file.
    pub fn stop(mut self) -> Result<RecorderSummary, String> {
        self.source.stop();
        let capture = self.source.stats();
        let writer = self.writer.take().expect("the writer runs until stop");
        let wav = writer
            .join()
            .map_err(|_| "The recording writer crashed.".to_string())?
            .map_err(|err| format!("Could not write the recording: {err}"))?;
        Ok(RecorderSummary {
            path: self.path.clone(),
            format: self.format,
            frames: wav.frames,
            peak: wav.peak,
            channel_peaks: wav.channel_peaks,
            capture,
        })
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        // Not stopped explicitly (app quitting, error path): still leave a complete file behind.
        self.source.stop();
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
    }
}

fn drain(
    mut consumer: Consumer<f32>,
    mut wav: WavWriter,
    channels: usize,
    mut delay: Option<DelayLine>,
    live: &LiveCounters,
) -> io::Result<WavSummary> {
    let mut last_header = Instant::now();
    let mut scratch = Vec::new();
    loop {
        // Read whole frames only, so a frame is never split across the abandoned check below.
        let available = consumer.slots();
        let samples = available - available % channels;
        if samples > 0 {
            let chunk = consumer.read_chunk(samples).expect("these slots are readable");
            let (first, second) = chunk.as_slices();
            let peak = match delay.as_mut() {
                None => wav.write_samples(first)?.max(wav.write_samples(second)?),
                Some(delay) => {
                    scratch.clear();
                    scratch.extend_from_slice(first);
                    scratch.extend_from_slice(second);
                    delay.apply(&mut scratch, channels);
                    wav.write_samples(&scratch)?
                }
            };
            chunk.commit_all();
            // Peak first: a status() that sees these frames also sees their peak.
            live.recent_peak_bits.fetch_max(peak.to_bits(), Ordering::Relaxed);
            live.frames_written.store(wav.frames(), Ordering::Release);
        } else if consumer.is_abandoned() {
            // The producer is gone, so nothing can arrive after this second look.
            if consumer.slots() < channels {
                break;
            }
            continue;
        } else {
            thread::sleep(DRAIN_INTERVAL);
        }
        if last_header.elapsed() >= HEADER_INTERVAL {
            wav.update_header()?;
            last_header = Instant::now();
        }
    }
    wav.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rtrb::{Producer, RingBuffer};
    use std::sync::atomic::AtomicBool;

    /// Pushes a ramp of frames from a thread, like an IO proc would.
    struct FakeSource {
        stop: Arc<AtomicBool>,
        thread: Option<JoinHandle<()>>,
        pushed: Arc<AtomicU64>,
    }

    impl FakeSource {
        fn start(mut producer: Producer<f32>, channels: usize, frames: u64) -> Self {
            let stop = Arc::new(AtomicBool::new(false));
            let pushed = Arc::new(AtomicU64::new(0));
            let thread = thread::spawn({
                let stop = Arc::clone(&stop);
                let pushed = Arc::clone(&pushed);
                move || {
                    let mut frame = 0u64;
                    while frame < frames && !stop.load(Ordering::Relaxed) {
                        if producer.slots() >= channels {
                            let value = (frame % 100) as f32 / 100.0;
                            for _ in 0..channels {
                                producer.push(value).unwrap();
                            }
                            frame += 1;
                            pushed.store(frame, Ordering::Relaxed);
                        } else {
                            thread::yield_now();
                        }
                    }
                    // Wait for stop() so the test controls when the producer goes away.
                    while !stop.load(Ordering::Relaxed) {
                        thread::sleep(Duration::from_millis(1));
                    }
                }
            });
            Self { stop, thread: Some(thread), pushed }
        }
    }

    impl CaptureSource for FakeSource {
        fn stats(&self) -> CaptureStats {
            CaptureStats { frames: self.pushed.load(Ordering::Relaxed), ..Default::default() }
        }

        fn stop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(thread) = self.thread.take() {
                thread.join().unwrap();
            }
        }
    }

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("riffstreak-recorder-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn writes_every_pushed_frame_even_through_a_small_ring() {
        let format = CaptureFormat { sample_rate: 48_000, channels: 2 };
        // A ring much smaller than the recording, so the writer has to keep up.
        let (producer, consumer) = RingBuffer::new(256);
        let source = FakeSource::start(producer, 2, 20_000);
        let pushed = Arc::clone(&source.pushed);
        let path = temp_path("ramp.wav");
        let recorder = Recorder::start(Box::new(source), consumer, format, path.clone()).unwrap();
        while pushed.load(Ordering::Relaxed) < 20_000 {
            thread::sleep(Duration::from_millis(5));
        }
        let summary = recorder.stop().unwrap();
        assert_eq!(summary.frames, 20_000);
        assert_eq!(summary.capture.frames, 20_000);
        assert!((summary.duration_secs() - 20_000.0 / 48_000.0).abs() < 1e-9);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes.len(), 44 + 20_000 * 4);
        // Frame 150 holds 0.5 in both channels.
        let at = 44 + 150 * 4;
        assert_eq!(i16::from_le_bytes([bytes[at], bytes[at + 1]]), 16384);
        assert_eq!(i16::from_le_bytes([bytes[at + 2], bytes[at + 3]]), 16384);
    }

    #[test]
    fn delays_only_the_chosen_channels() {
        let mut line = DelayLine::new(&ChannelDelay { channels: 1..2, frames: 2 });
        let mut frames = [1.0, 10.0, 2.0, 20.0, 3.0, 30.0];
        line.apply(&mut frames[..4], 2);
        line.apply(&mut frames[4..], 2); // carries over between chunks
        assert_eq!(frames, [1.0, 0.0, 2.0, 0.0, 3.0, 10.0]);
    }

    #[test]
    fn status_reports_the_peak_since_the_last_call() {
        let format = CaptureFormat { sample_rate: 48_000, channels: 1 };
        let (producer, consumer) = RingBuffer::new(1024);
        let source = FakeSource::start(producer, 1, 100);
        let pushed = Arc::clone(&source.pushed);
        let recorder = Recorder::start(Box::new(source), consumer, format, temp_path("peak.wav")).unwrap();
        while pushed.load(Ordering::Relaxed) < 100 {
            thread::sleep(Duration::from_millis(5));
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while recorder.status().frames_written < 100 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        // The peak was taken by the polls above; nothing new has arrived since.
        assert_eq!(recorder.status().recent_peak, 0.0);
        assert_eq!(recorder.stop().unwrap().peak, 0.99);
    }

    #[test]
    fn dropping_a_running_recorder_still_closes_the_file() {
        let format = CaptureFormat { sample_rate: 48_000, channels: 1 };
        let (producer, consumer) = RingBuffer::new(1024);
        let source = FakeSource::start(producer, 1, 10);
        let pushed = Arc::clone(&source.pushed);
        let path = temp_path("dropped.wav");
        let recorder = Recorder::start(Box::new(source), consumer, format, path.clone()).unwrap();
        while pushed.load(Ordering::Relaxed) < 10 {
            thread::sleep(Duration::from_millis(1));
        }
        drop(recorder);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 20);
    }
}
