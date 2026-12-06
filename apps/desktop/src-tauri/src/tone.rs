//! Gitar Tonu (logic-mcp) inside RiffStreak: starts its local server (127.0.0.1:4848) when the
//! app starts and stops it when the app quits. The Guitar Tone page shows its UI.
//!
//! Where Node and logic-mcp are comes from `launch.json`, which `logic-mcp/install.sh` writes:
//! `~/Library/Application Support/logic-mcp/launch.json` = `{ "node": "...", "dir": "..." }`.

use std::fs::OpenOptions;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

#[derive(Default)]
pub struct ToneServer(pub Mutex<Option<Child>>);

fn launch_file() -> Option<PathBuf> {
  let home = std::env::var_os("HOME")?;
  Some(PathBuf::from(home).join("Library/Application Support/logic-mcp/launch.json"))
}

/// Start the server unless it is not installed. If one is already running, the new process
/// sees the port in use and exits on its own.
pub fn start(state: &ToneServer) {
  let Some(file) = launch_file() else { return };
  let Ok(text) = std::fs::read_to_string(&file) else {
    log::warn!("Gitar Tonu: {} not found; run logic-mcp/install.sh", file.display());
    return;
  };
  let Ok(cfg) = serde_json::from_str::<serde_json::Value>(&text) else { return };
  let (Some(node), Some(dir)) = (cfg["node"].as_str(), cfg["dir"].as_str()) else { return };

  let home = std::env::var("HOME").unwrap_or_default();
  let node_dir = PathBuf::from(node).parent().map(|p| p.display().to_string()).unwrap_or_default();
  // Apps opened from Finder get a bare PATH; Claude Code and the tools need the usual one.
  let path = format!("{node_dir}:{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin");
  let log = OpenOptions::new().create(true).append(true).open("/tmp/gitar-tonu.log");
  let (out, err) = match log.and_then(|f| Ok((f.try_clone()?, f))) {
    Ok((a, b)) => (Stdio::from(a), Stdio::from(b)),
    Err(_) => (Stdio::null(), Stdio::null()),
  };
  match Command::new(node)
    .arg("dist/app.js")
    .current_dir(dir)
    .env("PATH", path)
    .stdin(Stdio::null())
    .stdout(out)
    .stderr(err)
    .spawn()
  {
    Ok(child) => {
      *state.0.lock().unwrap() = Some(child);
    }
    Err(e) => log::warn!("Gitar Tonu could not start: {e}"),
  }
}

pub fn stop(state: &ToneServer) {
  if let Some(mut child) = state.0.lock().unwrap().take() {
    let _ = child.kill();
    let _ = child.wait();
  }
}
