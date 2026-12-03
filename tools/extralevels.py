"""What each other level would cost on top of E1M1: its own map data, and how much it needs that E1M1 doesn't have."""
import sys, lzma, struct, collections
sys.path.insert(0, sys.argv[2])
from wad import read_wad, categorise
BASE = "E1M1"
maps = collections.defaultdict(dict)
for name, data, cat, m in categorise(read_wad(sys.argv[1])):
    if cat.startswith("map:"): maps[m][name] = data
name8 = lambda b: b.split(b"\0")[0].decode("ascii").upper()
xz = lambda b: len(lzma.compress(bytes(b), preset=9 | lzma.PRESET_EXTREME))
def refs(L):
    tex, flats = set(), set()
    sd, sc, th = L["SIDEDEFS"], L["SECTORS"], L["THINGS"]
    for i in range(0, len(sd), 30):
        for o in (4, 12, 20):
            t = name8(sd[i + o:i + o + 8])
            if t != "-": tex.add(t)
    for i in range(0, len(sc), 26): flats.add(name8(sc[i + 4:i + 12])); flats.add(name8(sc[i + 12:i + 20]))
    things = {struct.unpack_from("<h", th, i + 6)[0] for i in range(0, len(th), 10)}
    return tex, flats, things
def packed(L):
    """Map with duplicate sidedefs merged and texture names turned into small numbers, then LZMA."""
    sd = L["SIDEDEFS"]; rows = [sd[i:i + 30] for i in range(0, len(sd), 30)]
    uniq = {r: i for i, r in enumerate(dict.fromkeys(rows))}
    names = sorted({r[o:o + 8] for r in uniq for o in (4, 12, 20)}); ni = {n: i for i, n in enumerate(names)}
    cols = [bytearray() for _ in range(6)]
    for r in uniq:
        cols[0] += r[0:2]; cols[1] += r[2:4]; cols[5] += r[28:30]
        for k, o in enumerate((4, 12, 20)): cols[2 + k].append(ni[r[o:o + 8]])
    remap = [uniq[r] for r in rows]
    ld = bytearray(L["LINEDEFS"])
    for i in range(0, len(ld), 14):
        for o in (10, 12):
            v = struct.unpack_from("<H", ld, i + o)[0]
            if v != 0xFFFF: struct.pack_into("<H", ld, i + o, remap[v])
    def split(b, n): return b"".join(bytes(b[k::n]) for k in range(n))
    blob = split(L["THINGS"], 10) + split(ld, 14) + split(L["VERTEXES"], 4) + split(L["SECTORS"], 26) + b"".join(names) + b"".join(bytes(c) for c in cols)
    return xz(blob), len(rows), len(uniq)
bt, bf, bth = refs(maps[BASE])
print(f"{'map':5}{'lines':>6}{'core xz':>9}{'packed':>8}{'sidedefs':>14}{'new tex':>9}{'new flats':>10}  new thing types")
rows = []
for m, L in maps.items():
    t, f, th = refs(L); core = b"".join(L[k] for k in ("THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SECTORS"))
    p, n, u = packed(L)
    rows.append((p, f"{m:5}{len(L['LINEDEFS'])//14:6}{xz(core):9,}{p:8,}{f'{n}->{u}':>14}{len(t - bt):9}{len(f - bf):10}  {sorted(th - bth)}"))
for _, r in sorted(rows): print(r)
