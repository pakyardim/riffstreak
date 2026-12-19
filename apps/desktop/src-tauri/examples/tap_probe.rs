//! Records what an app plays through the same process-tap pipeline the app uses, without
//! starting RiffStreak. Checks the tap against Logic Pro (or any app) and the permission.
//!
//!   cargo run --example tap_probe -- --list
//!   cargo run --example tap_probe -- [--bundle com.apple.logic10 | --pid 1234] [--seconds 10] [--out DIR]
//!       [--also-pid 5678 | --also-web-audio-of 1234]   (a second stem, on channels 3-4)
//!   cargo run --example tap_probe -- --input "MacBook Pro Microphone" [--channel left] [--also-pid 5678]
//!       (the input on channels 1-2, the --also stem delayed by the devices' latency on 3-4)
//!   cargo run --example tap_probe -- --devices
//!   cargo run --example tap_probe -- --request-permission
//!
//! Run from a terminal, macOS asks the terminal app (not RiffStreak) for the permission.

#[cfg(target_os = "macos")]
fn main() {
    if let Err(err) = probe::run() {
        eprintln!("error: {err}");
        std::process::exit(1);
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("tap_probe only runs on macOS.");
}

#[cfg(target_os = "macos")]
mod probe {
    use std::path::PathBuf;
    use std::thread;
    use std::time::Duration;

    use app_lib::recording::devices::{self, Direction};
    use app_lib::recording::{
        permission, process_tap, start_app_recording, start_input_recording, CaptureTarget,
        InputChannel, InputChoice,
    };

    fn db(peak: f32) -> String {
        if peak > 0.0 {
            format!("{:6.1} dBFS", 20.0 * peak.log10())
        } else {
            "silence".into()
        }
    }

    pub fn run() -> Result<(), String> {
        let mut args = std::env::args().skip(1);
        let mut target = CaptureTarget::logic_pro();
        let mut also: Option<CaptureTarget> = None;
        let mut seconds = 10u64;
        let mut dir = std::env::temp_dir().join("riffstreak-tap-probe");
        let mut list = false;
        let mut list_devices = false;
        let mut input: Option<InputChoice> = None;
        let mut channel = InputChannel::Left;
        let mut request = false;
        let mut replace_backing: Option<PathBuf> = None;
        while let Some(arg) = args.next() {
            let mut value = || args.next().ok_or(format!("{arg} needs a value"));
            match arg.as_str() {
                "--list" => list = true,
                "--devices" => list_devices = true,
                "--input" => {
                    let name = value()?;
                    let device_name = (name != "default").then_some(name);
                    input = Some(InputChoice { device_name, channel: InputChannel::Left });
                }
                "--channel" => {
                    channel = match value()?.as_str() {
                        "left" => InputChannel::Left,
                        "right" => InputChannel::Right,
                        "mix" => InputChannel::Mix,
                        other => return Err(format!("bad --channel {other}")),
                    };
                }
                "--request-permission" => request = true,
                "--bundle" => target = CaptureTarget::BundleId(value()?),
                "--pid" => target = CaptureTarget::Pid(value()?.parse().map_err(|_| "bad --pid")?),
                "--also-pid" => {
                    also = Some(CaptureTarget::Pid(value()?.parse().map_err(|_| "bad --also-pid")?));
                }
                "--also-web-audio-of" => {
                    let pid = value()?.parse().map_err(|_| "bad --also-web-audio-of")?;
                    also = Some(CaptureTarget::WebAudioOf(pid));
                }
                "--seconds" => seconds = value()?.parse().map_err(|_| "bad --seconds")?,
                "--out" => dir = PathBuf::from(value()?),
                // A 16-bit stereo WAV at the take's rate: put it in place of the app stem after
                // recording (what the app does with the backing rendered without the metronome).
                "--replace-backing" => replace_backing = Some(PathBuf::from(value()?)),
                other => return Err(format!("unknown argument {other}")),
            }
        }

        println!("supported:  {}", process_tap::is_supported());
        println!("permission: {:?}", permission::status());
        if request {
            println!("asked:      {:?}", permission::request(Duration::from_secs(60)));
            return Ok(());
        }
        if list {
            for p in process_tap::list_processes()? {
                println!(
                    "  object {:>4}  pid {:>6}  {}  {}",
                    p.object_id,
                    p.pid,
                    if p.is_running_output { "playing" } else { "idle   " },
                    if p.bundle_id.is_empty() { "(no bundle id)" } else { &p.bundle_id },
                );
            }
            return Ok(());
        }

        if list_devices {
            for d in devices::devices() {
                println!(
                    "  {:<32} in {:>2} ({:5.1} ms)  out {:>2} ({:5.1} ms)  {}",
                    d.name,
                    d.input_channels,
                    devices::latency_secs(d.id, Direction::Input) * 1000.0,
                    d.output_channels,
                    devices::latency_secs(d.id, Direction::Output) * 1000.0,
                    d.uid,
                );
            }
            return Ok(());
        }

        let recorder = if let Some(mut input) = input {
            input.channel = channel;
            println!("input:      {input:?}");
            if let Some(also) = &also {
                println!("also:       {also:?}");
            }
            let (recorder, name) = start_input_recording(&input, also.as_ref(), &dir, "probe")?;
            println!("device:     {name}");
            recorder
        } else {
            println!("target:     {target:?}");
            let mut stems = vec![target];
            if let Some(also) = also {
                println!("also:       {also:?}");
                stems.push(also);
            }
            start_app_recording(&stems, &dir, "probe")?
        };
        let format = recorder.format();
        println!("format:     {} Hz, {} channel(s)", format.sample_rate, format.channels);
        println!("file:       {}", recorder.path().display());
        for _ in 0..seconds {
            thread::sleep(Duration::from_secs(1));
            let status = recorder.status();
            println!(
                "  {:4.1}s  written {:6.2}s  level {}  callbacks {:5}  dropped {}",
                status.elapsed.as_secs_f64(),
                status.frames_written as f64 / f64::from(format.sample_rate),
                db(status.recent_peak),
                status.capture.callbacks,
                status.capture.dropped_frames,
            );
        }
        let summary = recorder.stop()?;
        println!(
            "done:       {:.2}s, peak {}, {} frames dropped",
            summary.duration_secs(),
            db(summary.peak),
            summary.capture.dropped_frames,
        );
        for (channel, peak) in summary.channel_peaks.iter().enumerate() {
            println!("  channel {}: peak {}", channel + 1, db(*peak));
        }
        if summary.peak == 0.0 {
            println!("            all silence: nothing played, or the permission is missing");
        }
        if let Some(file) = replace_backing {
            let bytes = std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
            let samples: Vec<i16> =
                bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
            let original = summary.path.with_extension("orig.wav");
            std::fs::copy(&summary.path, &original).map_err(|e| e.to_string())?;
            println!("original:   {}", original.display());
            let started = std::time::Instant::now();
            let render = app_lib::recording::backing::Render { first: samples, looped: None };
            let stems = [app_lib::recording::backing::Stem { render, played: 1.0 }];
            let replaced = app_lib::recording::backing::replace(&summary.path, &stems)
                .map_err(|e| format!("replace: {e}"))?;
            println!("replaced:   {replaced:?} in {:.2}s", started.elapsed().as_secs_f64());
        }
        Ok(())
    }
}
