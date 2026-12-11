"""Split a song into stems with BS-RoFormer SW (6 stems, guitar included) and write the two files
RiffStreak plays besides the original: the song without the guitar and the guitar alone.

The backing is the original minus the guitar stem, so everything else stays as recorded. Both
files are at the original's level and on its time axis (the stems start where the song starts).

Run with the separator env (see install.sh):
  separate.py <song> --out <dir> [--keep-stems]
    -> <dir>/no-guitar.flac, <dir>/guitar.flac (and <dir>/stems/*.flac with --keep-stems)
The last line on stdout is a JSON summary.
"""
import argparse, json, pathlib, shutil, subprocess, time
import numpy as np

MODEL = "BS-Roformer-SW.ckpt"
STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"]
SR = 44100
ROOT = pathlib.Path.home() / "Library/Application Support/riffstreak-separator"


def load(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2)


def stem_gains(mix, stems):
    """Least-squares gains with mix ~ sum(gain_i * stem_i). The separator scales the input and then
    each stem on its own (down to a 0.9 peak), so every stem needs its own gain back."""
    k = len(stems)
    gram, rhs = np.zeros((k, k)), np.zeros(k)
    step = SR * 30
    for a in range(0, len(mix), step):
        cols = np.stack([s[a:a + step].reshape(-1).astype(np.float64) for s in stems])
        gram += cols @ cols.T
        rhs += cols @ mix[a:a + step].reshape(-1).astype(np.float64)
    return np.linalg.solve(gram, rhs)


def write_flac(samples, dest):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-",
                    "-c:a", "flac", "-sample_fmt", "s16", str(dest)],
                   input=np.clip(samples, -1, 1).astype(np.float32).tobytes(), check=True)


def db(x):
    return 10 * np.log10(np.mean(np.square(x, dtype=np.float64)) + 1e-12)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("song")
    ap.add_argument("--out", required=True)
    ap.add_argument("--keep-stems", action="store_true")
    args = ap.parse_args()
    started = time.time()
    song = pathlib.Path(args.song)
    out = pathlib.Path(args.out)
    stem_dir = out / "stems"
    stem_dir.mkdir(parents=True, exist_ok=True)

    from audio_separator.separator import Separator
    sep = Separator(model_file_dir=str(ROOT / "models"), output_dir=str(stem_dir), output_format="FLAC")
    sep.load_model(model_filename=MODEL)
    sep.separate(str(song), {s: s for s in STEMS})

    stems = {s: load(stem_dir / f"{s}.flac") for s in STEMS}
    mix = load(song)
    n = min(len(mix), *(len(v) for v in stems.values()))
    mix = mix[:n]
    stems = {k: v[:n] for k, v in stems.items()}
    gains = stem_gains(mix, [stems[k] for k in STEMS])
    total = sum(g * stems[k] for g, k in zip(gains, STEMS))
    guitar = gains[STEMS.index("guitar")] * stems["guitar"]
    backing = mix - guitar
    # Without the guitar the master limiter's work is undone and peaks can pass full scale.
    peak = float(np.max(np.abs(backing)))
    scale = min(1.0, 0.999 / peak) if peak > 0 else 1.0
    write_flac(backing * scale, out / "no-guitar.flac")
    write_flac(guitar, out / "guitar.flac")
    if not args.keep_stems:
        shutil.rmtree(stem_dir, ignore_errors=True)
    print(json.dumps({
        "gains": {k: round(float(g), 3) for k, g in zip(STEMS, gains)},
        "residualDb": round(db(mix - total) - db(mix), 1),
        "guitarDb": round(db(guitar) - db(mix), 1),
        "backingScale": round(scale, 3),
        "seconds": round(time.time() - started, 1),
    }))


if __name__ == "__main__":
    main()
