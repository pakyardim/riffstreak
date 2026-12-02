//! The "System Audio Recording" permission a process tap needs (TCC service
//! kTCCServiceAudioCapture). Without it the tap runs but delivers silence.
//!
//! macOS has no public API to check or request it, so the private TCC functions are looked up at
//! run time; when they are missing the status is `Unknown`. RiffStreak ships outside the Mac App
//! Store, where private API use is not reviewed.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Authorized,
    Denied,
    /// Not asked yet, or the status could not be read.
    Unknown,
    /// This system cannot record other apps at all (not macOS, or macOS before 14.2).
    Unsupported,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::Permission;
    use std::ffi::{c_int, c_void};
    use std::sync::{mpsc, OnceLock};
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2_foundation::NSString;

    const SERVICE: &str = "kTCCServiceAudioCapture";

    type PreflightFn = unsafe extern "C" fn(service: *const c_void, options: *const c_void) -> c_int;
    type RequestFn =
        unsafe extern "C" fn(service: *const c_void, options: *const c_void, completion: *const c_void);

    struct Tcc {
        preflight: PreflightFn,
        request: RequestFn,
    }

    fn tcc() -> Option<&'static Tcc> {
        static TCC: OnceLock<Option<Tcc>> = OnceLock::new();
        TCC.get_or_init(|| unsafe {
            let handle = libc::dlopen(
                c"/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC".as_ptr(),
                libc::RTLD_NOW,
            );
            if handle.is_null() {
                return None;
            }
            let preflight = libc::dlsym(handle, c"TCCAccessPreflight".as_ptr());
            let request = libc::dlsym(handle, c"TCCAccessRequest".as_ptr());
            if preflight.is_null() || request.is_null() {
                return None;
            }
            Some(Tcc {
                preflight: std::mem::transmute::<*mut c_void, PreflightFn>(preflight),
                request: std::mem::transmute::<*mut c_void, RequestFn>(request),
            })
        })
        .as_ref()
    }

    pub fn status() -> Permission {
        if !crate::recording::process_tap::is_supported() {
            return Permission::Unsupported;
        }
        let Some(tcc) = tcc() else {
            return Permission::Unknown;
        };
        // NSString is toll-free bridged to CFString.
        let service = NSString::from_str(SERVICE);
        match unsafe { (tcc.preflight)(Retained::as_ptr(&service).cast(), std::ptr::null()) } {
            0 => Permission::Authorized,
            1 => Permission::Denied,
            _ => Permission::Unknown,
        }
    }

    pub fn request(timeout: Duration) -> Permission {
        if !crate::recording::process_tap::is_supported() {
            return Permission::Unsupported;
        }
        let Some(tcc) = tcc() else {
            return Permission::Unknown;
        };
        let (sender, receiver) = mpsc::channel();
        // void (^)(Boolean granted); TCC keeps its own reference to the block.
        let completion = RcBlock::new(move |granted: u8| {
            let _ = sender.send(granted != 0);
        });
        let service = NSString::from_str(SERVICE);
        unsafe {
            (tcc.request)(
                Retained::as_ptr(&service).cast(),
                std::ptr::null(),
                RcBlock::as_ptr(&completion).cast(),
            );
        }
        match receiver.recv_timeout(timeout) {
            Ok(true) => Permission::Authorized,
            Ok(false) => Permission::Denied,
            Err(_) => status(),
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::Permission;
    use std::time::Duration;

    pub fn status() -> Permission {
        Permission::Unsupported
    }

    pub fn request(_timeout: Duration) -> Permission {
        Permission::Unsupported
    }
}

/// The current permission, without asking.
pub fn status() -> Permission {
    imp::status()
}

/// Shows the system prompt if the user has not answered yet and waits up to `timeout` for the
/// answer. Blocks the calling thread.
pub fn request(timeout: std::time::Duration) -> Permission {
    imp::request(timeout)
}
