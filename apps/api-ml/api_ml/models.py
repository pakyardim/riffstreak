"""
Data models for the audio analysis API.
"""

from typing import Optional, Dict
from pydantic import BaseModel, Field


class AudioAnalysisRequest(BaseModel):
    """Request metadata for audio analysis."""
    sample_rate: int = Field(
        default=44100,
        ge=8000,
        le=48000,
        description="Sample rate of the audio in Hz"
    )
    duration_hint: Optional[float] = Field(
        default=None,
        ge=0.1,
        le=10.0,
        description="Expected duration of audio in seconds"
    )


class AudioAnalysisResponse(BaseModel):
    """Response from audio analysis endpoint."""
    is_guitar: bool = Field(
        description="Whether the audio contains guitar sounds"
    )
    confidence: float = Field(
        ge=0.0,
        le=1.0,
        description="Confidence score of the classification (0.0 to 1.0)"
    )
    timestamp: str = Field(
        description="ISO 8601 timestamp of when the analysis was performed"
    )
    audio_info: "AudioInfo" = Field(
        description="Information about the processed audio"
    )


class AudioInfo(BaseModel):
    """Information about the analyzed audio."""
    duration_seconds: float = Field(
        description="Duration of the audio in seconds"
    )
    sample_rate: int = Field(
        description="Sample rate of the audio"
    )
    num_samples: int = Field(
        description="Number of audio samples processed"
    )
    peak_amplitude: float = Field(
        description="Peak amplitude in the audio (0.0 to 1.0)"
    )
    is_silent: bool = Field(
        description="Whether the audio appears to be silent"
    )
    spectral_features: Optional[Dict[str, float]] = Field(
        default=None,
        description="Spectral features (centroid, rolloff, bandwidth, etc.)"
    )


class ErrorResponse(BaseModel):
    """Error response model."""
    error: str = Field(description="Error type")
    message: str = Field(description="Human-readable error message")
    timestamp: str = Field(description="ISO 8601 timestamp of the error")
