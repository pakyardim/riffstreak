/** Ton Karşılaştır: runs analysis/compare_tone.py in the app's Python environment. */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { DATA_DIR, PACKAGE_DIR } from "./config.js";

export const VENV = join(DATA_DIR, "venv");
const SCRIPT = join(PACKAGE_DIR, "analysis/compare_tone.py");

export const pythonPath = () => (existsSync(join(VENV, "bin/python")) ? join(VENV, "bin/python") : "python3");

export function compareTone(opts: { reference: string; mine: string; ref_start?: number; mine_start?: number; duration?: number; out?: string }): Promise<any> {
  for (const f of [opts.reference, opts.mine]) if (!existsSync(f)) throw new Error(`Dosya yok: ${f}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = opts.out ?? join(DATA_DIR, "compare", `${stamp} ${basename(opts.mine, extname(opts.mine))}`);
  mkdirSync(out, { recursive: true });
  const args = [SCRIPT, opts.reference, opts.mine, "--out", out];
  if (opts.ref_start !== undefined) args.push("--ref-start", String(opts.ref_start));
  if (opts.mine_start !== undefined) args.push("--mine-start", String(opts.mine_start));
  if (opts.duration !== undefined) args.push("--duration", String(opts.duration));
  return new Promise((resolve, reject) =>
    execFile(pythonPath(), args, { timeout: 180_000, maxBuffer: 16 * 1024 * 1024, cwd: dirname(SCRIPT), env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}` } }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`Analiz çalışmadı: ${(stderr || err.message).trim().split("\n").slice(-3).join(" ")}. Python ortamı için: ./install.sh`));
      try {
        resolve({ ...JSON.parse(stdout), out });
      } catch {
        reject(new Error("Analiz çıktısı okunamadı"));
      }
    }),
  );
}
