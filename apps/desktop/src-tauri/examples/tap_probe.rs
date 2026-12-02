//! Records what an app plays through the same process-tap pipeline the app uses, without
//! starting RiffStreak. Checks the tap against Logic Pro (or any app) and the permission.
//!
//!   cargo run --example tap_probe -- --list
//!   cargo run --example tap_probe -- [--bundle com.apple.logic10 | --pid 1234] [--seconds 10] [--out DIR]
//!       [--also-pid 5678 | --also-web-audio-of 1234]   (a second stem, on channels 3-4)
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

    use app_lib::recording::{permission, process_tap, start_app_recording, CaptureTarget};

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
        let mut request = false;
        while let Some(arg) = args.next() {
            let mut value = || args.next().ok_or(format!("{arg} needs a value"));
            match arg.as_str() {
                "--list" => list = true,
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

        println!("target:     {target:?}");
        let mut stems = vec![target];
        if let Some(also) = also {
            println!("also:       {also:?}");
            stems.push(also);
        }
        let recorder = start_app_recording(&stems, &dir, "probe")?;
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
        Ok(())
    }
}
