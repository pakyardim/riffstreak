//! Session report card: save the PNG the frontend rendered, or put it on the clipboard when the
//! webview's own Clipboard API is not available (WKWebView inside Tauri, for instance).

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const DEFAULT_NAME: &str = "riffstreak-report";

/// The PNG bytes (raw IPC body) and a safe file name (`x-file-name` header).
fn payload<'a>(request: &'a Request<'_>) -> Result<(&'a [u8], String), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes.".into());
    };
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err("Not a PNG image.".into());
    }
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or(DEFAULT_NAME);
    Ok((bytes.as_slice(), sanitize_file_name(name)))
}

/// ASCII letters, digits, `-` and `_` only, so the name can never leave the target folder.
fn sanitize_file_name(name: &str) -> String {
    let stem = name.strip_suffix(".png").unwrap_or(name);
    let cleaned: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(100)
        .collect();
    let cleaned = cleaned.trim_matches('-');
    format!("{}.png", if cleaned.is_empty() { DEFAULT_NAME } else { cleaned })
}

/// `name.png`, else `name-2.png`, `name-3.png`, ... so earlier cards are kept.
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let stem = name.strip_suffix(".png").unwrap_or(name);
    (2..1000)
        .map(|i| dir.join(format!("{stem}-{i}.png")))
        .find(|p| !p.exists())
        .unwrap_or(first)
}

/// Shows the saved file in Finder / Explorer / the file manager (best effort).
pub(crate) fn reveal(path: &Path) {
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let result = Command::new("explorer")
        .arg(format!("/select,{}", path.display()))
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open")
        .arg(path.parent().unwrap_or(path))
        .spawn();
    if let Err(e) = result {
        log::warn!("could not reveal {}: {e}", path.display());
    }
}

/// Saves the report card to Downloads (Desktop as a fallback) and returns its path.
#[tauri::command]
pub fn save_share_image(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let (bytes, name) = payload(&request)?;
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().desktop_dir())
        .map_err(|e| format!("No Downloads folder: {e}"))?;
    let path = unique_path(&dir, &name);
    std::fs::write(&path, bytes).map_err(|e| format!("Could not save the image: {e}"))?;
    reveal(&path);
    Ok(path.to_string_lossy().into_owned())
}

/// Copies the report card to the clipboard as an image.
#[tauri::command]
pub fn copy_share_image(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let (bytes, name) = payload(&request)?;
    let dir = app
        .path()
        .temp_dir()
        .map_err(|e| e.to_string())?
        .join("riffstreak-share");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    std::fs::write(&path, bytes).map_err(|e| format!("Could not write the image: {e}"))?;
    copy_png_file(&path)
}

#[cfg(target_os = "macos")]
fn copy_png_file(path: &Path) -> Result<(), String> {
    // `set the clipboard` runs inside osascript itself: no Automation permission prompt.
    let p = path
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let script = format!("set the clipboard to (read (POSIX file \"{p}\") as «class PNGf»)");
    let out = Command::new("osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Could not copy the image: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

#[cfg(target_os = "windows")]
fn copy_png_file(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let p = path.to_string_lossy().replace('\'', "''");
    let script = format!(
        "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \
         [System.Windows.Forms.Clipboard]::SetImage([System.Drawing.Image]::FromFile('{p}'))"
    );
    let out = Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Could not copy the image: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn copy_png_file(path: &Path) -> Result<(), String> {
    use std::fs::File;
    use std::process::Stdio;
    // Both tools keep serving the clipboard in the background, so do not wait for them.
    let attempts: [(&str, &[&str]); 2] = [
        ("wl-copy", &["--type", "image/png"]),
        ("xclip", &["-selection", "clipboard", "-t", "image/png", "-i"]),
    ];
    for (tool, args) in attempts {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let spawned = Command::new(tool)
            .args(args)
            .stdin(Stdio::from(file))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        if spawned.is_ok() {
            return Ok(());
        }
    }
    Err("Install wl-clipboard or xclip to copy images, or use Save instead.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_stay_in_the_folder() {
        assert_eq!(sanitize_file_name("../../etc/passwd"), "etc-passwd.png");
        assert_eq!(sanitize_file_name("riffstreak-song-2026-12-01.png"), "riffstreak-song-2026-12-01.png");
        assert_eq!(sanitize_file_name(".png"), "riffstreak-report.png");
        assert_eq!(sanitize_file_name("a b/c\\d"), "a-b-c-d.png");
    }
}
