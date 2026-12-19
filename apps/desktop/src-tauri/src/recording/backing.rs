//! A take's backing without the metronome. RiffStreak plays the backing track, metronome and
//! count-in as one stream, so the recorded app stem (channels 2-3) holds all of them. After the
//! take the page renders the backing again without the metronome; this lines that render up
//! with the recorded stem and puts it in the stem's place.
//!
//! The render is one pass from where the take started, plus, for a looping take, one pass of the
//! loop. Each pass is found in the recording on its own (a loop restarts with a small gap), by
//! correlating loudness envelopes and then the samples around the best envelope match.
//!
//! The backing put in may leave out part of what played (the song's own guitar, so a take
//! practised over the full song keeps only the player's guitar over the rest): then the page also
//! renders what played, and the passes are found and the level matched with that render.

use std::io;
use std::path::Path;

use super::mix::{read_take, APP_CHANNELS};
use super::wav::header_bytes;

/// Envelope frames per second for the coarse search.
const ENVELOPE_RATE: u32 = 200;
/// The first pass starts within this long after the recording started (count-in at a slow speed
/// plus start-up).
const FIRST_PASS_WITHIN_SECS: f64 = 60.0;
/// Envelope seconds compared for each candidate start.
const MATCH_SECS: f64 = 10.0;
/// Samples compared for the exact start.
const FINE_SECS: f64 = 2.0;
/// A pass this much shorter than its window still counts (a take stopped mid-pass).
const MIN_MATCH_SECS: f64 = 1.0;
/// Weakest sample correlation accepted as the backing.
const MIN_SCORE: f32 = 0.4;
/// How early / late a loop pass may start after the previous one ended.
const LOOP_EARLY_SECS: f64 = 0.25;
const LOOP_LATE_SECS: f64 = 2.0;

/// How the render was placed.
#[derive(Debug, Clone, PartialEq)]
pub struct Replaced {
    /// Frame of the take where each pass starts.
    pub pass_starts: Vec<usize>,
    /// Gain applied to the render to match what was recorded.
    pub gain: f32,
}

/// A rendered backing: one pass from where the take started and, for a looping take, one pass of
/// the loop (stereo, interleaved, at the take's rate).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Render {
    pub first: Vec<i16>,
    pub looped: Option<Vec<i16>>,
}

impl Render {
    /// The pass placed `index`-th in the take: the first pass, then the loop pass.
    fn pass(&self, index: usize) -> &[i16] {
        if index == 0 {
            &self.first
        } else {
            self.looped.as_deref().unwrap_or(&[])
        }
    }
}

/// Puts `kept` in place of the take's app stem, as many loop passes as the recording holds. The
/// passes are found, and the level matched, with `played`: the render of what the take played,
/// when `kept` leaves part of it out (the song's guitar); `kept` itself when None. None when the
/// take has no app stem or the backing could not be found in it (the take is left unchanged).
pub fn replace(path: &Path, kept: &Render, played: Option<&Render>) -> io::Result<Option<Replaced>> {
    let (rate, channels, mut samples) = read_take(path)?;
    let played = played.unwrap_or(kept);
    if channels != 4 || kept.first.len() < 2 || played.first.len() < 2 {
        return Ok(None);
    }
    let Some(starts) = place(rate, &samples, played) else {
        return Ok(None);
    };
    let frames = samples.len() / 4;
    let gain = fitted_gain(&samples, &placed_stem(frames, &starts, played));
    let stem = placed_stem(frames, &starts, kept);
    for (frame, out) in samples.chunks_exact_mut(4).zip(stem.chunks_exact(2)) {
        for (channel, value) in APP_CHANNELS.zip(out) {
            frame[channel] = (value * gain).round().clamp(-32768.0, 32767.0) as i16;
        }
    }
    write_take(path, rate, 4, &samples)?;
    Ok(Some(Replaced { pass_starts: starts, gain }))
}

/// Drops the app stem: the take becomes guitar only (2 channels).
pub fn remove(path: &Path) -> io::Result<()> {
    let (rate, channels, samples) = read_take(path)?;
    if channels != 4 {
        return Ok(());
    }
    let guitar: Vec<i16> = samples.chunks_exact(4).flat_map(|f| [f[0], f[1]]).collect();
    write_take(path, rate, 2, &guitar)
}

fn write_take(path: &Path, rate: u32, channels: u16, samples: &[i16]) -> io::Result<()> {
    let data_bytes = u32::try_from(samples.len() * 2)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "recording too long"))?;
    let mut bytes = Vec::with_capacity(super::wav::HEADER_LEN + samples.len() * 2);
    bytes.extend_from_slice(&header_bytes(rate, channels, data_bytes));
    for sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    let temp = path.with_extension("wav.part");
    std::fs::write(&temp, &bytes)?;
    std::fs::rename(&temp, path)
}

/// `render`'s passes at `starts` in a silent stereo stem `frames` long.
fn placed_stem(frames: usize, starts: &[usize], render: &Render) -> Vec<f32> {
    let mut stem = vec![0.0_f32; frames * 2];
    for (index, start) in starts.iter().enumerate() {
        let pass = render.pass(index);
        let count = (pass.len() / 2).min(frames.saturating_sub(*start));
        for i in 0..count * 2 {
            stem[start * 2 + i] = f32::from(pass[i]);
        }
    }
    stem
}

/// A mono signal at three resolutions for the search.
struct Signal {
    samples: Vec<f32>,
    /// Averages of `DECIMATION` samples.
    decimated: Vec<f32>,
    /// Loudness every `hop` samples, short spikes (clicks) removed.
    envelope: Vec<f32>,
}

const DECIMATION: usize = 8;
/// Envelope frames on each side whose minimum is kept: spikes shorter than about 40 ms go.
const DESPIKE: usize = 4;

impl Signal {
    fn new(samples: Vec<f32>, hop: usize) -> Self {
        let decimated =
            samples.chunks(DECIMATION).map(|c| c.iter().sum::<f32>() / c.len() as f32).collect();
        let raw: Vec<f32> =
            samples.chunks(hop).map(|c| c.iter().map(|v| v.abs()).sum::<f32>() / c.len() as f32).collect();
        let envelope = (0..raw.len())
            .map(|i| {
                let lo = i.saturating_sub(DESPIKE);
                let hi = (i + DESPIKE + 1).min(raw.len());
                raw[lo..hi].iter().copied().fold(f32::MAX, f32::min)
            })
            .collect();
        Self { samples, decimated, envelope }
    }
}

/// The frame of the take (4-channel `take`) where each pass of `render` starts: the first pass,
/// then every loop pass.
fn place(rate: u32, take: &[i16], render: &Render) -> Option<Vec<usize>> {
    let hop = hop(rate);
    let recorded = Signal::new(take.chunks_exact(4).map(|f| mono(f[2], f[3])).collect(), hop);
    let total = recorded.samples.len();
    let secs = |s: f64| (s * f64::from(rate)).round() as usize;

    let first_signal = Signal::new(stereo_to_mono(&render.first), hop);
    let limit = secs(FIRST_PASS_WITHIN_SECS).min(total);
    let (start, _) = find(rate, &recorded, &first_signal, 0, limit)?;
    let mut starts = vec![start];
    let Some(looped) = render.looped.as_deref() else {
        return Some(starts);
    };
    let loop_signal = Signal::new(stereo_to_mono(looped), hop);
    let mut end = start + first_signal.samples.len();
    while end + secs(MIN_MATCH_SECS) < total && !loop_signal.samples.is_empty() {
        let lo = end.saturating_sub(secs(LOOP_EARLY_SECS));
        let hi = (end + secs(LOOP_LATE_SECS)).min(total);
        let Some((start, _)) = find(rate, &recorded, &loop_signal, lo, hi) else {
            break;
        };
        starts.push(start);
        end = start + loop_signal.samples.len();
    }
    Some(starts)
}

fn mono(left: i16, right: i16) -> f32 {
    (f32::from(left) + f32::from(right)) * 0.5
}

fn stereo_to_mono(samples: &[i16]) -> Vec<f32> {
    samples.chunks_exact(2).map(|f| mono(f[0], f[1])).collect()
}

fn hop(rate: u32) -> usize {
    (rate / ENVELOPE_RATE).max(1) as usize
}

/// Pearson correlation of the common length of `a` and `b`; 0 when either is flat.
fn correlation(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let (a, b) = (&a[..n], &b[..n]);
    let mean = |x: &[f32]| x.iter().map(|v| f64::from(*v)).sum::<f64>() / n as f64;
    let (ma, mb) = (mean(a), mean(b));
    let (mut ab, mut aa, mut bb) = (0.0_f64, 0.0_f64, 0.0_f64);
    for (x, y) in a.iter().zip(b) {
        let (x, y) = (f64::from(*x) - ma, f64::from(*y) - mb);
        ab += x * y;
        aa += x * x;
        bb += y * y;
    }
    if aa <= 0.0 || bb <= 0.0 {
        0.0
    } else {
        (ab / (aa * bb).sqrt()) as f32
    }
}

/// Coarse candidates kept for the exact search (music repeats, so the best envelope match can
/// be a beat or a bar off).
const CANDIDATES: usize = 8;

/// The frame in `lo..hi` where `pass` starts in `recorded`, with the sample correlation there.
fn find(rate: u32, recorded: &Signal, pass: &Signal, lo: usize, hi: usize) -> Option<(usize, f32)> {
    let hop = hop(rate);
    let window = pass.envelope.len().min((MATCH_SECS * f64::from(ENVELOPE_RATE)) as usize);
    let min_window = ((MIN_MATCH_SECS * f64::from(ENVELOPE_RATE)) as usize).min(window).max(1);

    // Coarse: envelope matches one hop apart; keep the best local maxima.
    let mut scores = Vec::new();
    for lag in lo / hop..=hi / hop {
        let available = recorded.envelope.len().saturating_sub(lag).min(window);
        if available < min_window {
            break;
        }
        scores.push((lag, correlation(&recorded.envelope[lag..lag + available], &pass.envelope[..available])));
    }
    let mut peaks: Vec<(usize, f32)> = (0..scores.len())
        .filter(|&i| {
            let s = scores[i].1;
            (i == 0 || scores[i - 1].1 <= s) && (i + 1 == scores.len() || scores[i + 1].1 < s)
        })
        .map(|i| scores[i])
        .collect();
    peaks.sort_by(|a, b| b.1.total_cmp(&a.1));
    peaks.truncate(CANDIDATES);

    // Exact: the loudest stretch of the pass, first on averaged samples, then on samples.
    // Only the part of the pass the recording can still hold (a take stopped mid-pass).
    let searched = (window * hop).min(pass.samples.len()).min(recorded.samples.len().saturating_sub(lo));
    let searched = searched.max((MIN_MATCH_SECS * f64::from(rate)) as usize).min(pass.samples.len());
    let fine = ((FINE_SECS * f64::from(rate)) as usize).min(searched);
    let offset = loudest_stretch(&pass.samples[..searched], fine, hop);
    let score_at = |start: usize| -> f32 {
        let at = start + offset;
        if at >= recorded.samples.len() {
            return f32::MIN;
        }
        let n = fine.min(recorded.samples.len() - at);
        if n < fine / 2 {
            return f32::MIN;
        }
        correlation(&recorded.samples[at..at + n], &pass.samples[offset..offset + n])
    };
    let decimated_score = |start: usize| -> f32 {
        let at = (start + offset) / DECIMATION;
        let from = offset / DECIMATION;
        let n = (fine / DECIMATION).min(recorded.decimated.len().saturating_sub(at));
        if n < fine / DECIMATION / 2 {
            return f32::MIN;
        }
        correlation(&recorded.decimated[at..at + n], &pass.decimated[from..from + n])
    };
    let mut best: Option<(usize, f32)> = None;
    for (lag, _) in peaks {
        let coarse = lag * hop;
        let around = coarse.saturating_sub(2 * hop)..=coarse + 2 * hop;
        let Some(mid) = around.step_by(DECIMATION).max_by(|a, b| decimated_score(*a).total_cmp(&decimated_score(*b)))
        else {
            continue;
        };
        for start in mid.saturating_sub(DECIMATION)..=mid + DECIMATION {
            let score = score_at(start);
            if best.map_or(true, |(_, s)| score > s) {
                best = Some((start, score));
            }
        }
    }
    best.filter(|(_, score)| *score >= MIN_SCORE)
}

/// Start (a multiple of `hop`) of the loudest `length` samples of `samples`.
fn loudest_stretch(samples: &[f32], length: usize, hop: usize) -> usize {
    if samples.len() <= length {
        return 0;
    }
    let energy = |start: usize| samples[start..start + length].iter().map(|v| v * v).sum::<f32>();
    (0..=samples.len() - length).step_by(hop).max_by(|a, b| energy(*a).total_cmp(&energy(*b))).unwrap_or(0)
}

/// Least-squares gain from the placed render (`stem`, stereo) to the recorded app stem.
fn fitted_gain(take: &[i16], stem: &[f32]) -> f32 {
    let (mut cross, mut power) = (0.0_f64, 0.0_f64);
    for (frame, placed) in take.chunks_exact(4).zip(stem.chunks_exact(2)) {
        for (channel, value) in APP_CHANNELS.zip(placed) {
            cross += f64::from(frame[channel]) * f64::from(*value);
            power += f64::from(*value) * f64::from(*value);
        }
    }
    if power <= 0.0 {
        1.0
    } else {
        ((cross / power) as f32).clamp(0.05, 4.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recording::wav::WavWriter;

    const RATE: u32 = 48_000;

    /// Music-like stereo test signal: notes of decaying noise and tone, `secs` long.
    fn backing(secs: f64, seed: u32) -> Vec<i16> {
        let mut state = seed;
        let mut random = move || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0
        };
        let frames = (secs * f64::from(RATE)) as usize;
        let mut out = Vec::with_capacity(frames * 2);
        let note = RATE as usize / 4;
        let mut level = 0.0;
        let mut freq = 110.0;
        for i in 0..frames {
            if i % note == 0 {
                level = 0.2 + 0.25 * (random() + 1.0);
                freq = 80.0 + 300.0 * (random() + 1.0);
            }
            let t = (i % note) as f32 / RATE as f32;
            let decay = (-t * 6.0).exp();
            let tone = (2.0 * std::f32::consts::PI * freq * i as f32 / RATE as f32).sin();
            let v = level * decay * (0.6 * tone + 0.4 * random()) * 12_000.0;
            out.push(v as i16);
            out.push((v * 0.8) as i16);
        }
        out
    }

    /// A take: silent guitar channels, and the app stem holding `stem` (stereo) plus a click
    /// every half second from `click_from`.
    fn take(name: &str, stem: &[f32], click_from: usize) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("riffstreak-backing-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        let mut wav = WavWriter::create(&path, RATE, 4).unwrap();
        let frames = stem.len() / 2;
        let mut samples = Vec::with_capacity(frames * 4);
        for f in 0..frames {
            let click = f >= click_from && (f - click_from) % (RATE as usize / 2) < 120;
            let c = if click { 0.6 } else { 0.0 };
            samples.extend_from_slice(&[0.01, 0.01, stem[2 * f] / 32768.0 + c, stem[2 * f + 1] / 32768.0 + c]);
        }
        wav.write_samples(&samples).unwrap();
        wav.finish().unwrap();
        path
    }

    fn put(stem: &mut [f32], at: usize, pass: &[i16], gain: f32) {
        for (i, v) in pass.iter().enumerate() {
            if let Some(slot) = stem.get_mut(at * 2 + i) {
                *slot += f32::from(*v) * gain;
            }
        }
    }

    fn render_of(first: &[i16], looped: Option<&[i16]>) -> Render {
        Render { first: first.to_vec(), looped: looped.map(<[i16]>::to_vec) }
    }

    fn sum(a: &[i16], b: &[i16]) -> Vec<i16> {
        a.iter().zip(b).map(|(x, y)| x.saturating_add(*y)).collect()
    }

    #[test]
    fn replaces_the_stem_with_the_render_without_clicks() {
        let render = backing(6.0, 1);
        let start = 61_234; // after a count-in
        let mut stem = vec![0.0; (start + render.len() / 2 + RATE as usize) * 2];
        put(&mut stem, start, &render, 0.7);
        let path = take("single.wav", &stem, 0);
        let replaced = replace(&path, &render_of(&render, None), None).unwrap().expect("found");
        assert_eq!(replaced.pass_starts, vec![start]);
        assert!((replaced.gain - 0.7).abs() < 0.05, "{}", replaced.gain);

        let (_, channels, samples) = read_take(&path).unwrap();
        assert_eq!(channels, 4);
        // The count-in clicks before the backing are gone, and so are the clicks over it.
        assert!(samples.chunks_exact(4).take(start).all(|f| f[2] == 0 && f[3] == 0));
        let worst = samples
            .chunks_exact(4)
            .enumerate()
            .skip(start)
            .take(render.len() / 2)
            .map(|(f, s)| (f32::from(s[2]) - f32::from(render[(f - start) * 2]) * replaced.gain).abs())
            .fold(0.0, f32::max);
        assert!(worst < 300.0, "{worst}");
        // The guitar is untouched.
        assert!(samples.chunks_exact(4).all(|f| f[0] == 328));
    }

    #[test]
    fn finds_every_loop_pass_and_a_stopped_last_one() {
        let first = backing(3.0, 2);
        let looped = backing(4.0, 3);
        let starts = [24_000, 24_000 + 144_000 + 480, 24_000 + 144_000 + 480 + 192_000 + 960];
        let mut stem = vec![0.0; (starts[2] + 96_000) * 2]; // stopped 2 s into the third pass
        put(&mut stem, starts[0], &first, 0.5);
        put(&mut stem, starts[1], &looped, 0.5);
        put(&mut stem, starts[2], &looped, 0.5);
        let path = take("loop.wav", &stem, 0);
        let replaced = replace(&path, &render_of(&first, Some(&looped)), None).unwrap().expect("found");
        assert_eq!(replaced.pass_starts, starts.to_vec());
    }

    #[test]
    fn puts_the_rest_where_the_played_render_is_found() {
        // The take played the full song: a guitar that dominates (alone for the first 3 s), then
        // the rest. Only the rest is kept, found and levelled with the full render.
        let rest_first = [vec![0; RATE as usize * 3 * 2], backing(4.0, 6)].concat();
        let guitar_first: Vec<i16> = backing(7.0, 7).iter().map(|v| (f32::from(*v) * 2.5) as i16).collect();
        let full_first = sum(&rest_first, &guitar_first);
        let rest_loop = backing(3.0, 8);
        let full_loop = sum(&rest_loop, &backing(3.0, 9));
        let starts = [30_000, 30_000 + 336_000 + 600];
        let mut stem = vec![0.0; (starts[1] + 144_000 + RATE as usize) * 2];
        put(&mut stem, starts[0], &full_first, 0.6);
        put(&mut stem, starts[1], &full_loop, 0.6);
        let path = take("rest.wav", &stem, 0);

        let kept = render_of(&rest_first, Some(&rest_loop));
        let played = render_of(&full_first, Some(&full_loop));
        // Without the full render, the guitar-only start is not found.
        let before = std::fs::read(&path).unwrap();
        assert_eq!(replace(&path, &kept, None).unwrap(), None);
        assert_eq!(std::fs::read(&path).unwrap(), before);

        let replaced = replace(&path, &kept, Some(&played)).unwrap().expect("found");
        assert_eq!(replaced.pass_starts, starts.to_vec());
        assert!((replaced.gain - 0.6).abs() < 0.05, "{}", replaced.gain);
        let (_, _, samples) = read_take(&path).unwrap();
        let app = |frame: usize| samples[frame * 4 + 2];
        // The guitar's 3 s alone are silent now; the rest is in at the level heard.
        assert!((starts[0]..starts[0] + RATE as usize * 3).all(|f| app(f) == 0));
        let worst = (0..rest_loop.len() / 2)
            .map(|i| (f32::from(app(starts[1] + i)) - f32::from(rest_loop[i * 2]) * replaced.gain).abs())
            .fold(0.0, f32::max);
        assert!(worst < 300.0, "{worst}");
    }

    #[test]
    fn leaves_a_take_without_the_backing_alone() {
        let render = backing(4.0, 4);
        let other = backing(8.0, 5);
        let mut stem = vec![0.0; other.len()];
        put(&mut stem, 0, &other, 1.0);
        let path = take("other.wav", &stem, 0);
        let before = std::fs::read(&path).unwrap();
        assert_eq!(replace(&path, &render_of(&render, None), None).unwrap(), None);
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn removing_the_stem_keeps_the_guitar() {
        let path = take("remove.wav", &[0.0; 200], 0);
        remove(&path).unwrap();
        let (_, channels, samples) = read_take(&path).unwrap();
        assert_eq!(channels, 2);
        assert_eq!(samples.len(), 200);
        assert!(samples.iter().all(|s| *s == 328));
    }
}
