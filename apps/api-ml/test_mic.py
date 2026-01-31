"""
Real-time audio recording and analysis test.
Records from your microphone and sends to the API.
"""

import numpy as np
import requests
import json
import sys

try:
    import sounddevice as sd
except ImportError:
    print("sounddevice not installed. Installing...")
    import subprocess
    subprocess.check_call([sys.executable, "-m", "pip", "install", "sounddevice"])
    import sounddevice as sd


def record_audio(duration: float = 2.0, sample_rate: int = 44100) -> np.ndarray:
    """
    Record audio from the default microphone.

    Args:
        duration: Duration to record in seconds
        sample_rate: Sample rate in Hz

    Returns:
        numpy.ndarray: Audio samples as float32 mono
    """
    print(f"🎤 Recording for {duration} seconds...")
    print("   (Make a guitar sound or speak!)")

    # Record audio (mono channel)
    audio = sd.rec(
        int(duration * sample_rate),
        samplerate=sample_rate,
        channels=1,
        dtype='float32'
    )
    sd.wait()  # Wait until recording is finished

    print("✅ Recording complete!")

    # Convert to 1D array
    audio = audio.flatten()

    return audio


def send_to_api(
    audio: np.ndarray,
    sample_rate: int = 44100,
    include_features: bool = False,
    base_url: str = "http://localhost:8000"
) -> dict:
    """
    Send audio to the API for analysis.

    Args:
        audio: Audio samples as numpy array
        sample_rate: Sample rate in Hz
        include_features: Include spectral features in response
        base_url: Base URL of the API

    Returns:
        dict: API response
    """
    url = f"{base_url}/api/audio/analyze"

    params = {
        "sample_rate": sample_rate,
        "include_features": include_features
    }

    headers = {
        "Content-Type": "application/octet-stream"
    }

    # Convert to bytes
    pcm_bytes = audio.tobytes()

    print(f"📤 Sending {len(pcm_bytes)} bytes to API...")

    response = requests.post(
        url,
        data=pcm_bytes,
        headers=headers,
        params=params
    )

    return response.json()


def display_results(result: dict):
    """Display analysis results in a nice format."""
    print("\n" + "=" * 60)
    print("🎵 ANALYSIS RESULTS")
    print("=" * 60)

    # Check for error response
    if "error" in result:
        print(f"❌ ERROR: {result.get('error')}")
        print(f"   Message: {result.get('message')}")
        print(f"   Timestamp: {result.get('timestamp')}")
        print("=" * 60)
        return

    is_guitar = result.get("is_guitar")
    confidence = result.get("confidence", 0)

    if is_guitar:
        print(f"🎸 GUITAR DETECTED!")
    else:
        print(f"💬 SPEECH DETECTED!")

    print(f"   Confidence: {confidence:.2%}")
    print()

    audio_info = result.get("audio_info", {})
    if audio_info:
        print(f"📊 Audio Info:")
        duration = audio_info.get('duration_seconds')
        if duration is not None:
            print(f"   Duration: {duration}s")
        sample_rate = audio_info.get('sample_rate')
        if sample_rate is not None:
            print(f"   Sample Rate: {sample_rate} Hz")
        peak = audio_info.get('peak_amplitude')
        if peak is not None:
            print(f"   Peak Amplitude: {peak:.3f}")
        print(f"   Silent: {audio_info.get('is_silent')}")

        spectral_features = audio_info.get("spectral_features")
        if spectral_features:
            print()
            print(f"🔬 Spectral Features:")
            print(f"   Centroid: {spectral_features.get('spectral_centroid_mean', 0):.1f} Hz")
            print(f"   Rolloff: {spectral_features.get('spectral_rolloff_mean', 0):.1f} Hz")
            print(f"   ZCR: {spectral_features.get('zero_crossing_rate_mean', 0):.4f}")

    print("=" * 60)


def test_preprocessing(
    audio: np.ndarray,
    sample_rate: int = 44100,
    base_url: str = "http://localhost:8000"
):
    """Test the preprocessing endpoint."""
    url = f"{base_url}/api/audio/preprocess"

    params = {
        "sample_rate": sample_rate,
        "target_sr": 16000,
        "include_mel_spec": True
    }

    headers = {
        "Content-Type": "application/octet-stream"
    }

    pcm_bytes = audio.tobytes()

    print(f"\n📊 Testing preprocessing endpoint...")

    response = requests.post(
        url,
        data=pcm_bytes,
        headers=headers,
        params=params
    )

    result = response.json()

    print(f"✅ Preprocessing complete:")
    print(f"   Original SR: {result['preprocessing_metadata']['original_sample_rate']} Hz")
    print(f"   Target SR: {result['preprocessing_metadata']['target_sample_rate']} Hz")
    print(f"   Resampled: {result['preprocessing_metadata']['resampled']}")
    if 'mel_spectrogram' in result:
        mel_spec = result['mel_spectrogram']
        print(f"   Mel-spectrogram: {mel_spec['shape']} ({mel_spec['n_mels']} bands × {mel_spec['time_frames']} frames)")


def main():
    """Main function for interactive testing."""
    print("=" * 60)
    print("🎤 REAL-TIME AUDIO ANALYSIS TEST")
    print("=" * 60)
    print()

    # Check if server is running
    try:
        response = requests.get("http://localhost:8000/health", timeout=2)
        print(f"✅ Server is running: {response.json()['status']}")
    except:
        print("❌ ERROR: API server is not running!")
        print("   Start it with: cd apps/api-ml && poetry run uvicorn api_ml.index:app --reload")
        return

    print()

    while True:
        print("\n" + "-" * 60)
        print("Options:")
        print("  1. Record and analyze (basic)")
        print("  2. Record and analyze (with features)")
        print("  3. Record and test preprocessing")
        print("  4. Test all endpoints")
        print("  q. Quit")
        print("-" * 60)

        choice = input("Choose an option: ").strip().lower()

        if choice == 'q':
            print("👋 Goodbye!")
            break

        try:
            if choice == '1':
                # Basic analysis
                audio = record_audio(duration=2.0)
                result = send_to_api(audio, include_features=False)
                display_results(result)

            elif choice == '2':
                # Analysis with features
                audio = record_audio(duration=2.0)
                result = send_to_api(audio, include_features=True)
                display_results(result)

            elif choice == '3':
                # Preprocessing test
                audio = record_audio(duration=2.0)
                test_preprocessing(audio)

            elif choice == '4':
                # Test all
                audio = record_audio(duration=2.0)
                result = send_to_api(audio, include_features=True)
                display_results(result)
                test_preprocessing(audio)

            else:
                print("⚠️  Invalid option. Please choose 1-4 or q.")

        except KeyboardInterrupt:
            print("\n\n⚠️  Interrupted!")
            break

        except Exception as e:
            print(f"\n❌ ERROR: {str(e)}")
            import traceback
            traceback.print_exc()


if __name__ == "__main__":
    main()
