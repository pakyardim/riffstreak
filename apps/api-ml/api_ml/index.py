"""
FastAPI application for audio analysis and ML inference.
"""

import logging
from datetime import datetime, timezone
from fastapi import FastAPI, Request, Query, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .models import AudioAnalysisResponse, AudioInfo, ErrorResponse
from .audio_utils import (
    parse_pcm_audio,
    validate_audio,
    normalize_audio,
    get_audio_info,
    extract_spectral_features,
    compute_mel_spectrogram,
    prepare_audio_for_ml,
    AudioProcessingError
)
from .classifier import get_classifier

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# Create FastAPI app
app = FastAPI(
    title="Audio Analysis API",
    description="ML-powered audio analysis service for guitar vs speech classification",
    version="1.0.0"
)

# Add CORS middleware for frontend access
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Configure this properly in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def read_root():
    """Health check endpoint."""
    return {
        "message": "Audio Analysis API",
        "version": "1.0.0",
        "status": "operational",
        "endpoints": {
            "analyze": "POST /api/audio/analyze",
            "preprocess": "POST /api/audio/preprocess",
            "health": "GET /health"
        }
    }


@app.get("/health")
def health_check():
    """Detailed health check endpoint."""
    classifier = get_classifier()
    classifier_type = "yamnet" if classifier.model is not None else "fallback"

    return {
        "status": "healthy",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "classifier": classifier_type
    }


@app.post(
    "/api/audio/analyze",
    response_model=AudioAnalysisResponse,
    responses={
        200: {"description": "Audio successfully analyzed"},
        400: {"model": ErrorResponse, "description": "Invalid audio data"},
        413: {"model": ErrorResponse, "description": "Audio data too large"},
        500: {"model": ErrorResponse, "description": "Internal server error"}
    }
)
async def analyze_audio(
    request: Request,
    sample_rate: int = Query(
        44100,
        ge=8000,
        le=48000,
        description="Sample rate of the audio in Hz"
    ),
    include_features: bool = Query(
        False,
        description="Include spectral features in response"
    )
):
    """
    Analyze raw PCM audio data to classify if it contains guitar sounds or speech.

    Expects:
    - Content-Type: application/octet-stream
    - Body: Raw PCM audio data (Float32, Little-endian, Mono)
    - Query param: sample_rate (default: 44100 Hz)

    Returns:
    - is_guitar: boolean indicating if guitar sounds were detected
    - confidence: float (0.0 to 1.0) indicating classification confidence
    - timestamp: ISO 8601 timestamp of analysis
    - audio_info: metadata about the processed audio
    """
    timestamp = datetime.now(timezone.utc).isoformat()

    try:
        # Read raw binary data
        pcm_bytes = await request.body()

        # Check size limits (max 10MB)
        max_size = 10 * 1024 * 1024  # 10 MB
        if len(pcm_bytes) > max_size:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Audio data too large: {len(pcm_bytes)} bytes (max {max_size})"
            )

        logger.info(f"Received audio data: {len(pcm_bytes)} bytes, {sample_rate}Hz")

        # Parse PCM audio
        audio = parse_pcm_audio(pcm_bytes, sample_rate=sample_rate)

        # Validate audio
        is_valid, error_msg = validate_audio(audio, sample_rate)
        if not is_valid:
            raise AudioProcessingError(error_msg)

        # Normalize audio
        audio = normalize_audio(audio)

        # Get audio information
        audio_info = get_audio_info(audio, sample_rate)

        # Extract spectral features if requested
        if include_features:
            spectral_features = extract_spectral_features(audio, sample_rate)
            audio_info["spectral_features"] = spectral_features

        # Classify audio
        classifier = get_classifier()
        is_guitar, confidence = classifier.classify(audio, sample_rate)

        # Build response
        response = AudioAnalysisResponse(
            is_guitar=is_guitar,
            confidence=confidence,
            timestamp=timestamp,
            audio_info=AudioInfo(**audio_info)
        )

        logger.info(
            f"Analysis complete: is_guitar={is_guitar}, "
            f"confidence={confidence:.2f}, duration={audio_info['duration_seconds']}s"
        )

        return response

    except AudioProcessingError as e:
        logger.error(f"Audio processing error: {str(e)}")
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content=ErrorResponse(
                error="AudioProcessingError",
                message=str(e),
                timestamp=timestamp
            ).model_dump()
        )

    except HTTPException:
        raise

    except Exception as e:
        logger.error(f"Unexpected error during audio analysis: {str(e)}", exc_info=True)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=ErrorResponse(
                error="InternalServerError",
                message="An unexpected error occurred during audio analysis",
                timestamp=timestamp
            ).model_dump()
        )


@app.post("/api/audio/preprocess")
async def preprocess_audio(
    request: Request,
    sample_rate: int = Query(44100, ge=8000, le=48000),
    target_sr: int = Query(16000, ge=8000, le=48000, description="Target sample rate for ML model"),
    n_mels: int = Query(128, ge=64, le=256, description="Number of Mel bands"),
    include_mel_spec: bool = Query(False, description="Include Mel-spectrogram in response")
):
    """
    Preprocess audio and return features for ML model input.

    Returns spectral features, audio info, and optionally Mel-spectrogram.
    """
    timestamp = datetime.now(timezone.utc).isoformat()

    try:
        pcm_bytes = await request.body()

        max_size = 10 * 1024 * 1024
        if len(pcm_bytes) > max_size:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Audio data too large: {len(pcm_bytes)} bytes"
            )

        # Parse and validate
        audio = parse_pcm_audio(pcm_bytes, sample_rate=sample_rate)
        is_valid, error_msg = validate_audio(audio, sample_rate)
        if not is_valid:
            raise AudioProcessingError(error_msg)

        # Prepare audio for ML
        processed_audio, metadata = prepare_audio_for_ml(
            audio, sample_rate, target_sr=target_sr, normalize=True
        )

        # Extract features
        spectral_features = extract_spectral_features(processed_audio, target_sr)

        response_data = {
            "timestamp": timestamp,
            "preprocessing_metadata": metadata,
            "spectral_features": spectral_features,
            "audio_shape": len(processed_audio)
        }

        # Include Mel-spectrogram if requested
        if include_mel_spec:
            mel_spec = compute_mel_spectrogram(processed_audio, target_sr, n_mels=n_mels)
            response_data["mel_spectrogram"] = {
                "shape": mel_spec.shape,
                "n_mels": n_mels,
                "time_frames": mel_spec.shape[1],
                # Note: returning full array would be too large, just metadata
            }

        logger.info(f"Preprocessing complete: {metadata}")

        return response_data

    except AudioProcessingError as e:
        logger.error(f"Audio processing error: {str(e)}")
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content=ErrorResponse(
                error="AudioProcessingError",
                message=str(e),
                timestamp=timestamp
            ).model_dump()
        )

    except Exception as e:
        logger.error(f"Unexpected error: {str(e)}", exc_info=True)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=ErrorResponse(
                error="InternalServerError",
                message="An unexpected error occurred",
                timestamp=timestamp
            ).model_dump()
        )



