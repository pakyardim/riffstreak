# API Documentation for Tauri Frontend Integration

## 🚀 Quick Start

**Base URL:** `http://localhost:8000`

**API Documentation:**
- **Swagger UI**: http://localhost:8000/docs (Interactive testing)
- **ReDoc**: http://localhost:8000/redoc (Clean documentation)

---

## 📡 Main Endpoint: Audio Analysis

### POST /api/audio/analyze

Analyzes raw PCM audio to detect if it contains guitar sounds or speech.

**URL:** `http://localhost:8000/api/audio/analyze`

**Method:** `POST`

**Query Parameters:**
- `sample_rate` (integer, optional, default: 44100)
  - Range: 8000 - 48000 Hz
  - The sample rate of your audio data
  
- `include_features` (boolean, optional, default: false)
  - Set to `true` to get spectral features in response

**Request Headers:**
```
Content-Type: application/octet-stream
```

**Request Body:**
- Raw PCM audio data (binary)
- Format: Float32, Little-endian, Mono (1 channel)
- Maximum size: 10 MB

**Response (200 OK):**
```json
{
  "is_guitar": true,
  "confidence": 0.87,
  "timestamp": "2026-02-01T10:30:45.123456Z",
  "audio_info": {
    "duration_seconds": 2.5,
    "sample_rate": 44100,
    "num_samples": 110250,
    "peak_amplitude": 0.95,
    "is_silent": false,
    "spectral_features": null
  }
}
```

**Response Fields:**
- `is_guitar` (boolean): `true` if guitar detected, `false` if speech detected
- `confidence` (float): Classification confidence score (0.0 to 1.0)
- `timestamp` (string): ISO 8601 timestamp of analysis
- `audio_info` (object): Metadata about the audio
  - `duration_seconds` (float): Audio duration
  - `sample_rate` (integer): Sample rate in Hz
  - `num_samples` (integer): Number of audio samples
  - `peak_amplitude` (float): Peak amplitude (0.0 to 1.0)
  - `is_silent` (boolean): Whether audio is silent
  - `spectral_features` (object, optional): Spectral analysis features

**Error Responses:**

**400 Bad Request:**
```json
{
  "error": "AudioProcessingError",
  "message": "Audio too short: 0.05s (minimum 0.1s)",
  "timestamp": "2026-02-01T10:30:45.123456Z"
}
```

**413 Payload Too Large:**
```json
{
  "error": "PayloadTooLarge",
  "message": "Audio data too large: 15000000 bytes (max 10485760)",
  "timestamp": "2026-02-01T10:30:45.123456Z"
}
```

---

## 🔧 Example Usage (Rust/Tauri)

### Basic Request

```rust
use reqwest;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct AudioAnalysisResponse {
    is_guitar: bool,
    confidence: f32,
    timestamp: String,
    audio_info: AudioInfo,
}

#[derive(Deserialize)]
struct AudioInfo {
    duration_seconds: f32,
    sample_rate: u32,
    num_samples: u32,
    peak_amplitude: f32,
    is_silent: bool,
}

async fn analyze_audio(audio_data: Vec<u8>, sample_rate: u32) -> Result<AudioAnalysisResponse, Box<dyn std::error::Error>> {
    let client = reqwest::Client::new();
    
    let response = client
        .post("http://localhost:8000/api/audio/analyze")
        .query(&[("sample_rate", sample_rate)])
        .header("Content-Type", "application/octet-stream")
        .body(audio_data)
        .send()
        .await?;
    
    let result = response.json::<AudioAnalysisResponse>().await?;
    
    Ok(result)
}
```

### With Error Handling

```rust
match analyze_audio(audio_bytes, 44100).await {
    Ok(result) => {
        if result.is_guitar {
            println!("🎸 Guitar detected! Confidence: {:.0}%", result.confidence * 100.0);
        } else {
            println!("💬 Speech detected! Confidence: {:.0}%", result.confidence * 100.0);
        }
    }
    Err(e) => {
        eprintln!("❌ Error: {}", e);
    }
}
```

---

## 🎵 Audio Format Requirements

**Your Tauri app must send audio as:**

1. **Format**: Raw PCM (no WAV/MP3 headers!)
2. **Data Type**: Float32 (4 bytes per sample)
3. **Byte Order**: Little-endian (default on x86/ARM)
4. **Channels**: Mono (1 channel only)
5. **Sample Rate**: Typically 44100 Hz or 48000 Hz
6. **Duration**: 0.1 to 10 seconds

**Example audio buffer conversion in Rust:**

```rust
// If you have f32 samples in a Vec<f32>
let audio_samples: Vec<f32> = vec![/* your audio data */];

// Convert to bytes (little-endian)
let audio_bytes: Vec<u8> = audio_samples
    .iter()
    .flat_map(|&sample| sample.to_le_bytes())
    .collect();

// Send to API
analyze_audio(audio_bytes, 44100).await?;
```

---

## 🧪 Testing the API

### Option 1: Swagger UI (Recommended for Testing)

1. Start the API server:
   ```bash
   cd apps/api-ml
   poetry run uvicorn api_ml.index:app --reload --port 8000
   ```

2. Open browser: http://localhost:8000/docs

3. Click on **POST /api/audio/analyze** → **Try it out**

4. Set `sample_rate`: `44100`

5. Upload a PCM file or use the test files

6. Click **Execute**

### Option 2: curl

```bash
# Generate test audio
python3 -c "import numpy as np; np.sin(2*np.pi*1500*np.linspace(0,2,88200)).astype(np.float32).tofile('test.pcm')"

# Test the API
curl -X POST "http://localhost:8000/api/audio/analyze?sample_rate=44100" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @test.pcm \
  | python3 -m json.tool
```

### Option 3: Python

```python
import numpy as np
import requests

# Generate or load audio
audio = np.sin(2 * np.pi * 1500 * np.linspace(0, 2, 88200)).astype(np.float32)

# Send to API
response = requests.post(
    "http://localhost:8000/api/audio/analyze?sample_rate=44100",
    data=audio.tobytes(),
    headers={"Content-Type": "application/octet-stream"}
)

print(response.json())
```

---

## 🏥 Health Check Endpoint

### GET /health

Check if the API is running and which classifier is active.

**URL:** `http://localhost:8000/health`

**Response:**
```json
{
  "status": "healthy",
  "timestamp": "2026-02-01T10:30:45.123456Z",
  "classifier": "yamnet"
}
```

**Classifier types:**
- `"yamnet"`: YAMNet ML model is loaded (best accuracy)
- `"fallback"`: Simple heuristic classifier (backup mode)

---

## 📊 Optional: Preprocessing Endpoint

### POST /api/audio/preprocess

Get preprocessed audio features without classification.

**URL:** `http://localhost:8000/api/audio/preprocess`

**Query Parameters:**
- `sample_rate` (integer, default: 44100)
- `target_sr` (integer, default: 16000) - Target sample rate for ML
- `n_mels` (integer, default: 128) - Number of Mel bands
- `include_mel_spec` (boolean, default: false)

**Response:**
```json
{
  "timestamp": "2026-02-01T10:30:45.123456Z",
  "preprocessing_metadata": {
    "original_sample_rate": 44100,
    "original_duration": 2.0,
    "resampled": true,
    "target_sample_rate": 16000,
    "normalized": true
  },
  "spectral_features": {
    "spectral_centroid_mean": 1536.12,
    "spectral_rolloff_mean": 1515.41,
    "zero_crossing_rate_mean": 0.0675
  },
  "audio_shape": 32000
}
```

---

## 🚨 Common Issues & Solutions

### Issue: "Audio too short"
**Solution:** Ensure audio is at least 0.1 seconds long

### Issue: "Audio data too large"
**Solution:** Keep audio under 10MB (about 60 seconds at 44.1kHz)

### Issue: Connection refused
**Solution:** Make sure API server is running on port 8000

### Issue: CORS errors (if calling from browser)
**Solution:** CORS is already enabled for all origins

### Issue: Low confidence scores
**Solution:** 
- Ensure audio is clear (not too noisy)
- Check that audio is actually guitar or speech (not background noise)
- Minimum duration: 0.1s, optimal: 1-3 seconds

---

## 🎯 ML Model Details

**Classifier:** YAMNet (Google's pre-trained audio classifier)
- **Training data:** 2 million YouTube videos
- **Classes:** 521 different sounds
- **Guitar classes detected:** 55 (Acoustic guitar, Electric guitar, Music, etc.)
- **Speech classes detected:** 8 (Speech, Conversation, Male/Female speech, etc.)
- **Accuracy:** ~85-90% on guitar vs speech

**How it works:**
1. Resamples audio to 16kHz (YAMNet's expected input)
2. Runs inference through YAMNet model
3. Compares guitar class scores vs speech class scores
4. Returns the category with higher confidence

---

## 📞 Contact & Support

**API Server:** http://localhost:8000
**Swagger Docs:** http://localhost:8000/docs
**Health Check:** http://localhost:8000/health

**Requirements:**
- Python 3.9+
- TensorFlow 2.20+
- librosa, numpy, scipy, fastapi

**Start Command:**
```bash
cd apps/api-ml
poetry run uvicorn api_ml.index:app --reload --port 8000
```

---

## ✅ Integration Checklist for Your Friend

- [ ] Install reqwest in Cargo.toml: `reqwest = { version = "0.11", features = ["json"] }`
- [ ] Record audio as Float32 PCM, Mono, 44.1kHz
- [ ] Convert audio samples to bytes (little-endian)
- [ ] Send POST request to `/api/audio/analyze`
- [ ] Parse JSON response
- [ ] Handle `is_guitar` boolean and `confidence` float
- [ ] Display results in UI
- [ ] Handle error responses (400, 413, 500)
- [ ] Test with Swagger UI first: http://localhost:8000/docs

Good luck with integration! 🎸
