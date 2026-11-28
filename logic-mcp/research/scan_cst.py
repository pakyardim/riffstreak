"""Scan .cst files and report the insert-plugin chunks they contain."""
import struct, sys, os, collections, json

def chunks(d):
    o = 0
    while o + 36 <= len(d):
        tag = d[o:o+4]
        idx = struct.unpack_from('<H', d, o+18)[0]
        size = struct.unpack_from('<I', d, o+28)[0]
        yield o, tag, idx, d[o+36:o+36+size]
        o += 36 + size

def insert_info(p):
    kind, slot = struct.unpack_from('<HH', p, 4)
    if kind != 1: return None
    pid, extra = struct.unpack_from('<HH', p, 0x72)
    name = p[0x78:0x78+32].split(b'\0')[0].decode('latin1')
    return slot, pid, extra, name, p[0x6c:0x72].hex()

root = sys.argv[1]
seen = collections.defaultdict(lambda: {'count': 0, 'ids': set(), 'example': None})
files = 0
for dp, _, fs in os.walk(root):
    for f in fs:
        if not f.endswith('.cst'): continue
        path = os.path.join(dp, f); files += 1
        d = open(path, 'rb').read()
        if d[:4] != b'OCuA': continue
        for o, tag, idx, p in chunks(d):
            if tag != b'UCuA' or len(p) < 0x98: continue
            info = insert_info(p)
            if not info: continue
            slot, pid, extra, name, flags = info
            e = seen[name]; e['count'] += 1; e['ids'].add((pid, flags))
            if e['example'] is None: e['example'] = path
print(files, 'files', len(seen), 'plugins')
for n, e in sorted(seen.items(), key=lambda x: -x[1]['count']):
    print(f"{e['count']:6} {n:28} {sorted(e['ids'])[:3]}")
