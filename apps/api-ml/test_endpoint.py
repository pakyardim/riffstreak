"""
Test script for the audio analysis endpoint.
Run this after starting the FastAPI server to test the endpoint.
"""

import numpy as np
import requests
import json


def generate_test_pcm(frequency: float, duration: float, sample_rate: int = 44100) -> bytes:
    """
    Generate a test PCM audio signal (sine wave).

    Args:
        frequency: Frequency in Hz
        duration: Duration in seconds
        sample_rate: Sample rate in Hz

    Returns:
        bytes: Raw PCM data (float32, little-endian)
    """
    t = np.linspace(0, duration, int(sample_rate * duration), dtype=np.float32)
    audio = np.sin(2 * np.pi * frequency * t).astype(np.float32)
    return audio.tobytes()


def test_endpoint(
    pcm_data: bytes,
    sample_rate: int = 44100,
    base_url: str = "http://localhost:8000"
):
    """
    Test the audio analysis endpoint.

    Args:
        pcm_data: Raw PCM audio data
        sample_rate: Sample rate in Hz
        base_url: Base URL of the API
    """
    url = f"{base_url}/api/audio/analyze"

    headers = {
        "Content-Type": "application/octet-stream"
    }

    params = {
        "sample_rate": sample_rate
    }

    print(f"Testing endpoint: {url}")
    print(f"Sample rate: {sample_rate}Hz")
    print(f"Data size: {len(pcm_data)} bytes")
    print("-" * 60)

    try:
        response = requests.post(
            url,
            data=pcm_data,
            headers=headers,
            params=params
        )

        print(f"Status code: {response.status_code}")
        print(f"Response:")
        print(json.dumps(response.json(), indent=2))

        return response.json()

    except requests.exceptions.ConnectionError:
        print("❌ ERROR: Could not connect to the API server.")
        print("Make sure the server is running:")
        print("  cd apps/api-ml && poetry run uvicorn api_ml.index:app --reload")
        return None

    except Exception as e:
        print(f"❌ ERROR: {str(e)}")
        return None


def main():
    """Run various tests on the audio analysis endpoint."""

    print("=" * 60)
    print("Audio Analysis API - Test Suite")
    print("=" * 60)
    print()

    # Test 1: High frequency (likely guitar)
    print("Test 1: High frequency tone (1500 Hz) - Should classify as guitar")
    pcm_guitar = generate_test_pcm(frequency=1500, duration=2.0)
    result = test_endpoint(pcm_guitar)
    if result and result.get("is_guitar"):
        print("✅ PASS: Classified as guitar")
    else:
        print("⚠️  FAIL: Not classified as guitar")
    print()

    # Test 2: Low frequency (likely speech)
    print("Test 2: Low frequency tone (400 Hz) - Should classify as speech")
    pcm_speech = generate_test_pcm(frequency=400, duration=2.0)
    result = test_endpoint(pcm_speech)
    if result and not result.get("is_guitar"):
        print("✅ PASS: Classified as speech")
    else:
        print("⚠️  FAIL: Not classified as speech")
    print()

    # Test 3: Different sample rate
    print("Test 3: Different sample rate (48000 Hz)")
    pcm_48k = generate_test_pcm(frequency=1000, duration=1.5, sample_rate=48000)
    result = test_endpoint(pcm_48k, sample_rate=48000)
    if result:
        print("✅ PASS: Handled 48kHz sample rate")
    else:
        print("⚠️  FAIL: Failed with 48kHz sample rate")
    print()

    # Test 4: Short audio
    print("Test 4: Short audio (0.2 seconds)")
    pcm_short = generate_test_pcm(frequency=800, duration=0.2)
    result = test_endpoint(pcm_short)
    if result:
        print("✅ PASS: Handled short audio")
    else:
        print("⚠️  FAIL: Failed with short audio")
    print()

    # Test 5: With spectral features
    print("Test 5: Request with spectral features")
    try:
        url = "http://localhost:8000/api/audio/analyze?sample_rate=44100&include_features=true"
        response = requests.post(
            url,
            data=pcm_guitar,
            headers={"Content-Type": "application/octet-stream"}
        )
        result = response.json()
        if result.get("audio_info", {}).get("spectral_features"):
            print("✅ PASS: Spectral features included")
            print(f"   Features: {list(result['audio_info']['spectral_features'].keys())[:3]}...")
        else:
            print("⚠️  FAIL: No spectral features")
    except Exception as e:
        print(f"⚠️  FAIL: {str(e)}")
    print()

    # Test 6: Preprocessing endpoint
    print("Test 6: Preprocessing endpoint")
    try:
        url = "http://localhost:8000/api/audio/preprocess?sample_rate=44100&target_sr=16000"
        response = requests.post(
            url,
            data=pcm_guitar,
            headers={"Content-Type": "application/octet-stream"}
        )
        result = response.json()
        if "spectral_features" in result and "preprocessing_metadata" in result:
            print("✅ PASS: Preprocessing endpoint works")
            print(f"   Resampled: {result['preprocessing_metadata'].get('resampled')}")
            print(f"   Target SR: {result['preprocessing_metadata'].get('target_sample_rate')}")
        else:
            print("⚠️  FAIL: Missing preprocessing data")
    except Exception as e:
        print(f"⚠️  FAIL: {str(e)}")
    print()

    # Test 7: Health check
    print("Test 7: Health check endpoint")
    try:
        response = requests.get("http://localhost:8000/health")
        print(f"Status: {response.status_code}")
        print(json.dumps(response.json(), indent=2))
        print("✅ PASS: Health check successful")
    except Exception as e:
        print(f"⚠️  FAIL: {str(e)}")
    print()

    print("=" * 60)
    print("Test suite complete!")
    print("=" * 60)


if __name__ == "__main__":
    main()
