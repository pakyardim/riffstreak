"""Prototype: rebuild a .cst from a base strip plus insert chunks taken from other strips."""
import struct, sys
from walk import walk

def raw_chunks(path):
    d, rows = walk(path)
    return d, [(r, d[r[0]:r[0] + 36 + r[3]]) for r in rows]

def set_idx(chunk, idx):
    c = bytearray(chunk); struct.pack_into('<H', c, 18, idx); return bytes(c)

def set_slot(chunk, slot):
    c = bytearray(chunk); struct.pack_into('<H', c, 36 + 6, slot); return bytes(c)

def compose(base_path, inserts):
    """inserts: list of (source_path, insert_name, occurrence) in the wanted order."""
    d, base = raw_chunks(base_path)
    head = bytearray(base[0][1]); tail = base[-1][1]
    rest = [c for r, c in base[1:-1] if r[4] != 1]          # name + global chunks
    gaps = [r[2] for r, c in base[1:-1] if r[4] != 1]
    out = []
    for slot, (src, name, nth) in enumerate(inserts):
        _, rows = raw_chunks(src)
        hits = [c for r, c in rows if r[4] == 1 and r[6] == name]
        out.append(set_idx(set_slot(hits[nth], slot), 2 + slot))
    n = len(inserts)
    last_insert_base = max(r[2] for r, c in base[1:-1] if r[4] == 1)
    shift = (n + 1) - last_insert_base
    rest = [set_idx(c, g + shift) for c, g in zip(rest, gaps)]
    # header: next free index counter and last insert index
    struct.pack_into('<H', head, 36 + 0x1a, max(g + shift for g in gaps) + 1)
    struct.pack_into('<H', head, 36 + 0x1e, n + 1)
    return bytes(head) + b''.join(out) + b''.join(rest) + tail

if __name__ == '__main__':
    import json
    spec = json.load(open(sys.argv[1]))
    data = compose(spec['base'], [tuple(x) for x in spec['inserts']])
    open(spec['out'], 'wb').write(data)
    print(spec['out'], len(data))
