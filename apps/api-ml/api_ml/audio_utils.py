"""
Audio processing utilities for handling raw PCM data.
"""

import numpy as np
import logging
from typing import Tuple

logger = logging.getLogger(__name__)


class AudioProcessingError(Exception):
    """Custom exception for audio processing errors."""
    pass


def parse_pcm_audio(
    pcm_bytes: bytes,
    sample_rate: int = 44100,
    dtype: str = "float32",
    byte_order: str = "little"
) -> np.ndarray:
    """
    Parse raw PCM audio bytes into a numpy array.

    Args:
        pcm_bytes: Raw PCM audio data as bytes
        sample_rate: Sample rate in Hz (default: 44100)
        dtype: Data type of the PCM samples (default: "float32")
        byte_order: Byte order, "little" or "big" (default: "little")

    Returns:
        numpy.ndarray: Audio samples as a 1D numpy array

    Raises:
        AudioProcessingError: If the audio data is invalid or cannot be parsed
    """
    if not pcm_bytes:
        raise AudioProcessingError("Empty audio data received")

    if len(pcm_bytes) < 4:
        raise AudioProcessingError(
            f"Audio data too short: {len(pcm_bytes)} bytes (minimum 4 bytes)"
        )

    try:
        # Convert bytes to numpy array based on dtype
        if dtype == "float32":
            audio = np.frombuffer(pcm_bytes, dtype=np.float32)
        elif dtype == "int16":
            audio = np.frombuffer(pcm_bytes, dtype=np.int16)
            # Convert to float32 in range [-1.0, 1.0]
            audio = audio.astype(np.float32) / 32768.0
        else:
            raise AudioProcessingError(f"Unsupported dtype: {dtype}")

        if len(audio) == 0:
            raise AudioProcessingError("No audio samples after parsing")

        logger.info(
            f"Parsed PCM audio: {len(audio)} samples, "
            f"{sample_rate}Hz, {len(pcm_bytes)} bytes"
        )

        return audio

    except Exception as e:
        if isinstance(e, AudioProcessingError):
            raise
        raise AudioProcessingError(f"Failed to parse PCM audio: {str(e)}")


def validate_audio(
    audio: np.ndarray,
    sample_rate: int,
    min_duration: float = 0.1,
    max_duration: float = 10.0
) -> Tuple[bool, str]:
    """
    Validate audio data meets basic requirements.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz
        min_duration: Minimum duration in seconds (default: 0.1)
        max_duration: Maximum duration in seconds (default: 10.0)

    Returns:
        Tuple[bool, str]: (is_valid, error_message)
    """
    duration = len(audio) / sample_rate

    if duration < min_duration:
        return False, f"Audio too short: {duration:.2f}s (minimum {min_duration}s)"

    if duration > max_duration:
        return False, f"Audio too long: {duration:.2f}s (maximum {max_duration}s)"

    # Check if audio is all zeros (silent)
    if np.all(audio == 0):
        return False, "Audio is completely silent (all zeros)"

    # Check for NaN or Inf values
    if np.any(np.isnan(audio)) or np.any(np.isinf(audio)):
        return False, "Audio contains NaN or Inf values"

    return True, ""


def normalize_audio(audio: np.ndarray, target_peak: float = 0.95) -> np.ndarray:
    """
    Normalize audio to a target peak amplitude.

    Args:
        audio: Audio samples as numpy array
        target_peak: Target peak amplitude (default: 0.95)

    Returns:
        numpy.ndarray: Normalized audio
    """
    peak = np.max(np.abs(audio))

    if peak == 0:
        logger.warning("Audio peak is 0, cannot normalize")
        return audio

    # Normalize to target peak
    normalized = audio * (target_peak / peak)

    logger.debug(f"Normalized audio: peak {peak:.4f} -> {target_peak}")

    return normalized


def get_audio_info(audio: np.ndarray, sample_rate: int) -> dict:
    """
    Extract information about the audio.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz

    Returns:
        dict: Audio information including duration, peak amplitude, etc.
    """
    duration = len(audio) / sample_rate
    peak_amplitude = float(np.max(np.abs(audio)))

    # Consider audio silent if peak amplitude is very low
    is_silent = peak_amplitude < 0.01

    return {
        "duration_seconds": round(duration, 3),
        "sample_rate": sample_rate,
        "num_samples": len(audio),
        "peak_amplitude": round(peak_amplitude, 4),
        "is_silent": is_silent
    }


def resample_audio(
    audio: np.ndarray,
    orig_sr: int,
    target_sr: int
) -> np.ndarray:
    """
    Resample audio to a different sample rate using librosa.

    Args:
        audio: Audio samples as numpy array
        orig_sr: Original sample rate in Hz
        target_sr: Target sample rate in Hz

    Returns:
        numpy.ndarray: Resampled audio
    """
    if orig_sr == target_sr:
        return audio

    import librosa

    logger.info(f"Resampling audio from {orig_sr}Hz to {target_sr}Hz")
    resampled = librosa.resample(audio, orig_sr=orig_sr, target_sr=target_sr)

    return resampled


def compute_mel_spectrogram(
    audio: np.ndarray,
    sample_rate: int,
    n_mels: int = 128,
    n_fft: int = 2048,
    hop_length: int = 512,
    fmin: float = 0.0,
    fmax: float = None
) -> np.ndarray:
    """
    Compute Mel-spectrogram from audio signal.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz
        n_mels: Number of Mel bands (default: 128)
        n_fft: FFT window size (default: 2048)
        hop_length: Number of samples between frames (default: 512)
        fmin: Minimum frequency (default: 0.0)
        fmax: Maximum frequency (default: sample_rate/2)

    Returns:
        numpy.ndarray: Mel-spectrogram (n_mels, time_frames)
    """
    import librosa

    if fmax is None:
        fmax = sample_rate / 2.0

    # Compute Mel-spectrogram
    mel_spec = librosa.feature.melspectrogram(
        y=audio,
        sr=sample_rate,
        n_mels=n_mels,
        n_fft=n_fft,
        hop_length=hop_length,
        fmin=fmin,
        fmax=fmax
    )

    # Convert to log scale (dB)
    mel_spec_db = librosa.power_to_db(mel_spec, ref=np.max)

    logger.debug(f"Computed Mel-spectrogram: shape {mel_spec_db.shape}")

    return mel_spec_db


def compute_mfcc(
    audio: np.ndarray,
    sample_rate: int,
    n_mfcc: int = 13,
    n_fft: int = 2048,
    hop_length: int = 512
) -> np.ndarray:
    """
    Compute MFCC (Mel-frequency cepstral coefficients) features.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz
        n_mfcc: Number of MFCCs to return (default: 13)
        n_fft: FFT window size (default: 2048)
        hop_length: Number of samples between frames (default: 512)

    Returns:
        numpy.ndarray: MFCC features (n_mfcc, time_frames)
    """
    import librosa

    mfcc = librosa.feature.mfcc(
        y=audio,
        sr=sample_rate,
        n_mfcc=n_mfcc,
        n_fft=n_fft,
        hop_length=hop_length
    )

    logger.debug(f"Computed MFCC: shape {mfcc.shape}")

    return mfcc


def extract_spectral_features(audio: np.ndarray, sample_rate: int) -> dict:
    """
    Extract various spectral features from audio.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz

    Returns:
        dict: Dictionary of spectral features
    """
    import librosa

    # Spectral centroid (center of mass of spectrum)
    spectral_centroid = librosa.feature.spectral_centroid(
        y=audio, sr=sample_rate
    )[0]

    # Spectral rolloff (frequency below which 85% of energy is contained)
    spectral_rolloff = librosa.feature.spectral_rolloff(
        y=audio, sr=sample_rate, roll_percent=0.85
    )[0]

    # Zero crossing rate
    zero_crossing_rate = librosa.feature.zero_crossing_rate(audio)[0]

    # Spectral bandwidth
    spectral_bandwidth = librosa.feature.spectral_bandwidth(
        y=audio, sr=sample_rate
    )[0]

    features = {
        "spectral_centroid_mean": float(np.mean(spectral_centroid)),
        "spectral_centroid_std": float(np.std(spectral_centroid)),
        "spectral_rolloff_mean": float(np.mean(spectral_rolloff)),
        "spectral_rolloff_std": float(np.std(spectral_rolloff)),
        "zero_crossing_rate_mean": float(np.mean(zero_crossing_rate)),
        "zero_crossing_rate_std": float(np.std(zero_crossing_rate)),
        "spectral_bandwidth_mean": float(np.mean(spectral_bandwidth)),
        "spectral_bandwidth_std": float(np.std(spectral_bandwidth)),
    }

    logger.debug(f"Extracted spectral features: {list(features.keys())}")

    return features


def apply_audio_augmentation(
    audio: np.ndarray,
    sample_rate: int,
    augmentation_type: str = "none"
) -> np.ndarray:
    """
    Apply audio augmentation techniques.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz
        augmentation_type: Type of augmentation ("none", "pitch_shift", "time_stretch", "add_noise")

    Returns:
        numpy.ndarray: Augmented audio
    """
    import librosa

    if augmentation_type == "none":
        return audio

    elif augmentation_type == "pitch_shift":
        # Shift pitch by +/- 2 semitones
        n_steps = np.random.uniform(-2, 2)
        augmented = librosa.effects.pitch_shift(
            audio, sr=sample_rate, n_steps=n_steps
        )
        logger.debug(f"Applied pitch shift: {n_steps:.2f} semitones")

    elif augmentation_type == "time_stretch":
        # Stretch time by 0.8x to 1.2x
        rate = np.random.uniform(0.8, 1.2)
        augmented = librosa.effects.time_stretch(audio, rate=rate)
        logger.debug(f"Applied time stretch: {rate:.2f}x")

    elif augmentation_type == "add_noise":
        # Add white noise (SNR ~40 dB)
        noise_factor = 0.005
        noise = np.random.randn(len(audio)) * noise_factor
        augmented = audio + noise
        logger.debug(f"Added white noise: factor={noise_factor}")

    else:
        logger.warning(f"Unknown augmentation type: {augmentation_type}")
        return audio

    return augmented


def prepare_audio_for_ml(
    audio: np.ndarray,
    sample_rate: int,
    target_sr: int = 16000,
    normalize: bool = True,
    augment: bool = False
) -> Tuple[np.ndarray, dict]:
    """
    Prepare audio for ML model input (complete preprocessing pipeline).

    Args:
        audio: Audio samples as numpy array
        sample_rate: Original sample rate in Hz
        target_sr: Target sample rate for ML model (default: 16000 for YAMNet)
        normalize: Whether to normalize audio (default: True)
        augment: Whether to apply augmentation (default: False)

    Returns:
        Tuple[np.ndarray, dict]: (processed_audio, metadata)
    """
    metadata = {
        "original_sample_rate": sample_rate,
        "original_duration": len(audio) / sample_rate,
        "original_samples": len(audio)
    }

    # Resample if needed
    if sample_rate != target_sr:
        audio = resample_audio(audio, sample_rate, target_sr)
        metadata["resampled"] = True
        metadata["target_sample_rate"] = target_sr
    else:
        metadata["resampled"] = False
        metadata["target_sample_rate"] = sample_rate

    # Normalize
    if normalize:
        audio = normalize_audio(audio)
        metadata["normalized"] = True

    # Augmentation
    if augment:
        aug_type = np.random.choice(["pitch_shift", "time_stretch", "add_noise"])
        audio = apply_audio_augmentation(audio, target_sr, aug_type)
        metadata["augmentation"] = aug_type
    else:
        metadata["augmentation"] = "none"

    metadata["final_duration"] = len(audio) / target_sr
    metadata["final_samples"] = len(audio)

    logger.info(f"Prepared audio for ML: {metadata['final_samples']} samples @ {target_sr}Hz")

    return audio, metadata

