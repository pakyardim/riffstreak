"""Check a sync: silence at the ends, outlier bars, and how well predicted beats sit on the recording's onsets."""
import json, sys, subprocess
import numpy as np, librosa

FS = 22050
bars_json, sync_json, recording = sys.argv[1:4]
info = json.load(open(bars_json)); sync = json.load(open(sync_json))
raw = subprocess.run(["ffmpeg","-v","error","-i",recording,"-f","f32le","-ac","1","-ar",str(FS),"-"],capture_output=True,check=True).stdout
rec = np.frombuffer(raw, dtype=np.float32).astype(np.float64)
dur = len(rec) / FS

# Silence at the ends (-45 dB below peak RMS, 50 ms frames)
fr = librosa.feature.rms(y=rec, frame_length=1102, hop_length=1102)[0]
db = 20 * np.log10(fr / fr.max() + 1e-9); loud = np.flatnonzero(db > -45)
print(f"recording {dur:.1f}s, sound from {loud[0]*0.05:.2f}s to {(loud[-1]+1)*0.05:.2f}s; tab {info['bars'][-1]['endMs']/1000:.1f}s")

bars = info["bars"]
t_rec = np.array([p["millisecondOffset"] for p in sync[:len(info["bars"])]]) / 1000
if len(sync) > len(info["bars"]): dur = sync[-1]["millisecondOffset"] / 1000
t_tab = np.array([b["startMs"] for b in bars]) / 1000
end_tab = bars[-1]["endMs"] / 1000
# alphaTab stretches the last bar to the end of the recording
t_rec_next = np.append(t_rec[1:], dur); t_tab_next = np.append(t_tab[1:], end_tab)
ratio = (t_rec_next - t_rec) / (t_tab_next - t_tab)
odd = [(i, bars[i]["barIndex"] + 1, bars[i]["barOccurence"], round(t_rec[i], 2), round(ratio[i], 2)) for i in range(len(bars)) if not 0.85 < ratio[i] < 1.15]
print(f"bars off the tab tempo by >15% (played#, bar#, occurrence, at s, ratio): {odd[:20]}{' ...' if len(odd) > 20 else ''}")

def beats(map_rec):
    out = []
    for i, b in enumerate(bars):
        n = b["numerator"]
        a, z = map_rec[i], map_rec[i + 1] if i + 1 < len(bars) else None
        if z is None: continue
        out += [a + (z - a) * k / n for k in range(n)]
    return np.array(out)

hop = 128
env = librosa.onset.onset_strength(y=rec, sr=FS, hop_length=hop)
env = env / env.mean()
def score(bt, d):
    idx = np.round((bt + d) * FS / hop).astype(int); idx = idx[(idx >= 0) & (idx < len(env))]
    # max in a +-12 ms window around each predicted beat
    return float(np.mean([env[max(i-2,0):i+3].max() for i in idx]))
offsets = np.arange(-0.2, 0.2001, 0.01)

def report(name, bt):
    s = np.array([score(bt, d) for d in offsets])
    best = offsets[s.argmax()]
    print(f"  {name:28s} onset strength at beats {s[len(s)//2]:.2f} (x mean), best shift {best*1000:+.0f} ms -> {s.max():.2f}")
    return s

dtw_beats = beats(t_rec)
# naive: tab timeline with the best constant offset
best_off = max(np.arange(-2, 2, 0.01), key=lambda o: score(beats(t_tab + o), 0))
report("DTW sync", dtw_beats)
report(f"tab tempo + offset {best_off:+.2f}s", beats(t_tab + best_off))
# per quarter of the song
q = np.array_split(np.arange(len(dtw_beats)), 4)
for k, part in enumerate(q):
    bt = dtw_beats[part]
    s = np.array([score(bt, d) for d in offsets])
    print(f"  quarter {k+1} ({bt[0]:.0f}-{bt[-1]:.0f}s): at beats {s[len(s)//2]:.2f}, best shift {offsets[s.argmax()]*1000:+.0f} ms")
np.save(sync_json.replace(".sync.json", ".beats.npy"), dtw_beats)
