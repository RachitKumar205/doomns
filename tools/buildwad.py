"""Builds the cut-down game data: a base level plus extra levels re-dressed in the base level's
textures, with only the sprites and screen graphics the engine needs.
usage: buildwad.py <freedoom1.wad> <tools dir> <out.wad> <base map> [extra maps...]
The output is a plain WAD (uncompressed), used to prove the cut works before lossy packing."""
import sys, struct, collections
sys.path.insert(0, sys.argv[2])
import numpy as np
from wad import read_wad, categorise

SRC, OUT, LEVELS = sys.argv[1], sys.argv[3], sys.argv[4:]
name8 = lambda b: b.split(b"\0")[0].decode("ascii").upper()
pad8 = lambda s: s.encode("ascii").ljust(8, b"\0")

by, cat_of, maps, order = {}, {}, collections.defaultdict(dict), []
for name, data, cat, m in categorise(read_wad(SRC)):
    if cat.startswith("map:"): maps[m][name] = data
    else:
        if name not in by: order.append(name)
        by.setdefault(name, data); cat_of.setdefault(name, cat)
pal = np.frombuffer(by["PLAYPAL"][:768], np.uint8).reshape(256, 3).astype(np.float32)

# ---------------------------------------------------------------- images
def decode_patch(d):
    w, h, lo, to = struct.unpack_from("<hhhh", d)
    img = np.zeros((h, w), np.uint8); mask = np.zeros((h, w), bool)
    for x, off in enumerate(struct.unpack_from(f"<{w}i", d, 8)):
        while d[off] != 0xFF:
            top, n = d[off], d[off + 1]
            n2 = max(0, min(n, h - top))
            img[top:top + n2, x] = np.frombuffer(d, np.uint8, n, off + 3)[:n2]; mask[top:top + n2, x] = True
            off += n + 4
    return img, mask

def encode_patch(img, mask, left=0, top=0):
    h, w = img.shape
    assert h <= 254, "tall patches not handled"
    cols, offs, pos = [], [], 8 + 4 * w
    for x in range(w):
        col = bytearray(); y = 0
        while y < h:
            if not mask[y, x]: y += 1; continue
            y0 = y
            while y < h and mask[y, x]: y += 1
            run = img[y0:y, x].tobytes()
            col += bytes((y0, len(run), run[0])) + run + bytes((run[-1],))
        col.append(0xFF); offs.append(pos); pos += len(col); cols.append(bytes(col))
    return struct.pack("<hhhh", w, h, left, top) + struct.pack(f"<{w}i", *offs) + b"".join(cols)

pn = by["PNAMES"]; pnames = [name8(pn[4 + 8*i:12 + 8*i]) for i in range(struct.unpack_from("<i", pn)[0])]
texdefs, tex_order = {}, []
for tl in ("TEXTURE1", "TEXTURE2"):
    t = by.get(tl)
    if not t: continue
    for off in struct.unpack_from(f"<{struct.unpack_from('<i', t)[0]}i", t, 4):
        w, h = struct.unpack_from("<hh", t, off + 12); pc = struct.unpack_from("<h", t, off + 20)[0]
        n = name8(t[off:off + 8]); tex_order.append(n)
        texdefs[n] = (w, h, [struct.unpack_from("<hhh", t, off + 22 + 10*i) for i in range(pc)])
_patch_cache, _tex_cache = {}, {}
def compose(name):
    if name in _tex_cache: return _tex_cache[name]
    w, h, ps = texdefs[name]
    img = np.zeros((h, w), np.uint8); mask = np.zeros((h, w), bool)
    for ox, oy, pi in ps:
        if pnames[pi] not in _patch_cache: _patch_cache[pnames[pi]] = decode_patch(by[pnames[pi]])
        p, m = _patch_cache[pnames[pi]]; ph, pw = p.shape
        x0, y0, x1, y1 = max(ox, 0), max(oy, 0), min(ox + pw, w), min(oy + ph, h)
        if x1 <= x0 or y1 <= y0: continue
        sub, subm = p[y0 - oy:y1 - oy, x0 - ox:x1 - ox], m[y0 - oy:y1 - oy, x0 - ox:x1 - ox]
        img[y0:y1, x0:x1][subm] = sub[subm]; mask[y0:y1, x0:x1] |= subm
    _tex_cache[name] = (img, mask); return img, mask

def feature(img, mask):
    """Coarse 4x4 colour signature, for finding a look-alike."""
    rgb = pal[img]; h, w = img.shape; out = []
    for ys in np.array_split(np.arange(h), 4):
        for xs in np.array_split(np.arange(w), 4):
            out.append(rgb[np.ix_(ys, xs)].reshape(-1, 3).mean(0))
    return np.concatenate(out)

# ---------------------------------------------------------------- what each level references
def side_textures(L):
    sd = L["SIDEDEFS"]; c = collections.Counter()
    for i in range(0, len(sd), 30):
        for o in (4, 12, 20):
            n = name8(sd[i + o:i + o + 8])
            if n != "-": c[n] += 1
    return c
def sector_flats(L):
    sc = L["SECTORS"]; c = collections.Counter()
    for i in range(0, len(sc), 26): c[name8(sc[i + 4:i + 12])] += 1; c[name8(sc[i + 12:i + 20])] += 1
    return c
def thing_types(L):
    th = L["THINGS"]; return collections.Counter(struct.unpack_from("<h", th, i + 6)[0] for i in range(0, len(th), 10))

TEX_ANIMS = [("BLODGR1", "BLODGR4"), ("SLADRIP1", "SLADRIP3"), ("BLODRIP1", "BLODRIP4"), ("FIREWALA", "FIREWALL"),
             ("GSTFONT1", "GSTFONT3"), ("FIRELAV3", "FIRELAVA"), ("FIREMAG1", "FIREMAG3"), ("FIREBLU1", "FIREBLU2"),
             ("ROCKRED1", "ROCKRED3"), ("BFALL1", "BFALL4"), ("SFALL1", "SFALL4"), ("WFALL1", "WFALL4"), ("DBRAIN1", "DBRAIN4")]
FLAT_ANIMS = [("NUKAGE1", "NUKAGE3"), ("FWATER1", "FWATER4"), ("SWATER1", "SWATER4"), ("LAVA1", "LAVA4"), ("BLOOD1", "BLOOD3"),
              ("RROCK05", "RROCK08"), ("SLIME01", "SLIME04"), ("SLIME05", "SLIME08"), ("SLIME09", "SLIME12")]
flat_order = [n for n in order if cat_of[n] == "flat" and len(by[n]) == 4096]
def with_sequences(names, anims, ordering):
    """An animation needs every frame present and in order, or the engine stops at start-up."""
    names = set(names)
    for a, b in anims:
        if a in ordering and b in ordering:
            seq = ordering[ordering.index(a):ordering.index(b) + 1]
            if names & set(seq): names |= set(seq)
    return names

base = maps[LEVELS[0]]
tex = set(side_textures(base)) & set(texdefs)
for n in list(tex):  # a switch needs its pressed/unpressed partner
    for a, b in (("SW1", "SW2"), ("SW2", "SW1")):
        if n.startswith(a) and b + n[3:] in texdefs: tex.add(b + n[3:])
tex.add("SKY1")
tex = with_sequences(tex, TEX_ANIMS, tex_order)
flats = with_sequences((set(sector_flats(base)) & set(flat_order)) | {"F_SKY1"}, FLAT_ANIMS, flat_order)

# ---------------------------------------------------------------- substitutes for the extra levels
def nearest(name, get, pool, same):
    img, mask = get(name); f = feature(img, mask); best = None
    for cand in pool:
        ci, cm = get(cand)
        if not same(name, cand, mask, cm): continue
        d = float(np.abs(feature(ci, cm) - f).mean()) + (12 if ci.shape[0] != img.shape[0] else 0) + (6 if ci.shape[1] != img.shape[1] else 0)
        if best is None or d < best[0]: best = (d, cand)
    return best[1] if best else None

def tex_rule(name, cand, mask, cmask):
    if (not mask.all()) != (not cmask.all()): return False      # see-through stays see-through
    if name.startswith("SW1") != cand.startswith("SW1"): return False
    if name.startswith("SW2") != cand.startswith("SW2"): return False
    return True
get_flat = lambda n: (np.frombuffer(by[n], np.uint8).reshape(64, 64), np.ones((64, 64), bool))
pool_tex = sorted(tex - {"SKY1"}); pool_flat = sorted(flats - {"F_SKY1"})
tex_sub, flat_sub = {}, {}
def sub_tex(n):
    if n in tex or n == "-" or n not in texdefs: return n
    if n not in tex_sub:
        if n.startswith("SW2") and "SW1" + n[3:] in texdefs:      # keep switch pairs together
            tex_sub[n] = "SW2" + sub_tex("SW1" + n[3:])[3:]
        else:
            tex_sub[n] = nearest(n, compose, pool_tex, tex_rule) or "-"
    return tex_sub[n]
def sub_flat(n):
    if n in flats or n not in by: return n
    if n not in flat_sub: flat_sub[n] = nearest(n, get_flat, pool_flat, lambda *a: True)
    return flat_sub[n]

# Sprites per thing type (first word is what stands in the map; the rest are what it fires or leaves).
T = {1: "PLAY", 2: "PLAY", 3: "PLAY", 4: "PLAY", 11: "", 14: "TFOG", 3004: "POSS", 9: "SPOS", 3001: "TROO BAL1", 3002: "SARG",
     58: "SARG", 3003: "BOSS BAL7", 3005: "HEAD BAL2", 3006: "SKUL", 7: "SPID", 16: "CYBR MISL", 2001: "SHOT SHTG SHTF",
     2002: "MGUN CHGG CHGF", 2003: "LAUN MISG MISF MISL", 2004: "PLAS PLSG PLSF PLSS PLSE", 2005: "CSAW SAWG",
     2006: "BFUG BFGG BFGF BFS1 BFE1 BFE2", 2007: "CLIP", 2048: "AMMO", 2008: "SHEL", 2049: "SBOX", 2010: "ROCK", 2046: "BROK",
     2047: "CELL", 17: "CELP", 8: "BPAK", 2011: "STIM", 2012: "MEDI", 2013: "SOUL", 2014: "BON1", 2015: "BON2", 2018: "ARM1",
     2019: "ARM2", 2022: "PINV", 2023: "PSTR", 2024: "PINS", 2025: "SUIT", 2026: "PMAP", 2045: "PVIS", 5: "BKEY", 6: "YKEY",
     13: "RKEY", 38: "RSKU", 39: "YSKU", 40: "BSKU", 2028: "COLU", 2035: "BAR1 BEXP", 34: "CAND", 35: "CBRA", 44: "TBLU",
     45: "TGRN", 46: "TRED", 55: "SMBT", 56: "SMGT", 57: "SMRT", 48: "ELEC", 30: "COL1", 31: "COL2", 32: "COL3", 33: "COL4",
     36: "COL5", 37: "COL6", 41: "CEYE", 42: "FSKU", 43: "TRE1", 47: "SMIT", 54: "TRE2", 10: "PLAY", 12: "PLAY", 15: "PLAY",
     18: "POSS", 19: "SPOS", 20: "TROO", 21: "SARG", 22: "HEAD", 23: "SKUL", 24: "POL5", 25: "POL1", 26: "POL6", 27: "POL4",
     28: "POL2", 29: "POL3", 49: "GOR1", 50: "GOR2", 51: "GOR3", 52: "GOR4", 53: "GOR5", 59: "GOR2", 60: "GOR4", 61: "GOR3",
     62: "GOR5", 63: "GOR1"}
MONSTER_SUB = {3003: 3002, 3005: 3001, 3006: 3001, 7: 3002, 16: 3002, 58: 3002}   # monsters the base level lacks
# Dead-player decorations become dead zombies, so the player sprite (never seen in single player) is not shipped.
ALWAYS_SUB = {10: 18, 12: 18, 15: 18}
PICKUPS = {5, 6, 13, 38, 39, 40, 8, 2007, 2048, 2008, 2049, 2011, 2012, 2013, 2014, 2015, 2018, 2019, 2022, 2023, 2024, 2025,
           2026, 2045, 2001, 2002, 2035, 14, 11, 1, 2, 3, 4, 3004, 9, 3001, 3002}
base_types = {ALWAYS_SUB.get(t, t) for t in thing_types(base)}
prefixes = set("PISG PISF PUNG PUFF BLUD TFOG".split())
for t in base_types:
    if t not in (1, 2, 3, 4): prefixes.update(T.get(t, "").split())
# Arcade mode places these whatever the campaign levels use.
ARCADE_TYPES = (3004, 9, 3001, 3002, 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2048, 2008, 2049, 2010, 2046, 2047, 17, 2011, 2012, 2018, 2035)
# The whole arsenal, whether or not a campaign level places it (the chainsaw and BFG live in arcade crates).
for t in (2001, 2002, 2003, 2004, 2005, 2006): prefixes.update(T[t].split())
prefixes.update("PUNG PISG PISF SAWG SHTG SHTF CHGG CHGF MISG MISF MISL PLSG PLSF PLSS PLSE BFGG BFGF BFS1 BFE1 BFE2".split())
for t in ARCADE_TYPES: prefixes.update(T[t].split())
thing_stats = collections.Counter()
def sub_thing(t):
    """Returns the type to use, or None to leave the thing out."""
    if t in ALWAYS_SUB: thing_stats["weapons/ammo/corpses swapped"] += 1; t = ALWAYS_SUB[t]
    if t in base_types: return t
    if t in MONSTER_SUB: thing_stats["monsters swapped"] += 1; return sub_thing(MONSTER_SUB[t])
    if t in PICKUPS:
        prefixes.update(T.get(t, "").split()); thing_stats["pickups/keys added"] += 1; return t
    thing_stats["decorations dropped"] += 1; return None

# ---------------------------------------------------------------- write
out = []
def lump(name, data=b""): out.append((name, bytes(data)))

lump("PLAYPAL", by["PLAYPAL"]); lump("COLORMAP", by["COLORMAP"])

report = []
for i, m in enumerate(LEVELS):
    L = dict(maps[m]); tc, fc = side_textures(L), sector_flats(L)
    sd = bytearray(L["SIDEDEFS"])
    for k in range(0, len(sd), 30):
        for o in (4, 12, 20):
            n = name8(sd[k + o:k + o + 8])
            if n != "-": sd[k + o:k + o + 8] = pad8(sub_tex(n))
    sc = bytearray(L["SECTORS"])
    for k in range(0, len(sc), 26):
        for o in (4, 12): sc[k + o:k + o + 8] = pad8(sub_flat(name8(sc[k + o:k + o + 8])))
    th = bytearray()
    for k in range(0, len(L["THINGS"]), 10):
        rec = bytearray(L["THINGS"][k:k + 10]); t = sub_thing(struct.unpack_from("<h", rec, 6)[0])
        if t is None: continue
        struct.pack_into("<h", rec, 6, t); th += rec
    L["SIDEDEFS"], L["SECTORS"], L["THINGS"] = sd, sc, th
    L["REJECT"] = bytes(len(L["REJECT"]))            # only a speed-up; all zeros is valid
    lump(f"E1M{i + 1}")
    for k in ("THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP"): lump(k, L[k])
    swapped = sum(c for n, c in tc.items() if n not in tex and n in texdefs)
    report.append(f"  E1M{i + 1} <- {m}: {len(L['LINEDEFS']) // 14} lines, {swapped}/{sum(tc.values())} wall surfaces re-textured "
                  f"({len([n for n in tc if n not in tex])} textures), {len([n for n in fc if n not in flats])} floor textures swapped")

# an empty slot that arcade mode fills with generated levels
lump("E1M9")
for k in ("THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP"): lump(k)

# textures: one patch each, already composed
kept_tex = [n for n in tex_order if n in tex]
tdir, tbody = [], b""
for i, n in enumerate(kept_tex):
    w, h, _ = texdefs[n]
    tdir.append(4 + 4 * len(kept_tex) + len(tbody))
    tbody += pad8(n) + struct.pack("<ihhihhhhhh", 0, w, h, 0, 1, 0, 0, i, 1, 0)
lump("TEXTURE1", struct.pack("<i", len(kept_tex)) + struct.pack(f"<{len(kept_tex)}i", *tdir) + tbody)
lump("PNAMES", struct.pack("<i", len(kept_tex)) + b"".join(pad8(f"T{i:03d}") for i in range(len(kept_tex))))
tex_raw = 0
for i, n in enumerate(kept_tex):
    img, mask = compose(n); lump(f"T{i:03d}", encode_patch(img, mask)); tex_raw += img.size

# screen graphics the engine loads: status bar, HUD font, title, menu
UI = [n for n in order if cat_of[n] == "ui-graphic" and (
      n.startswith("STCFN") or (n.startswith("ST") and not n.startswith("STFB") and not n.startswith("STPB") and n != "STDISK" and n != "STCDROM")
      or n in ("STFB0", "TITLEPIC", "M_DOOM", "M_SKULL1", "M_SKULL2", "M_PAUSE"))]
for n in UI: lump(n, by[n])

lump("S_START")
kept_sprites = [n for n in order if cat_of[n] == "sprite" and n[:4] in prefixes]
for n in kept_sprites: lump(n, by[n])
lump("S_END")
lump("F_START")
kept_flats = [n for n in flat_order if n in flats]
for n in kept_flats: lump(n, by[n])
lump("F_END")

pos, directory, body = 12, b"", b""
for n, d in out:
    directory += struct.pack("<ii", pos, len(d)) + pad8(n); body += d; pos += len(d)
open(OUT, "wb").write(b"IWAD" + struct.pack("<ii", len(out), pos) + body + directory)

sz = lambda names: sum(len(by[n]) for n in names)
print(f"wrote {OUT}: {pos + len(directory):,} bytes, {len(out)} lumps")
print(f"  textures {len(kept_tex)} ({tex_raw:,} px)   floor textures {len(kept_flats)} ({sz(kept_flats):,})   "
      f"sprites {len(kept_sprites)} frames of {len(prefixes)} ({sz(kept_sprites):,})   screen graphics {len(UI)} ({sz(UI):,})")
print("\n".join(report))
print("  things:", dict(thing_stats))
print("  example texture swaps:", ", ".join(f"{a}->{b}" for a, b in list(tex_sub.items())[:8]))
