//! Audio devices (macOS): the input the practice page listens to, found by the name the web
//! view shows, and how late each device's audio is (Core Audio's reported latencies).

use super::process_tap::{
    fourcc, get_object_list_in, get_property_in, get_string, stream_channels, AudioObjectID,
    SCOPE_GLOBAL, SCOPE_INPUT, SCOPE_OUTPUT, SYSTEM_OBJECT,
};

const HARDWARE_DEVICES: u32 = fourcc(b"dev#");
const HARDWARE_DEFAULT_INPUT: u32 = fourcc(b"dIn ");
const HARDWARE_DEFAULT_OUTPUT: u32 = fourcc(b"dOut");
const OBJECT_NAME: u32 = fourcc(b"lnam");
const DEVICE_UID: u32 = fourcc(b"uid ");
const DEVICE_LATENCY: u32 = fourcc(b"ltnc");
const DEVICE_SAFETY_OFFSET: u32 = fourcc(b"saft");
const DEVICE_BUFFER_FRAME_SIZE: u32 = fourcc(b"fsiz");
const DEVICE_STREAMS: u32 = fourcc(b"stm#");
const STREAM_LATENCY: u32 = fourcc(b"ltnc");
const DEVICE_NOMINAL_SAMPLE_RATE: u32 = fourcc(b"nsrt");

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioDevice {
    pub id: AudioObjectID,
    pub uid: String,
    pub name: String,
    pub input_channels: usize,
    pub output_channels: usize,
}

/// Which side of a device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Input,
    Output,
}

impl Direction {
    fn scope(self) -> u32 {
        match self {
            Self::Input => SCOPE_INPUT,
            Self::Output => SCOPE_OUTPUT,
        }
    }
}

fn device(id: AudioObjectID) -> Option<AudioDevice> {
    let count = |scope| stream_channels(id, scope).map(|c| c.iter().sum()).unwrap_or(0);
    Some(AudioDevice {
        id,
        uid: get_string(id, DEVICE_UID).ok().filter(|uid| !uid.is_empty())?,
        name: get_string(id, OBJECT_NAME).unwrap_or_default(),
        input_channels: count(SCOPE_INPUT),
        output_channels: count(SCOPE_OUTPUT),
    })
}

pub fn devices() -> Vec<AudioDevice> {
    get_object_list_in(SYSTEM_OBJECT, HARDWARE_DEVICES, SCOPE_GLOBAL)
        .unwrap_or_default()
        .into_iter()
        .filter_map(device)
        .collect()
}

/// The system's default input or output device.
pub fn default_device(direction: Direction) -> Option<AudioDevice> {
    let selector = match direction {
        Direction::Input => HARDWARE_DEFAULT_INPUT,
        Direction::Output => HARDWARE_DEFAULT_OUTPUT,
    };
    let id = get_property_in::<AudioObjectID>(SYSTEM_OBJECT, selector, SCOPE_GLOBAL).ok()?;
    (id != 0).then(|| device(id)).flatten()
}

fn normalized(name: &str) -> String {
    name.trim().to_lowercase()
}

/// The input device named `name` as the web view lists it (None or empty: the default input).
/// Web view labels can add to Core Audio's name ("Default - ...", "(Built-in)"), so a device
/// whose name is part of the label also matches; the longest such name wins.
pub fn find_input(name: Option<&str>) -> Result<AudioDevice, String> {
    let wanted = name.map(normalized).filter(|n| !n.is_empty());
    let Some(wanted) = wanted else {
        return default_device(Direction::Input).ok_or_else(|| "There is no audio input.".into());
    };
    let inputs: Vec<AudioDevice> = devices().into_iter().filter(|d| d.input_channels > 0).collect();
    pick_input(&inputs, &wanted).cloned().ok_or_else(|| {
        format!("Could not find the audio input “{}”. Is it connected?", name.unwrap_or_default().trim())
    })
}

fn pick_input<'a>(inputs: &'a [AudioDevice], wanted: &str) -> Option<&'a AudioDevice> {
    inputs.iter().find(|d| normalized(&d.name) == wanted).or_else(|| {
        inputs
            .iter()
            .filter(|d| {
                let name = normalized(&d.name);
                !name.is_empty() && (wanted.contains(&name) || name.contains(wanted))
            })
            .max_by_key(|d| d.name.len())
    })
}

/// Seconds between sound at the device's converters and its audio in the IO cycle (input), or
/// from the IO cycle to the converters (output): device and stream latency, the safety offset
/// and one IO buffer, as Core Audio reports them.
pub fn latency_secs(device: AudioObjectID, direction: Direction) -> f64 {
    let scope = direction.scope();
    let frames = |selector| get_property_in::<u32>(device, selector, scope).unwrap_or(0);
    let stream = get_object_list_in(device, DEVICE_STREAMS, scope)
        .ok()
        .and_then(|streams| streams.first().copied())
        .and_then(|stream| get_property_in::<u32>(stream, STREAM_LATENCY, SCOPE_GLOBAL).ok())
        .unwrap_or(0);
    let total = frames(DEVICE_LATENCY) + frames(DEVICE_SAFETY_OFFSET) + frames(DEVICE_BUFFER_FRAME_SIZE) + stream;
    let rate = get_property_in::<f64>(device, DEVICE_NOMINAL_SAMPLE_RATE, SCOPE_GLOBAL).unwrap_or(0.0);
    if rate > 0.0 {
        f64::from(total) / rate
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str) -> AudioDevice {
        AudioDevice { id: 1, uid: name.into(), name: name.into(), input_channels: 2, output_channels: 0 }
    }

    #[test]
    fn matches_web_view_labels_to_device_names() {
        let inputs = [input("MacBook Pro Microphone"), input("UMC202HD 192k"), input("UMC202HD")];
        let pick = |label: &str| pick_input(&inputs, &normalized(label)).map(|d| d.name.as_str());
        assert_eq!(pick("UMC202HD 192k"), Some("UMC202HD 192k"));
        assert_eq!(pick("umc202hd"), Some("UMC202HD"), "an exact name beats a longer partial one");
        assert_eq!(pick("Default - MacBook Pro Microphone"), Some("MacBook Pro Microphone"));
        assert_eq!(pick("Scarlett 2i2"), None);
    }

    /// Reads the real devices: only checks that the calls work on this Mac.
    #[test]
    fn reads_this_macs_devices() {
        let all = devices();
        if let Some(default) = default_device(Direction::Output) {
            assert!(all.iter().any(|d| d.uid == default.uid));
            let latency = latency_secs(default.id, Direction::Output);
            assert!((0.0..1.0).contains(&latency), "{latency}");
        }
    }
}
