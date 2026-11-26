"""Build a catalog of Logic stock plug-ins from Logic's own factory files.

For each plug-in: parameter names (CSParameterOrder.plist), defaults (#default.pst), the range
of values seen in factory channel strips, factory preset names, and one factory channel strip
insert to use as the template block when building new strips.
"""
import glob, json, os, plistlib, struct, sys
sys.path.insert(0, os.path.dirname(__file__))
from walk import walk

APP = "/Applications/Logic Pro.app/Contents/Resources"
SETTINGS = [f"{APP}/Plug-In Settings", "/Library/Application Support/Logic/Plug-In Settings"]
ALIAS = {
    'SmpleDly': 'Sample Delay', 'St-Delay': 'Stereo Delay', 'Space D': 'Space Designer', 'Amp': 'Amp Designer',
    'DirMix': 'Direction Mixer', 'Delay D': 'Delay Designer', 'PtVerb': 'PlatinumVerb', 'Dist II': 'Distortion II',
    'ClipDist': 'Clip Distortion', 'Single EQ': 'Single Band EQ', 'Bass Amp': 'Bass Amp Designer',
    'Tube EQ': 'Vintage Tube EQ', 'Multipr': 'Multipressor', 'ModDel': 'Modulation Delay', 'Spread': 'Stereo Spread',
    'Linear EQ': 'Linear Phase EQ', 'Console EQ': 'Vintage Console EQ', 'PhaseDist': 'Phase Distortion',
    'PitchCor': 'Pitch Correction', 'AdLimit': 'Adaptive Limiter', 'EVOC FB': 'EVOC 20 Filterbank',
    'ScanVib': 'Scanner Vibrato', 'VocalTrf': 'Vocal Transformer', 'Rotor': 'Rotor Cabinet', 'PShft': 'Pitch Shifter',
    'Squash': 'Squash Compressor', 'SpecGate': 'Spectral Gate', 'Tru-Tape': 'Tru-Tape Delay',
    'Beat Break': 'Beat Breaker', 'Heavenly': 'Heavenly Chorus', 'TotalTrem': 'Total Tremolo',
    'Monster': 'Monster Fuzz', 'PhaseTrp': 'Phase Tripper', 'Graphic EQ': 'Vintage Graphic EQ',
}
INSTRUMENTS = {'Q-Sampler', 'Alchemy', 'EXS24', 'Retro Synth', 'Sampler', 'ES2', 'Drum Synth', 'Sculpture',
               'S-Alchemy', 'Drum Kit', 'Clav', 'Studio Bass', 'Vintage B3', 'Ultrabeat', 'E-Piano', 'Piano', 'Horns',
               'ES1', 'Church Orga', 'Mellotron', 'Strings', 'EFM1', 'EVOC TO', 'QRS', 'EVOC PS', 'ES M', 'Drum Kits',
               'Archetype G'}

def pst_floats(p):
    g = p.find(b'GAMETSPP')
    if g < 0: return None
    s = g - 12
    count = struct.unpack_from('<I', p, s + 8)[0] - 1
    return list(struct.unpack_from(f'<{count}f', p, s + 28))

def param_names(folder):
    for root in SETTINGS:
        f = f"{root}/{folder}/CSParameterOrder.plist"
        if os.path.exists(f):
            order = plistlib.load(open(f, 'rb')).get('ControlSurfaceParameterOrder', [])
            out = {}
            for e in order:
                idx, _, name = e.partition(' ')
                if idx.isdigit(): out[int(idx)] = name.lstrip('!')
            return out
    return {}

def presets(folder):
    names = set()
    for root in SETTINGS:
        for f in glob.glob(f"{root}/{folder}/**/*.pst", recursive=True):
            n = os.path.basename(f)[:-4]
            if not n.startswith('#'): names.add(os.path.relpath(f, f"{root}/{folder}")[:-4])
    return sorted(names)

def main(out_path):
    plugins = {}
    for f in glob.glob(f"{APP}/Patches/Audio/**/*.cst", recursive=True) + \
             glob.glob(f"{APP}/Patches/Aux/**/*.cst", recursive=True) + \
             glob.glob(f"{APP}/Patches/Instrument/**/*.cst", recursive=True):
        d, rows = walk(f)
        seen = {}
        for r in rows:
            if r[4] != 1 or r[6] in INSTRUMENTS: continue
            short = r[6]; nth = seen.get(short, 0); seen[short] = nth + 1
            p = d[r[0] + 36:r[0] + 36 + r[3]]
            floats = pst_floats(p)
            e = plugins.setdefault(short, {'short': short, 'name': ALIAS.get(short, short), 'uses': 0,
                                           'template': None, 'ranges': {}})
            e['uses'] += 1
            if floats is None: continue
            # Prefer the smallest block as template: fewest extras attached.
            if e['template'] is None or r[3] < e['template']['size']:
                e['template'] = {'path': os.path.relpath(f, APP), 'nth': nth, 'size': r[3], 'params': len(floats)}
            for i, v in enumerate(floats):
                lo, hi = e['ranges'].get(i, (v, v)); e['ranges'][i] = (min(lo, v), max(hi, v))
    catalog = []
    for e in sorted(plugins.values(), key=lambda e: -e['uses']):
        if e['template'] is None: continue
        names = param_names(e['name'])
        params = []
        for i in range(e['template']['params']):
            lo, hi = e['ranges'].get(i, (None, None))
            params.append({'index': i, 'name': names.get(i), 'min_seen': lo, 'max_seen': hi})
        catalog.append({'name': e['name'], 'short': e['short'], 'factory_uses': e['uses'],
                        'template': {k: e['template'][k] for k in ('path', 'nth')},
                        'presets': presets(e['name']), 'params': params})
    json.dump(catalog, open(out_path, 'w'), indent=1, ensure_ascii=False)
    print(len(catalog), 'plug-ins ->', out_path)

if __name__ == '__main__':
    main(sys.argv[1])
