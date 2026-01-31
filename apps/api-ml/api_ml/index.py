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
            "health": "GET /health"
        }
    }


@app.get("/health")
def health_check():
    """Detailed health check endpoint."""
    return {
        "status": "healthy",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "classifier": "mock"  # Will change to "yamnet" or "cnn" in Story 4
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
