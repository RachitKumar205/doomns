import sys, lzma, struct, collections
sys.path.insert(0, sys.argv[2])
from wad import read_wad, categorise

lumps = read_wad(sys.argv[1])
by = dict()
maps = collections.OrderedDict()
patch_lumps = {}
for name, data, cat, m in categorise(lumps):
    by.setdefault(name, data)
    if cat.startswith("map:"): maps.setdefault(m, {})[name] = data
    if cat in ("patch",): patch_lumps[name] = data

def name8(b): return b.split(b"\0")[0].decode("ascii").upper()
pn = by["PNAMES"]; pnames = [name8(pn[4 + 8*i: 12 + 8*i]) for i in range(struct.unpack_from("<i", pn)[0])]
textures = {}
for tl in ("TEXTURE1", "TEXTURE2"):
    t = by.get(tl)
    if not t: continue
    n = struct.unpack_from("<i", t)[0]
    for off in struct.unpack_from(f"<{n}i", t, 4):
        nm = name8(t[off:off+8]); w, h = struct.unpack_from("<hh", t, off + 12); pc = struct.unpack_from("<h", t, off + 20)[0]
        textures[nm] = (w, h, [pnames[struct.unpack_from("<hhh", t, off + 22 + 10*i)[2]] for i in range(pc)])

xz = lambda b: len(lzma.compress(bytes(b), preset=9 | lzma.PRESET_EXTREME))
print(f"{'map':5}{'things':>7}{'lines':>7}{'core':>9}{'core.xz':>8}{'bsp':>9}{'bsp.xz':>8}{'rej+blk':>9}{'tex':>5}{'patches':>8}{'patch raw':>10}{'flats':>6}")
for m, L in maps.items():
    core = b"".join(L[k] for k in ("THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SECTORS"))
    bsp = b"".join(L[k] for k in ("SEGS", "SSECTORS", "NODES"))
    tex = set()
    sd = L["SIDEDEFS"]
    for i in range(0, len(sd), 30):
        for o in (4, 12, 20):
            t = name8(sd[i+o:i+o+8])
            if t != "-": tex.add(t)
    pats = set(p for t in tex if t in textures for p in textures[t][2])
    praw = sum(len(patch_lumps.get(p, by.get(p, b""))) for p in pats)
    flats = set()
    sc = L["SECTORS"]
    for i in range(0, len(sc), 26):
        flats.add(name8(sc[i+4:i+12])); flats.add(name8(sc[i+12:i+20]))
    print(f"{m:5}{len(L['THINGS'])//10:7}{len(L['LINEDEFS'])//14:7}{len(core):9,}{xz(core):8,}{len(bsp):9,}{xz(bsp):8,}{len(L['REJECT'])+len(L['BLOCKMAP']):9,}{len(tex):5}{len(pats):8}{praw:10,}{len(flats):6}")
