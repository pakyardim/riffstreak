"""Align a tab rendering with the recording (synctoolbox MrMsDTW on chroma + DLNCO onset features)
and write alphaTab flat sync points, one per played bar.

python align.py <tab.wav> <tab.bars.json> <recording> <out.sync.json>
The last line on stdout is a JSON summary.
"""
import json, sys, time, subprocess
import numpy as np
from synctoolbox.dtw.mrmsdtw import sync_via_mrmsdtw
from synctoolbox.dtw.utils import compute_optimal_chroma_shift, shift_chroma_vectors, make_path_strictly_monotonic
from synctoolbox.feature.chroma import pitch_to_chroma, quantize_chroma, quantized_chroma_to_CENS
from synctoolbox.feature.dlnco import pitch_onset_features_to_DLNCO
from synctoolbox.feature.pitch import audio_to_pitch_features
from synctoolbox.feature.pitch_onset import audio_to_pitch_onset_features
from synctoolbox.feature.utils import estimate_tuning

FS = 22050
RATE = 50  # feature frames per second

def load(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", str(FS), "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)

def features(audio):
    tuning = estimate_tuning(audio, FS)
    pitch = audio_to_pitch_features(f_audio=audio, Fs=FS, tuning_offset=tuning, feature_rate=RATE, verbose=False)
    chroma = quantize_chroma(f_chroma=pitch_to_chroma(f_pitch=pitch))
    onsets = audio_to_pitch_onset_features(f_audio=audio, Fs=FS, tuning_offset=tuning, verbose=False)
    dlnco = pitch_onset_features_to_DLNCO(f_peaks=onsets, feature_rate=RATE,
                                          feature_sequence_length=chroma.shape[1], visualize=False)
    return chroma, dlnco, tuning

def main(tab_wav, bars_json, recording, out_json):
    t0 = time.time()
    tab, rec = load(tab_wav), load(recording)
    c1, o1, tune1 = features(tab)
    c2, o2, tune2 = features(rec)
    cens1 = quantized_chroma_to_CENS(c1, 201, 50, RATE)[0]
    cens2 = quantized_chroma_to_CENS(c2, 201, 50, RATE)[0]
    shift = compute_optimal_chroma_shift(cens1, cens2)
    c2, o2 = shift_chroma_vectors(c2, shift), shift_chroma_vectors(o2, shift)
    wp = sync_via_mrmsdtw(f_chroma1=c1, f_onset1=o1, f_chroma2=c2, f_onset2=o2, input_feature_rate=RATE,
                          step_weights=np.array([1.5, 1.5, 2.0]), threshold_rec=10 ** 6, verbose=False)
    wp = make_path_strictly_monotonic(wp)
    tab_ms, rec_ms = wp[0] * 1000.0 / RATE, wp[1] * 1000.0 / RATE

    info = json.load(open(bars_json))
    bars = info["bars"]
    starts = np.interp([b["startMs"] for b in bars], tab_ms, rec_ms)
    # The path pins both ends, so a ring-out or fade after the last bar would land in it: take the
    # last bar at the tempo of the bars before it instead.
    tab_len = np.array([b["endMs"] - b["startMs"] for b in bars])
    k = min(4, len(bars) - 1)
    local = np.median(np.diff(starts)[-k:] / tab_len[-k - 1:-1]) if k > 0 else 1.0
    end = min(float(starts[-1] + local * tab_len[-1]), float(np.interp(bars[-1]["endMs"], tab_ms, rec_ms)))

    # The synth's attacks sound a little after the notes start, so the path runs early by a
    # roughly constant amount: shift it to where the recording's onsets are strongest on the beats.
    import librosa
    hop = 128
    env = librosa.onset.onset_strength(y=rec, sr=FS, hop_length=hop)
    bounds = np.append(starts, end)
    beats = np.concatenate([np.linspace(bounds[i], bounds[i + 1], b["numerator"], endpoint=False)
                            for i, b in enumerate(bars)]) / 1000
    def strength(d):
        idx = np.round((beats + d) * FS / hop).astype(int)
        idx = idx[(idx >= 2) & (idx < len(env) - 2)]
        return np.mean(np.max(np.stack([env[idx + k] for k in range(-2, 3)]), axis=0))
    shifts = np.arange(-0.1, 0.1001, 0.005)
    shift_s = float(shifts[np.argmax([strength(d) for d in shifts])])
    starts = np.maximum(starts + shift_s * 1000, 0)
    end += shift_s * 1000

    points = [{"barIndex": b["barIndex"], "barOccurence": b["barOccurence"], "barPosition": 0,
               "millisecondOffset": round(float(t), 1)} for b, t in zip(bars, starts)]
    # Pin the end of the last bar, so what the recording plays after the tab (a ring-out, a fade)
    # does not stretch it.
    points.append({"barIndex": bars[-1]["barIndex"], "barOccurence": bars[-1]["barOccurence"], "barPosition": 1,
                   "millisecondOffset": round(end, 1)})
    json.dump(points, open(out_json, "w"), indent=1)

    # How much the recording's tempo strays from the tab, bar by bar.
    ratios = []
    for b, p, q in zip(bars, points, points[1:]):
        ratios.append((q["millisecondOffset"] - p["millisecondOffset"]) / (b["endMs"] - b["startMs"]))
    ratios = np.array(ratios)
    # Last line on stdout, read by the app.
    print("\n" + json.dumps({
        "syncPoints": len(points),
        "recordingMs": round(len(rec) * 1000 / FS),
        "tabMs": round(bars[-1]["endMs"]),
        "firstBarMs": points[0]["millisecondOffset"],
        "tabEndMs": round(end, 1),
        "onsetShiftMs": round(shift_s * 1000),
        "chromaShift": int(shift),
        "tuningCents": [round(float(tune1)), round(float(tune2))],
        "barRatio": [round(float(np.percentile(ratios, 5)), 3), round(float(np.median(ratios)), 3),
                     round(float(np.percentile(ratios, 95)), 3)],
        "seconds": round(time.time() - t0, 1),
    }))

if __name__ == "__main__":
    main(*sys.argv[1:])
