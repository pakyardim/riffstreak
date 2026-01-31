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
