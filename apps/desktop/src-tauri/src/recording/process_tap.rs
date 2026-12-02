//! Captures what apps play (Logic Pro, and RiffStreak's own backing track) with Core Audio
//! process taps (macOS 14.2+).
//!
//!   CATapDescription per stem (stereo mixdown of that app's process objects)
//!     -> AudioHardwareCreateProcessTap
//!     -> private aggregate device whose only inputs are the taps, in stem order
//!     -> IO proc on the aggregate device: copies every tap's input into a lock-free ring
//!
//! All taps of one capture run in the same IO proc, so the stems are sample-aligned. Taps are
//! unmuted: the apps keep playing to their own outputs while they are recorded. The IO proc runs on Core Audio's real-time thread, so it only copies samples into
//! the ring (no locks, allocation or I/O); the recorder's writer thread drains it to disk.
//!
//! `AudioHardwareCreateProcessTap` / `AudioHardwareDestroyProcessTap` only exist on macOS 14.2
//! and later, so they are looked up at run time: linking them directly would stop the app from
//! launching on older macOS versions. CATapDescription is looked up by name for the same reason.
//!
//! Without the "System Audio Recording" permission the tap still runs but delivers silence.

use std::cell::UnsafeCell;
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, Message};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSUUID};
use rtrb::{Consumer, Producer, RingBuffer};

use super::recorder::{CaptureFormat, CaptureSource, CaptureStats};

// ---------------------------------------------------------------------------------------------
// Core Audio FFI (only what this module uses)

pub(super) type AudioObjectID = u32;
pub(super) type OSStatus = i32;

pub(super) const fn fourcc(code: &[u8; 4]) -> u32 {
    (code[0] as u32) << 24 | (code[1] as u32) << 16 | (code[2] as u32) << 8 | code[3] as u32
}

pub(super) const SYSTEM_OBJECT: AudioObjectID = 1;
pub(super) const SCOPE_GLOBAL: u32 = fourcc(b"glob");
pub(super) const SCOPE_INPUT: u32 = fourcc(b"inpt");
pub(super) const SCOPE_OUTPUT: u32 = fourcc(b"outp");
const ELEMENT_MAIN: u32 = 0;
const HARDWARE_PROCESS_OBJECT_LIST: u32 = fourcc(b"prs#");
const PROCESS_PID: u32 = fourcc(b"ppid");
const PROCESS_BUNDLE_ID: u32 = fourcc(b"pbid");
const PROCESS_IS_RUNNING_OUTPUT: u32 = fourcc(b"piro");
const TAP_FORMAT: u32 = fourcc(b"tfmt");
const DEVICE_NOMINAL_SAMPLE_RATE: u32 = fourcc(b"nsrt");
pub(super) const DEVICE_STREAM_CONFIGURATION: u32 = fourcc(b"slay");
const FORMAT_LINEAR_PCM: u32 = fourcc(b"lpcm");
const FORMAT_FLAG_IS_FLOAT: u32 = 1 << 0;

/// Channels one capture can record; bounds the IO proc's per-channel table.
const MAX_CHANNELS: usize = 8;

#[repr(C)]
struct AudioObjectPropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct AudioStreamBasicDescription {
    sample_rate: f64,
    format_id: u32,
    format_flags: u32,
    bytes_per_packet: u32,
    frames_per_packet: u32,
    bytes_per_frame: u32,
    channels_per_frame: u32,
    bits_per_channel: u32,
    reserved: u32,
}

#[repr(C)]
pub(super) struct AudioBuffer {
    pub(super) number_channels: u32,
    data_byte_size: u32,
    data: *mut c_void,
}

/// Variable-length in C: `number_buffers` entries follow, only the first is declared.
#[repr(C)]
pub(super) struct AudioBufferList {
    pub(super) number_buffers: u32,
    pub(super) buffers: [AudioBuffer; 1],
}

/// Opaque here: the IO proc never reads the time stamps.
#[repr(C)]
struct AudioTimeStamp {
    _private: [u8; 0],
}

type AudioDeviceIOProc = unsafe extern "C" fn(
    device: AudioObjectID,
    now: *const AudioTimeStamp,
    input_data: *const AudioBufferList,
    input_time: *const AudioTimeStamp,
    output_data: *mut AudioBufferList,
    output_time: *const AudioTimeStamp,
    client_data: *mut c_void,
) -> OSStatus;
type AudioDeviceIOProcID = Option<AudioDeviceIOProc>;

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(
        object: AudioObjectID,
        address: *const AudioObjectPropertyAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        out_size: *mut u32,
    ) -> OSStatus;
    fn AudioObjectGetPropertyData(
        object: AudioObjectID,
        address: *const AudioObjectPropertyAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        io_size: *mut u32,
        out_data: *mut c_void,
    ) -> OSStatus;
    fn AudioHardwareCreateAggregateDevice(
        description: *const c_void,
        out_device: *mut AudioObjectID,
    ) -> OSStatus;
    fn AudioHardwareDestroyAggregateDevice(device: AudioObjectID) -> OSStatus;
    fn AudioDeviceCreateIOProcID(
        device: AudioObjectID,
        io_proc: AudioDeviceIOProc,
        client_data: *mut c_void,
        out_id: *mut AudioDeviceIOProcID,
    ) -> OSStatus;
    fn AudioDeviceDestroyIOProcID(device: AudioObjectID, id: AudioDeviceIOProcID) -> OSStatus;
    fn AudioDeviceStart(device: AudioObjectID, id: AudioDeviceIOProcID) -> OSStatus;
    fn AudioDeviceStop(device: AudioObjectID, id: AudioDeviceIOProcID) -> OSStatus;
}

type CreateProcessTapFn =
    unsafe extern "C" fn(description: *mut AnyObject, out_tap: *mut AudioObjectID) -> OSStatus;
type DestroyProcessTapFn = unsafe extern "C" fn(tap: AudioObjectID) -> OSStatus;

struct TapFunctions {
    create: CreateProcessTapFn,
    destroy: DestroyProcessTapFn,
}

/// The tap functions, or None before macOS 14.2.
fn tap_functions() -> Option<&'static TapFunctions> {
    static FUNCTIONS: OnceLock<Option<TapFunctions>> = OnceLock::new();
    FUNCTIONS
        .get_or_init(|| unsafe {
            // CoreAudio is linked (see the extern block), so the default search finds it.
            let create = libc::dlsym(libc::RTLD_DEFAULT, c"AudioHardwareCreateProcessTap".as_ptr());
            let destroy = libc::dlsym(libc::RTLD_DEFAULT, c"AudioHardwareDestroyProcessTap".as_ptr());
            if create.is_null() || destroy.is_null() {
                return None;
            }
            Some(TapFunctions {
                create: std::mem::transmute::<*mut c_void, CreateProcessTapFn>(create),
                destroy: std::mem::transmute::<*mut c_void, DestroyProcessTapFn>(destroy),
            })
        })
        .as_ref()
}

fn tap_description_class() -> Option<&'static AnyClass> {
    AnyClass::get(c"CATapDescription")
}

/// This macOS can tap other apps' audio (14.2 or later).
pub fn is_supported() -> bool {
    tap_functions().is_some() && tap_description_class().is_some()
}

// ---------------------------------------------------------------------------------------------
// Property helpers

pub(super) fn describe_status(status: OSStatus) -> String {
    let bytes = (status as u32).to_be_bytes();
    if bytes.iter().all(|b| b.is_ascii_graphic() || *b == b' ') {
        format!("'{}'", String::from_utf8_lossy(&bytes))
    } else {
        status.to_string()
    }
}

fn check(status: OSStatus, what: &str) -> Result<(), String> {
    if status == 0 {
        Ok(())
    } else {
        Err(format!("{what} failed (Core Audio error {}).", describe_status(status)))
    }
}

fn address(selector: u32, scope: u32) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress { selector, scope, element: ELEMENT_MAIN }
}

/// Reads a fixed-size property. `T` must be the property's exact C type.
fn get_property<T: Copy + Default>(object: AudioObjectID, selector: u32) -> Result<T, OSStatus> {
    get_property_in(object, selector, SCOPE_GLOBAL)
}

pub(super) fn get_property_in<T: Copy + Default>(
    object: AudioObjectID,
    selector: u32,
    scope: u32,
) -> Result<T, OSStatus> {
    let mut value = T::default();
    let mut size = std::mem::size_of::<T>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            object,
            &address(selector, scope),
            0,
            ptr::null(),
            &mut size,
            (&mut value as *mut T).cast(),
        )
    };
    if status != 0 {
        return Err(status);
    }
    Ok(value)
}

/// Reads a variable-size property into 8-byte aligned storage.
pub(super) fn get_bytes_in(
    object: AudioObjectID,
    selector: u32,
    scope: u32,
) -> Result<Vec<u64>, OSStatus> {
    let mut size = 0u32;
    let addr = address(selector, scope);
    let status = unsafe { AudioObjectGetPropertyDataSize(object, &addr, 0, ptr::null(), &mut size) };
    if status != 0 {
        return Err(status);
    }
    let mut storage = vec![0u64; (size as usize).div_ceil(8)];
    let status = unsafe {
        AudioObjectGetPropertyData(object, &addr, 0, ptr::null(), &mut size, storage.as_mut_ptr().cast())
    };
    if status != 0 {
        return Err(status);
    }
    storage.truncate((size as usize).div_ceil(8));
    Ok(storage)
}

pub(super) fn get_object_list_in(
    object: AudioObjectID,
    selector: u32,
    scope: u32,
) -> Result<Vec<AudioObjectID>, OSStatus> {
    let bytes = get_bytes_in(object, selector, scope)?;
    let count = bytes.len() * 8 / std::mem::size_of::<AudioObjectID>();
    // SAFETY: the storage holds at least `count` u32 values written by Core Audio (or zeros).
    let ids = unsafe { std::slice::from_raw_parts(bytes.as_ptr().cast::<AudioObjectID>(), count) };
    Ok(ids.to_vec())
}

fn get_object_list(object: AudioObjectID, selector: u32) -> Result<Vec<AudioObjectID>, OSStatus> {
    get_object_list_in(object, selector, SCOPE_GLOBAL)
}

/// Reads a CFString property (returned retained, so it is released here).
pub(super) fn get_string(object: AudioObjectID, selector: u32) -> Result<String, OSStatus> {
    let raw: *mut NSString = get_property::<usize>(object, selector)? as *mut NSString;
    // SAFETY: CFString is toll-free bridged to NSString and the caller owns the returned +1.
    Ok(unsafe { Retained::from_raw(raw) }.map(|s| s.to_string()).unwrap_or_default())
}

/// Channels per stream in a device's stream configuration for `scope` (an AudioBufferList).
pub(super) fn stream_channels(device: AudioObjectID, scope: u32) -> Result<Vec<usize>, OSStatus> {
    let bytes = get_bytes_in(device, DEVICE_STREAM_CONFIGURATION, scope)?;
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let list = bytes.as_ptr().cast::<AudioBufferList>();
    let byte_len = bytes.len() * 8;
    // SAFETY: Core Audio wrote an AudioBufferList; only buffers inside the storage are read.
    unsafe {
        let count = (*list).number_buffers as usize;
        let first = ptr::addr_of!((*list).buffers).cast::<AudioBuffer>();
        let offset = std::mem::offset_of!(AudioBufferList, buffers);
        let fits = (byte_len - offset) / std::mem::size_of::<AudioBuffer>();
        Ok((0..count.min(fits)).map(|i| (*first.add(i)).number_channels as usize).collect())
    }
}

// ---------------------------------------------------------------------------------------------
// Processes

/// A process Core Audio knows about (one that has opened audio).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioProcess {
    pub object_id: u32,
    pub pid: i32,
    /// Empty for command-line tools.
    pub bundle_id: String,
    /// The process is currently playing audio to an output device.
    pub is_running_output: bool,
}

pub fn list_processes() -> Result<Vec<AudioProcess>, String> {
    if !is_supported() {
        return Err("Recording another app needs macOS 14.2 or later.".into());
    }
    let ids = get_object_list(SYSTEM_OBJECT, HARDWARE_PROCESS_OBJECT_LIST)
        .map_err(|status| format!("Could not list audio processes ({}).", describe_status(status)))?;
    Ok(ids
        .into_iter()
        .map(|id| AudioProcess {
            object_id: id,
            pid: get_property::<i32>(id, PROCESS_PID).unwrap_or(-1),
            bundle_id: get_string(id, PROCESS_BUNDLE_ID).unwrap_or_default(),
            is_running_output: get_property::<u32>(id, PROCESS_IS_RUNNING_OUTPUT)
                .map(|v| v != 0)
                .unwrap_or(false),
        })
        .collect())
}

type ResponsiblePidFn = unsafe extern "C" fn(pid: i32) -> i32;

/// The process macOS holds responsible for `pid`: the app itself for an app, the app that
/// launched it for its XPC helpers (WebKit's GPU and web content processes) and, in development,
/// the terminal or editor that started the app. None if macOS does not say.
pub fn responsible_pid(pid: i32) -> Option<i32> {
    static FUNCTION: OnceLock<Option<ResponsiblePidFn>> = OnceLock::new();
    let function = FUNCTION.get_or_init(|| unsafe {
        // Private but stable libSystem function (Activity Monitor groups helpers with it).
        let symbol =
            libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr());
        (!symbol.is_null()).then(|| std::mem::transmute::<*mut c_void, ResponsiblePidFn>(symbol))
    });
    let responsible = unsafe { function.as_ref()?(pid) };
    (responsible > 0).then_some(responsible)
}

// ---------------------------------------------------------------------------------------------
// Capture

/// Where one recorded channel comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// Channel of the input device (0-based).
    Device(usize),
    /// Channel (0 left, 1 right) of tap `index` (its stereo mixdown).
    Tap { index: usize, channel: usize },
}

/// One recorded channel: the average of two sources (the same one twice for a plain copy).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChannelSource(pub Source, pub Source);

impl ChannelSource {
    pub fn copy(source: Source) -> Self {
        Self(source, source)
    }
}

/// What one capture records.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturePlan {
    /// An input device (Core Audio UID) recorded with the taps; its clock then drives the
    /// capture. Without one, the taps run on their own.
    pub device_uid: Option<String>,
    /// Each tap's processes (Core Audio process object IDs, see `list_processes`).
    pub taps: Vec<Vec<AudioObjectID>>,
    /// The recorded channels, in file order.
    pub channels: Vec<ChannelSource>,
}

impl CapturePlan {
    /// Only taps, every tap's left and right in order (tap 0 left, right, tap 1 left, ...).
    pub fn taps(taps: Vec<Vec<AudioObjectID>>) -> Self {
        let channels = (0..taps.len())
            .flat_map(|index| (0..2).map(move |channel| ChannelSource::copy(Source::Tap { index, channel })))
            .collect();
        Self { device_uid: None, taps, channels }
    }
}

/// A source as the IO proc finds it in the aggregate's input buffers: the device's channels
/// come first and the taps last, each tap with two channels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Flat {
    /// Index from the first input channel.
    Start(usize),
    /// Index counted back from the end (1 = the last channel).
    End(usize),
}

fn flat(source: Source, taps: usize) -> Flat {
    match source {
        Source::Device(channel) => Flat::Start(channel),
        Source::Tap { index, channel } => Flat::End(2 * (taps - index) - channel),
    }
}

/// Shared between the IO proc (real-time thread) and the capture owner.
struct CallbackContext {
    /// Only touched by the IO proc.
    producer: UnsafeCell<Producer<f32>>,
    sources: [(Flat, Flat); MAX_CHANNELS],
    channels: usize,
    frames: AtomicU64,
    dropped_frames: AtomicU64,
    callbacks: AtomicU64,
}

// SAFETY: `producer` is only used by the IO proc, which Core Audio never runs concurrently with
// itself; everything else is atomic or read-only.
unsafe impl Sync for CallbackContext {}

/// A running capture (process taps, optionally with an input device). Stops and releases every
/// Core Audio object on `stop()` or drop.
pub struct ProcessTapCapture {
    taps: Vec<AudioObjectID>,
    aggregate: AudioObjectID,
    io_proc: AudioDeviceIOProcID,
    running: bool,
    context: *mut CallbackContext,
    /// The counters as they were when the context was freed.
    final_stats: CaptureStats,
}

// SAFETY: the raw pointer is owned by this value and only freed in `teardown`; the Core Audio
// calls it makes are thread-safe.
unsafe impl Send for ProcessTapCapture {}

impl ProcessTapCapture {
    /// Starts recording `plan`. The ring holds `ring_seconds` of audio.
    pub fn start(
        plan: &CapturePlan,
        ring_seconds: f64,
    ) -> Result<(Self, Consumer<f32>, CaptureFormat), String> {
        let functions =
            tap_functions().ok_or("Recording takes needs macOS 14.2 or later.")?;
        let class =
            tap_description_class().ok_or("Recording takes needs macOS 14.2 or later.")?;
        if plan.device_uid.is_none() && plan.taps.is_empty() || plan.taps.iter().any(Vec::is_empty) {
            return Err("Nothing to record.".into());
        }
        let channels = plan.channels.len();
        if channels == 0 || channels > MAX_CHANNELS {
            return Err(format!("Cannot record {channels} channels."));
        }
        let tap_count = plan.taps.len();
        let mut sources = [(Flat::Start(0), Flat::Start(0)); MAX_CHANNELS];
        for (slot, ChannelSource(a, b)) in sources.iter_mut().zip(&plan.channels) {
            for source in [a, b] {
                let valid = match *source {
                    Source::Device(_) => plan.device_uid.is_some(),
                    Source::Tap { index, channel } => index < tap_count && channel < 2,
                };
                if !valid {
                    return Err(format!("The recording plan names a missing input: {source:?}"));
                }
            }
            *slot = (flat(*a, tap_count), flat(*b, tap_count));
        }

        let mut capture = Self {
            taps: Vec::with_capacity(tap_count),
            aggregate: 0,
            io_proc: None,
            running: false,
            context: ptr::null_mut(),
            final_stats: CaptureStats::default(),
        };

        let mut tap_uids = Vec::with_capacity(tap_count);
        let mut tap_rate = 0.0;
        for processes in &plan.taps {
            let mut tap = 0;
            let created = autoreleasepool(|_| create_tap(functions, class, processes, &mut tap));
            if tap != 0 {
                capture.taps.push(tap); // torn down with the rest should a later step fail
            }
            tap_uids.push(created?);

            let tap_format: AudioStreamBasicDescription = get_property(tap, TAP_FORMAT).map_err(
                |status| format!("Reading the tap format failed ({}).", describe_status(status)),
            )?;
            if tap_format.format_id != FORMAT_LINEAR_PCM
                || tap_format.format_flags & FORMAT_FLAG_IS_FLOAT == 0
                || tap_format.bits_per_channel != 32
                || tap_format.channels_per_frame != 2
            {
                return Err(format!("Unsupported tap format: {tap_format:?}"));
            }
            if tap_rate == 0.0 {
                tap_rate = tap_format.sample_rate;
            }
        }

        autoreleasepool(|_| {
            create_aggregate_device(plan.device_uid.as_deref(), &tap_uids, &mut capture.aggregate)
        })?;

        if let Some(highest) = plan.channels.iter().flat_map(|c| [c.0, c.1]).filter_map(|s| match s {
            Source::Device(channel) => Some(channel),
            Source::Tap { .. } => None,
        }).max()
        {
            let inputs: usize = stream_channels(capture.aggregate, SCOPE_INPUT)
                .map_err(|status| format!("Reading the inputs failed ({}).", describe_status(status)))?
                .iter()
                .sum();
            let device_inputs = inputs.saturating_sub(2 * tap_count);
            if highest >= device_inputs {
                return Err(format!(
                    "The input device has {device_inputs} channel(s); channel {} was asked for.",
                    highest + 1
                ));
            }
        }

        // The aggregate device clocks the IO proc; taps at other rates are resampled to it
        // (drift compensation), so every channel arrives at this rate.
        let sample_rate = get_property::<f64>(capture.aggregate, DEVICE_NOMINAL_SAMPLE_RATE)
            .ok()
            .filter(|rate| *rate > 0.0)
            .unwrap_or(tap_rate);
        if sample_rate <= 0.0 {
            return Err("The recording device has no sample rate.".into());
        }
        let format = CaptureFormat { sample_rate: sample_rate.round() as u32, channels: channels as u16 };

        let capacity = ((sample_rate * ring_seconds) as usize).max(4096) * channels;
        let (producer, consumer) = RingBuffer::new(capacity);
        capture.context = Box::into_raw(Box::new(CallbackContext {
            producer: UnsafeCell::new(producer),
            sources,
            channels,
            frames: AtomicU64::new(0),
            dropped_frames: AtomicU64::new(0),
            callbacks: AtomicU64::new(0),
        }));

        let mut io_proc: AudioDeviceIOProcID = None;
        check(
            unsafe {
                AudioDeviceCreateIOProcID(capture.aggregate, io_proc_callback, capture.context.cast(), &mut io_proc)
            },
            "Creating the recording callback",
        )?;
        capture.io_proc = io_proc;
        check(unsafe { AudioDeviceStart(capture.aggregate, capture.io_proc) }, "Starting the recording")?;
        capture.running = true;

        Ok((capture, consumer, format))
    }

    fn teardown(&mut self) {
        // Order matters: stop IO before destroying what it reads, free the context last.
        unsafe {
            if self.running {
                AudioDeviceStop(self.aggregate, self.io_proc);
                self.running = false;
            }
            if self.io_proc.is_some() {
                AudioDeviceDestroyIOProcID(self.aggregate, self.io_proc);
                self.io_proc = None;
            }
            if self.aggregate != 0 {
                AudioHardwareDestroyAggregateDevice(self.aggregate);
                self.aggregate = 0;
            }
            if let Some(functions) = tap_functions() {
                for tap in self.taps.drain(..) {
                    (functions.destroy)(tap);
                }
            }
            if !self.context.is_null() {
                // IO is stopped, so the counters are final. Dropping the context drops the
                // producer, which tells the writer that the recording ended.
                self.final_stats = self.stats();
                drop(Box::from_raw(self.context));
                self.context = ptr::null_mut();
            }
        }
    }
}

impl CaptureSource for ProcessTapCapture {
    fn stats(&self) -> CaptureStats {
        // SAFETY: the context lives until teardown, which needs `&mut self`.
        let Some(context) = (unsafe { self.context.as_ref() }) else {
            return self.final_stats;
        };
        CaptureStats {
            frames: context.frames.load(Ordering::Relaxed),
            dropped_frames: context.dropped_frames.load(Ordering::Relaxed),
            callbacks: context.callbacks.load(Ordering::Relaxed),
        }
    }

    fn stop(&mut self) {
        self.teardown();
    }
}

impl Drop for ProcessTapCapture {
    fn drop(&mut self) {
        self.teardown();
    }
}

/// Creates the tap and returns its UID. `tap` is set as soon as the tap exists, so the caller's
/// teardown destroys it if a later step fails.
fn create_tap(
    functions: &TapFunctions,
    class: &AnyClass,
    processes: &[AudioObjectID],
    tap: &mut AudioObjectID,
) -> Result<String, String> {
    let numbers: Vec<Retained<NSNumber>> = processes.iter().map(|&id| NSNumber::new_u32(id)).collect();
    let processes = NSArray::from_retained_slice(&numbers);
    let description: Retained<AnyObject> = unsafe {
        let allocated: Allocated<AnyObject> = msg_send![class, alloc];
        let description: Option<Retained<AnyObject>> =
            msg_send![allocated, initStereoMixdownOfProcesses: &*processes];
        description.ok_or("Could not describe the tap.")?
    };
    unsafe {
        let name = NSString::from_str("RiffStreak practice recording");
        let _: () = msg_send![&*description, setName: &*name];
        // Only this process sees the tap. Mute behavior stays at the default (unmuted).
        let _: () = msg_send![&*description, setPrivate: true];
    }
    let uid: Retained<NSUUID> = unsafe { msg_send![&*description, UUID] };
    check(
        unsafe { (functions.create)(Retained::as_ptr(&description) as *mut AnyObject, tap) },
        "Creating the audio tap",
    )?;
    Ok(uid.UUIDString().to_string())
}

fn object<T: Message>(value: Retained<T>) -> Retained<AnyObject> {
    // SAFETY: every Objective-C object is an AnyObject.
    unsafe { Retained::cast_unchecked(value) }
}

/// A private aggregate device: the input device (if any) first, then the taps in order (keys
/// from AudioHardware.h). The input device is the clock source; taps follow it with drift
/// compensation.
fn create_aggregate_device(
    device_uid: Option<&str>,
    tap_uids: &[String],
    aggregate: &mut AudioObjectID,
) -> Result<(), String> {
    let key = NSString::from_str;
    let tap_entries: Vec<Retained<AnyObject>> = tap_uids
        .iter()
        .map(|uid| {
            object(NSDictionary::<NSString, AnyObject>::from_retained_objects(
                &[&*key("uid"), &*key("drift")],
                &[object(key(uid)), object(NSNumber::new_i32(1))],
            ))
        })
        .collect();
    let base_uid = device_uid
        .map(str::to_string)
        .or_else(|| tap_uids.first().cloned())
        .ok_or("Nothing to record.")?;
    let mut keys = vec![key("name"), key("uid"), key("private"), key("stacked"), key("taps")];
    let mut values = vec![
        object(key("RiffStreak Recorder")),
        object(key(&format!("{base_uid}.riffstreak-recorder.{}", std::process::id()))),
        object(NSNumber::new_i32(1)),
        object(NSNumber::new_i32(0)),
        object(NSArray::from_retained_slice(&tap_entries)),
    ];
    if let Some(uid) = device_uid {
        let sub_device = NSDictionary::<NSString, AnyObject>::from_retained_objects(
            &[&*key("uid")],
            &[object(key(uid))],
        );
        keys.push(key("subdevices"));
        values.push(object(NSArray::from_retained_slice(&[object(sub_device)])));
        keys.push(key("master"));
        values.push(object(key(uid)));
    }
    let key_refs: Vec<&NSString> = keys.iter().map(|k| &**k).collect();
    let description = NSDictionary::<NSString, AnyObject>::from_retained_objects(&key_refs, &values);
    check(
        unsafe {
            // NSDictionary is toll-free bridged to CFDictionary.
            AudioHardwareCreateAggregateDevice(Retained::as_ptr(&description).cast(), aggregate)
        },
        "Creating the recording device",
    )
}

/// Finds `source` in the input buffers: its first sample, the stride between frames and how
/// many frames its buffer holds.
///
/// # Safety
/// `buffers` must be the IO proc's valid input buffers.
unsafe fn locate(buffers: &[AudioBuffer], total: usize, source: Flat) -> Option<(*const f32, usize, usize)> {
    let index = match source {
        Flat::Start(index) => index,
        Flat::End(back) => total.checked_sub(back)?,
    };
    let mut first = 0;
    for buffer in buffers {
        let count = buffer.number_channels as usize;
        if index < first + count {
            if buffer.data.is_null() {
                return None;
            }
            let frames = buffer.data_byte_size as usize / (4 * count);
            return Some(((buffer.data as *const f32).add(index - first), count, frames));
        }
        first += count;
    }
    None
}

/// Copies the planned channels from the input buffer list into the ring, interleaved.
///
/// Runs on Core Audio's real-time thread: no locks, allocation, I/O or panics.
unsafe extern "C" fn io_proc_callback(
    _device: AudioObjectID,
    _now: *const AudioTimeStamp,
    input_data: *const AudioBufferList,
    _input_time: *const AudioTimeStamp,
    _output_data: *mut AudioBufferList,
    _output_time: *const AudioTimeStamp,
    client_data: *mut c_void,
) -> OSStatus {
    let Some(context) = (client_data as *const CallbackContext).as_ref() else {
        return 0;
    };
    context.callbacks.fetch_add(1, Ordering::Relaxed);
    if input_data.is_null() {
        return 0;
    }
    // From the raw pointer (not a reference to the one-element struct), since the buffers run
    // past the declared array.
    let buffers = std::slice::from_raw_parts(
        ptr::addr_of!((*input_data).buffers).cast::<AudioBuffer>(),
        (*input_data).number_buffers as usize,
    );
    let total: usize = buffers.iter().map(|b| b.number_channels as usize).sum();

    // Device channels come first and taps last, whether interleaved or one per buffer; should
    // other inputs ever sit between them, counting taps from the end still finds them.
    let channels = context.channels;
    let mut pointers = [(ptr::null::<f32>(), 0usize, ptr::null::<f32>(), 0usize); MAX_CHANNELS];
    let mut frames = usize::MAX;
    for (slot, &(a, b)) in pointers.iter_mut().zip(&context.sources).take(channels) {
        let (Some((pa, sa, fa)), Some((pb, sb, fb))) = (locate(buffers, total, a), locate(buffers, total, b))
        else {
            return 0;
        };
        frames = frames.min(fa).min(fb);
        *slot = (pa, sa, pb, sb);
    }
    if frames == 0 || frames == usize::MAX {
        return 0;
    }

    let producer = &mut *context.producer.get();
    let writable = frames.min(producer.slots() / channels);
    if writable < frames {
        context.dropped_frames.fetch_add((frames - writable) as u64, Ordering::Relaxed);
    }
    if writable > 0 {
        if let Ok(chunk) = producer.write_chunk_uninit(writable * channels) {
            let pointers = &pointers;
            chunk.fill_from_iter((0..writable).flat_map(move |frame| {
                (0..channels).map(move |channel| {
                    let (a, stride_a, b, stride_b) = pointers[channel];
                    if a == b {
                        *a.add(frame * stride_a)
                    } else {
                        0.5 * (*a.add(frame * stride_a) + *b.add(frame * stride_b))
                    }
                })
            }));
        }
        context.frames.fetch_add(writable as u64, Ordering::Relaxed);
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fourcc_matches_core_audio_constants() {
        // kAudioHardwarePropertyProcessObjectList = 'prs#' = 0x70727323
        assert_eq!(HARDWARE_PROCESS_OBJECT_LIST, 0x7072_7323);
        assert_eq!(SCOPE_GLOBAL, 0x676c_6f62);
    }

    #[test]
    fn status_codes_print_as_four_char_codes_when_readable() {
        assert_eq!(describe_status(fourcc(b"who?") as i32), "'who?'");
        assert_eq!(describe_status(-50), "-50");
    }

    #[test]
    fn struct_layouts_match_the_c_headers() {
        assert_eq!(std::mem::size_of::<AudioStreamBasicDescription>(), 40);
        assert_eq!(std::mem::size_of::<AudioBuffer>(), 16);
        assert_eq!(std::mem::offset_of!(AudioBufferList, buffers), 8);
    }

    fn context(producer: Producer<f32>, plan: &CapturePlan) -> CallbackContext {
        let mut sources = [(Flat::Start(0), Flat::Start(0)); MAX_CHANNELS];
        for (slot, ChannelSource(a, b)) in sources.iter_mut().zip(&plan.channels) {
            *slot = (flat(*a, plan.taps.len()), flat(*b, plan.taps.len()));
        }
        CallbackContext {
            producer: UnsafeCell::new(producer),
            sources,
            channels: plan.channels.len(),
            frames: AtomicU64::new(0),
            dropped_frames: AtomicU64::new(0),
            callbacks: AtomicU64::new(0),
        }
    }

    fn run(context: &CallbackContext, buffers: &mut [AudioBuffer]) {
        #[repr(C)]
        struct List {
            number_buffers: u32,
            buffers: [AudioBuffer; 4],
        }
        assert!(buffers.len() <= 4);
        let empty = || AudioBuffer { number_channels: 0, data_byte_size: 0, data: ptr::null_mut() };
        let mut list = List { number_buffers: buffers.len() as u32, buffers: [empty(), empty(), empty(), empty()] };
        for (slot, buffer) in list.buffers.iter_mut().zip(buffers.iter()) {
            *slot = AudioBuffer { ..*buffer };
        }
        let status = unsafe {
            io_proc_callback(
                0,
                ptr::null(),
                (&list as *const List).cast(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                (context as *const CallbackContext as *mut CallbackContext).cast(),
            )
        };
        assert_eq!(status, 0);
    }

    fn buffer(channels: u32, samples: &mut [f32]) -> AudioBuffer {
        AudioBuffer {
            number_channels: channels,
            data_byte_size: (samples.len() * 4) as u32,
            data: samples.as_mut_ptr().cast(),
        }
    }

    /// Feeds the IO proc a non-interleaved stereo tap, as Core Audio would.
    #[test]
    fn io_proc_interleaves_non_interleaved_input() {
        let (producer, mut consumer) = RingBuffer::new(64);
        let context = context(producer, &CapturePlan::taps(vec![vec![1]]));
        let mut left = [0.1_f32, 0.2, 0.3];
        let mut right = [-0.1_f32, -0.2, -0.3];
        run(&context, &mut [buffer(1, &mut left), buffer(1, &mut right)]);
        let samples: Vec<f32> = std::iter::from_fn(|| consumer.pop().ok()).collect();
        assert_eq!(samples, vec![0.1, -0.1, 0.2, -0.2, 0.3, -0.3]);
        assert_eq!(context.frames.load(Ordering::Relaxed), 3);
    }

    /// An extra input stream before the tap is skipped; a full ring drops whole frames.
    #[test]
    fn io_proc_takes_the_taps_from_the_end_and_counts_drops() {
        let (producer, mut consumer) = RingBuffer::new(4); // room for 2 stereo frames
        let context = context(producer, &CapturePlan::taps(vec![vec![1]]));
        let mut other = [9.0_f32; 3];
        let mut tap = [0.1_f32, -0.1, 0.2, -0.2, 0.3, -0.3]; // interleaved stereo
        run(&context, &mut [buffer(1, &mut other), buffer(2, &mut tap)]);
        let samples: Vec<f32> = std::iter::from_fn(|| consumer.pop().ok()).collect();
        assert_eq!(samples, vec![0.1, -0.1, 0.2, -0.2]);
        assert_eq!(context.frames.load(Ordering::Relaxed), 2);
        assert_eq!(context.dropped_frames.load(Ordering::Relaxed), 1);
    }

    /// Input device first (copied, or two of its channels averaged), then the tap.
    #[test]
    fn io_proc_records_device_channels_with_a_tap() {
        let (producer, mut consumer) = RingBuffer::new(64);
        let tap = |channel| Source::Tap { index: 0, channel };
        let plan = CapturePlan {
            device_uid: Some("device".into()),
            taps: vec![vec![1]],
            channels: vec![
                ChannelSource::copy(Source::Device(1)),
                ChannelSource(Source::Device(0), Source::Device(1)),
                ChannelSource::copy(tap(0)),
                ChannelSource::copy(tap(1)),
            ],
        };
        let context = context(producer, &plan);
        let mut device = [0.2_f32, 0.4, 0.6, 0.8]; // interleaved stereo input
        let mut app = [0.01_f32, -0.01, 0.02, -0.02];
        run(&context, &mut [buffer(2, &mut device), buffer(2, &mut app)]);
        let samples: Vec<f32> = std::iter::from_fn(|| consumer.pop().ok()).collect();
        let expected = [0.4, 0.3, 0.01, -0.01, 0.8, 0.7, 0.02, -0.02];
        assert_eq!(samples.len(), expected.len());
        for (got, want) in samples.iter().zip(expected) {
            assert!((got - want).abs() < 1e-6, "{samples:?}");
        }
    }

    #[test]
    fn plans_count_tap_channels_from_the_end() {
        assert_eq!(flat(Source::Tap { index: 0, channel: 0 }, 2), Flat::End(4));
        assert_eq!(flat(Source::Tap { index: 1, channel: 1 }, 2), Flat::End(1));
        assert_eq!(flat(Source::Device(3), 2), Flat::Start(3));
        let plan = CapturePlan::taps(vec![vec![1], vec![2]]);
        assert_eq!(plan.channels.len(), 4);
        assert_eq!(plan.channels[2], ChannelSource::copy(Source::Tap { index: 1, channel: 0 }));
    }
}
