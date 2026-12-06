#!/usr/bin/env python3
"""
Ton Karşılaştır v0: compares a reference guitar (e.g. a Stem Splitter guitar stem) with the
user's own recording of the same part and reports what differs, in numbers a tone can act on.

Usage:
  compare_tone.py REF MINE [--ref-start S] [--mine-start S] [--duration S] [--out DIR]

Any format ffmpeg reads works (wav, aif, mp3, m4a). When MINE is shorter than REF and no
--ref-start is given, MINE is located inside REF automatically (envelope cross-correlation).
Writes report.json and compare.png into --out and prints the JSON report on stdout.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

import numpy as np

SR = 44100
N_FFT = 4096
HOP = 1024


def ffmpeg_path():
    for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if os.path.exists(p):
            return p
    return shutil.which("ffmpeg")


def load(path, start=None, duration=None):
    ff = ffmpeg_path()
    if not ff:
        sys.exit("ffmpeg bulunamadı (brew install ffmpeg)")
    cmd = [ff, "-v", "error"]
    if start:
        cmd += ["-ss", str(start)]
    if duration:
        cmd += ["-t", str(duration)]
    cmd += ["-i", path, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    if len(x) < SR:
        sys.exit(f"{path}: 1 saniyeden kısa ya da okunamadı")
    return x


def db(x, floor=1e-12):
    return 10 * np.log10(np.maximum(x, floor))


def frames_rms(mono, size):
    n = len(mono) // size
    f = mono[: n * size].reshape(n, size)
    return np.sqrt(np.mean(f**2, axis=1) + 1e-20)


def align(ref, mine):
    """Offset (samples) where MINE starts inside REF, from 512-sample RMS envelopes."""
    size = 512
    a = db(frames_rms(ref.mean(1), size) ** 2)
    b = db(frames_rms(mine.mean(1), size) ** 2)
    a = np.diff(np.maximum(a, a.max() - 60), prepend=a[0])  # onset-like: rises in level
    b = np.diff(np.maximum(b, b.max() - 60), prepend=b[0])
    a = np.maximum(a, 0) - np.maximum(a, 0).mean()
    b = np.maximum(b, 0) - np.maximum(b, 0).mean()
    if len(b) >= len(a):
        return 0, 0.0
    n = 1 << int(np.ceil(np.log2(len(a) + len(b))))
    corr = np.fft.irfft(np.fft.rfft(a, n) * np.conj(np.fft.rfft(b, n)), n)[: len(a) - len(b) + 1]
    k = int(np.argmax(corr))
    conf = float(corr[k] / (np.linalg.norm(a[k : k + len(b)]) * np.linalg.norm(b) + 1e-12))
    return k * size, conf


def stft_power(mono):
    win = np.hanning(N_FFT)
    n = 1 + max(0, (len(mono) - N_FFT) // HOP)
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(n)[:, None]
    spec = np.fft.rfft(mono[idx] * win, axis=1)
    return np.abs(spec) ** 2  # frames x bins


FREQS = np.fft.rfftfreq(N_FFT, 1 / SR)
THIRD_OCT = [f for f in 1000 * 2 ** (np.arange(-15, 15) / 3) if 40 <= f <= 16000]
REGIONS = [
    ("sub", "Alt bas (40–80 Hz)", 40, 80),
    ("low", "Bas (80–200 Hz)", 80, 200),
    ("lowmid", "Alt orta (200–500 Hz)", 200, 500),
    ("mid", "Orta (500 Hz–1.5 kHz)", 500, 1500),
    ("uppermid", "Üst orta (1.5–5 kHz)", 1500, 5000),
    ("presence", "Presence (5–8 kHz)", 5000, 8000),
    ("air", "Tiz/fizz (8–16 kHz)", 8000, 16000),
]


def band_power(ps, lo, hi):
    m = (FREQS >= lo) & (FREQS < hi)
    return ps[..., m].sum(-1)


def analyse(x):
    mono = x.mean(1)
    ps = stft_power(mono)
    level = db(ps.sum(1))
    loud = level > level.max() - 30  # frames where something is played
    ltas = ps[loud].mean(0)
    total = ltas[(FREQS >= 40) & (FREQS < 16000)].sum()
    rel = ltas / total  # spectrum shape, independent of overall level

    third = []
    for f in THIRD_OCT:
        third.append(float(db(band_power(rel, f / 2 ** (1 / 6), f * 2 ** (1 / 6)))))
    regions = {k: float(db(band_power(rel, lo, hi))) for k, _, lo, hi in REGIONS}

    # Low-end decay: how fast <120 Hz energy falls after its peaks (palm-mute "thump" vs boom).
    low_env = db(band_power(ps, 40, 120))
    hop_s = HOP / SR
    decays = []
    peaks = np.where((low_env[1:-1] > low_env[:-2]) & (low_env[1:-1] >= low_env[2:]) & (low_env[1:-1] > low_env.max() - 20))[0] + 1
    for p in peaks:
        tail = low_env[p : p + int(0.5 / hop_s)]
        below = np.where(tail < low_env[p] - 10)[0]
        if len(below):
            decays.append(below[0] * hop_s * 1000)
    low_decay_ms = float(np.median(decays)) if decays else None

    # Spectral flatness on played frames (more distortion → flatter, denser spectrum).
    band = (FREQS >= 100) & (FREQS < 8000)
    p = ps[loud][:, band] + 1e-20
    flatness = float(np.mean(np.exp(np.mean(np.log(p), 1)) / np.mean(p, 1)))
    centroid = float(np.mean((ps[loud] * FREQS).sum(1) / ps[loud].sum(1)))

    # Dynamics: crest factor and the spread of the 50 ms level while playing.
    peak = np.max(np.abs(mono))
    rms = np.sqrt(np.mean(mono**2))
    crest = float(20 * np.log10(peak / (rms + 1e-12)))
    env = db(frames_rms(mono, int(0.05 * SR)) ** 2)
    playing = env[env > env.max() - 30]
    dyn_range = float(np.percentile(playing, 95) - np.percentile(playing, 10)) if len(playing) > 4 else None

    # Silences between notes: noise floor and how much of the time is (near) silent.
    env20 = db(frames_rms(mono, int(0.02 * SR)) ** 2)
    top = np.percentile(env20, 95)
    floor_rel = float(np.percentile(env20, 5) - top)
    silent_share = float(np.mean(env20 < top - 40))

    # Stereo: side/mid energy and L/R correlation.
    mid_s = (x[:, 0] + x[:, 1]) / 2
    side = (x[:, 0] - x[:, 1]) / 2
    side_mid_db = float(db(np.mean(side**2)) - db(np.mean(mid_s**2)))
    corr = float(np.corrcoef(x[:, 0], x[:, 1])[0, 1]) if np.std(x[:, 0]) > 0 and np.std(x[:, 1]) > 0 else 1.0

    return {
        "seconds": round(len(x) / SR, 2),
        "third_octave_db": third,
        "regions_db": regions,
        "clarity_vs_fizz_db": round(regions["uppermid"] - regions["air"], 2),
        "low_decay_ms": None if low_decay_ms is None else round(low_decay_ms),
        "flatness": round(flatness, 4),
        "centroid_hz": round(centroid),
        "crest_db": round(crest, 2),
        "dynamic_range_db": None if dyn_range is None else round(dyn_range, 2),
        "noise_floor_rel_db": round(floor_rel, 1),
        "silent_share": round(silent_share, 3),
        "side_mid_db": round(side_mid_db, 1),
        "lr_correlation": round(corr, 3),
    }


def findings(ref, mine):
    """Plain-language differences (Turkish), reference minus mine."""
    out = []
    for k, label, _, _ in REGIONS:
        d = ref["regions_db"][k] - mine["regions_db"][k]
        if abs(d) >= 2:
            out.append(f"{label}: referansta {abs(d):.1f} dB {'fazla' if d > 0 else 'az'} (senin tonunda {'eksik' if d > 0 else 'fazla'}).")
    d = ref["clarity_vs_fizz_db"] - mine["clarity_vs_fizz_db"]
    if abs(d) >= 2:
        out.append(f"Üst orta / tiz oranı: referans {'daha net, daha az fizz' if d > 0 else 'daha parlak, daha çok tiz'} ({d:+.1f} dB).")
    if ref["low_decay_ms"] and mine["low_decay_ms"]:
        r, m = ref["low_decay_ms"], mine["low_decay_ms"]
        if abs(r - m) > max(25, 0.3 * min(r, m)):
            out.append(f"Alt bölge sönümü: referans {r} ms, seninki {m} ms. Referans {'daha kısa ve sıkı (palm mute daha çok vuruyor)' if r < m else 'daha uzun, daha dolgun'}.")
    fr, fm = ref["flatness"], mine["flatness"]
    if fm > 0 and abs(np.log(fr / fm)) > 0.25:
        out.append(f"Spektral düzlük (distortion yoğunluğu): referans {fr}, seninki {fm}. Referans {'daha çok' if fr > fm else 'daha az'} distortion/sıkışma gösteriyor.")
    if ref["dynamic_range_db"] and mine["dynamic_range_db"]:
        d = ref["dynamic_range_db"] - mine["dynamic_range_db"]
        if abs(d) >= 2:
            out.append(f"Dinamik: çalarken seviye yayılımı referansta {ref['dynamic_range_db']} dB, sende {mine['dynamic_range_db']} dB. Referans {'daha az' if d > 0 else 'daha çok'} sıkıştırılmış.")
    d = ref["crest_db"] - mine["crest_db"]
    if abs(d) >= 2:
        out.append(f"Crest factor: referans {ref['crest_db']} dB, sen {mine['crest_db']} dB ({'referans atakları daha keskin' if d > 0 else 'referans daha sıkıştırılmış/limitlenmiş'}).")
    d = ref["silent_share"] - mine["silent_share"]
    if abs(d) > 0.1:
        out.append(f"Sessiz kısımlar: referansta zamanın %{ref['silent_share']*100:.0f}'i sessiz, sende %{mine['silent_share']*100:.0f}. {'Referansta gate daha sıkı ya da boşluklar daha temiz' if d > 0 else 'Sende gate daha sıkı ya da referansta yankı/sızıntı var'}.")
    d = ref["side_mid_db"] - mine["side_mid_db"]
    if d > 6:
        out.append(f"Stereo: referans çok daha geniş (side/mid {ref['side_mid_db']} dB, sen {mine['side_mid_db']} dB, L/R korelasyon {ref['lr_correlation']}). Büyük olasılıkla double tracking: doubler ya da iki ayrı take.")
    if not out:
        out.append("Ölçülen farklar küçük (2 dB altı). Kalan fark çalış, gitar ya da manyetikten gelebilir.")
    return out


def plot(ref, mine, path):
    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        return None
    f = np.array(THIRD_OCT)
    r = np.array(ref["third_octave_db"])
    m = np.array(mine["third_octave_db"])
    fig, (a1, a2) = plt.subplots(2, 1, figsize=(10, 7), sharex=True)
    a1.semilogx(f, r, label="Referans", lw=2)
    a1.semilogx(f, m, label="Senin tonun", lw=2)
    a1.set_ylabel("Bağıl seviye (dB)")
    a1.legend()
    a1.grid(True, which="both", alpha=0.3)
    a1.set_title("Ortalama spektrum (1/3 oktav, seviye eşitlenmiş)")
    a2.semilogx(f, r - m, color="tab:red", lw=2)
    a2.axhline(0, color="k", lw=0.8)
    a2.fill_between(f, -2, 2, color="gray", alpha=0.15)
    a2.set_ylabel("Referans − sen (dB)")
    a2.set_xlabel("Frekans (Hz)")
    a2.set_title("Fark: artıysa senin tonunda eksik, eksiyse fazla")
    a2.grid(True, which="both", alpha=0.3)
    for ax in (a1, a2):
        ax.set_xticks([50, 100, 200, 500, 1000, 2000, 5000, 10000])
        ax.set_xticklabels(["50", "100", "200", "500", "1k", "2k", "5k", "10k"])
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)
    return path


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ref")
    ap.add_argument("mine")
    ap.add_argument("--ref-start", type=float)
    ap.add_argument("--mine-start", type=float)
    ap.add_argument("--duration", type=float)
    ap.add_argument("--out", default=".")
    a = ap.parse_args()

    mine = load(a.mine, a.mine_start, a.duration)
    ref = load(a.ref, a.ref_start, a.duration if a.ref_start is not None else None)
    alignment = None
    if a.ref_start is None and len(ref) > len(mine) * 1.1:
        off, conf = align(ref, mine)
        ref = ref[off : off + len(mine)]
        alignment = {"ref_offset_s": round(off / SR, 2), "confidence": round(conf, 2)}
    n = min(len(ref), len(mine))
    ref, mine = ref[:n], mine[:n]

    r, m = analyse(ref), analyse(mine)
    os.makedirs(a.out, exist_ok=True)
    report = {
        "reference": os.path.abspath(a.ref),
        "mine": os.path.abspath(a.mine),
        "seconds_compared": round(n / SR, 2),
        "alignment": alignment,
        "findings": findings(r, m),
        "regions_diff_db": {k: round(r["regions_db"][k] - m["regions_db"][k], 1) for k, *_ in REGIONS},
        "third_octave_hz": [round(f) for f in THIRD_OCT],
        "third_octave_diff_db": [round(x - y, 1) for x, y in zip(r["third_octave_db"], m["third_octave_db"])],
        "reference_metrics": {k: v for k, v in r.items() if k != "third_octave_db"},
        "mine_metrics": {k: v for k, v in m.items() if k != "third_octave_db"},
        "limits": "Referans miks edilmiş ve stem ayrımından geçmiş olabilir; birebir değil karakter eşleştirilir. Atak ve çalış farkı tonla düzelmez.",
    }
    report["plot"] = plot(r, m, os.path.join(a.out, "compare.png"))
    with open(os.path.join(a.out, "report.json"), "w") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
