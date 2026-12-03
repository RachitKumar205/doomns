"""One-level cut of Freedoom: what is referenced, and how small each part gets.
usage: experiment.py <wad> <tools dir> <map> <out dir>"""
import sys, os, io, lzma, struct, subprocess, collections
sys.path.insert(0, sys.argv[2])
import numpy as np
from PIL import Image
from wad import read_wad, categorise

WAD, MAP, OUT = sys.argv[1], sys.argv[3], sys.argv[4]
os.makedirs(OUT, exist_ok=True)
xz = lambda b: len(lzma.compress(bytes(b), format=lzma.FORMAT_RAW, filters=[{"id": lzma.FILTER_LZMA2, "preset": 9 | lzma.PRESET_EXTREME, "lc": 0, "lp": 0, "pb": 0}])) if len(b) else 0
xzd = lambda b: len(lzma.compress(bytes(b), preset=9 | lzma.PRESET_EXTREME))
name8 = lambda b: b.split(b"\0")[0].decode("ascii").upper()

lumps = read_wad(WAD)
by, cat_of, maps = {}, {}, collections.defaultdict(dict)
for name, data, cat, m in categorise(lumps):
    if cat.startswith("map:"): maps[m][name] = data
    else:
        by.setdefault(name, data); cat_of.setdefault(name, cat)
L = maps[MAP]
pal = np.frombuffer(by["PLAYPAL"][:768], np.uint8).reshape(256, 3)

# ---------- patches
def decode_patch(d):
    w, h, lo, to = struct.unpack_from("<hhhh", d)
    img = np.zeros((h, w), np.uint8); mask = np.zeros((h, w), bool)
    for x, off in enumerate(struct.unpack_from(f"<{w}i", d, 8)):
        while d[off] != 0xFF:
            top, n = d[off], d[off + 1]
            col = np.frombuffer(d, np.uint8, n, off + 3)
            n2 = max(0, min(n, h - top))
            img[top:top + n2, x] = col[:n2]; mask[top:top + n2, x] = True
            off += n + 4
    return img, mask, (lo, to)

# ---------- textures referenced by the map
pn = by["PNAMES"]; pnames = [name8(pn[4 + 8*i:12 + 8*i]) for i in range(struct.unpack_from("<i", pn)[0])]
texdefs = {}
for tl in ("TEXTURE1", "TEXTURE2"):
    t = by.get(tl)
    if not t: continue
    for off in struct.unpack_from(f"<{struct.unpack_from('<i', t)[0]}i", t, 4):
        w, h = struct.unpack_from("<hh", t, off + 12); pc = struct.unpack_from("<h", t, off + 20)[0]
        texdefs[name8(t[off:off + 8])] = (w, h, [struct.unpack_from("<hhh", t, off + 22 + 10*i) for i in range(pc)])
tex = set()
sd = L["SIDEDEFS"]
for i in range(0, len(sd), 30):
    for o in (4, 12, 20):
        n = name8(sd[i + o:i + o + 8])
        if n != "-": tex.add(n)
for n in list(tex):  # a switch needs its pressed/unpressed partner
    for a, b in (("SW1", "SW2"), ("SW2", "SW1")):
        if n.startswith(a) and b + n[3:] in texdefs: tex.add(b + n[3:])
tex.add("SKY" + MAP[1])
tex &= set(texdefs)

def compose(name):
    w, h, ps = texdefs[name]
    img = np.zeros((h, w), np.uint8); mask = np.zeros((h, w), bool)
    for ox, oy, pi in ps:
        p, m, _ = decode_patch(by[pnames[pi]])
        ph, pw = p.shape
        x0, y0 = max(ox, 0), max(oy, 0); x1, y1 = min(ox + pw, w), min(oy + ph, h)
        if x1 <= x0 or y1 <= y0: continue
        sub, subm = p[y0 - oy:y1 - oy, x0 - ox:x1 - ox], m[y0 - oy:y1 - oy, x0 - ox:x1 - ox]
        img[y0:y1, x0:x1][subm] = sub[subm]; mask[y0:y1, x0:x1] |= subm
    return img, mask
textures = {n: compose(n) for n in sorted(tex)}
used_patches = {pnames[p[2]] for n in tex for p in texdefs[n][2]}

# ---------- flats
flats = set()
sc = L["SECTORS"]
for i in range(0, len(sc), 26):
    flats.add(name8(sc[i + 4:i + 12])); flats.add(name8(sc[i + 12:i + 20]))
flats = {f for f in flats if f in by and len(by[f]) == 4096}
flat_imgs = {f: (np.frombuffer(by[f], np.uint8).reshape(64, 64), np.ones((64, 64), bool)) for f in sorted(flats)}

# ---------- sprites for the things actually placed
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
prefixes = set("PLAY PISG PISF PUNG PUFF BLUD TFOG IFOG".split())
th = L["THINGS"]; counts = collections.Counter(struct.unpack_from("<h", th, i + 6)[0] for i in range(0, len(th), 10))
unknown = [t for t in counts if t not in T]
for t in counts: prefixes.update(T.get(t, "").split())
sprites = {n: decode_patch(d)[:2] for n, d in by.items() if cat_of[n] == "sprite" and n[:4] in prefixes}

# ---------- UI kept: status bar, HUD font, menu
ui = {n: decode_patch(d)[:2] for n, d in by.items() if cat_of[n] == "ui-graphic" and (n.startswith("ST") or n.startswith("M_") or n.startswith("AMMNUM"))}

# ---------- atlas + lossy codecs
def atlas(items, width=1024):
    items = sorted(items.items(), key=lambda kv: (-kv[1][0].shape[0], kv[0]))
    x = y = rowh = 0; place = []
    for n, (img, m) in items:
        h, w = img.shape
        if x + w > width: x, y, rowh = 0, y + rowh, 0
        place.append((n, x, y)); x += w; rowh = max(rowh, h)
    H = y + rowh; H += H & 1
    idx = np.zeros((H, width), np.uint8); mask = np.zeros((H, width), bool)
    for (n, x, y), (_, (img, m)) in zip(place, items):
        h, w = img.shape; idx[y:y + h, x:x + w] = img; mask[y:y + h, x:x + w] = m
    return idx, mask

def fill_holes(rgb, mask):
    """Spread edge colours into transparent areas so the codec doesn't spend bits on hard cut-outs."""
    rgb = rgb.astype(np.float32); known = mask.copy()
    for _ in range(12):
        if known.all(): break
        acc = np.zeros_like(rgb); cnt = np.zeros(known.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            k = np.roll(known, (dy, dx), (0, 1)); acc += np.roll(rgb, (dy, dx), (0, 1)) * k[..., None]; cnt += k
        new = (~known) & (cnt > 0)
        rgb[new] = acc[new] / cnt[new][:, None]; known |= new
    rgb[~known] = rgb[known].mean(0) if known.any() else 0
    return rgb.astype(np.uint8)

def requant(rgb):
    flat = rgb.reshape(-1, 3).astype(np.int32); out = np.empty(len(flat), np.uint8)
    for i in range(0, len(flat), 65536):
        d = ((flat[i:i + 65536, None, :] - pal[None].astype(np.int32)) ** 2).sum(2); out[i:i + 65536] = d.argmin(1)
    return out.reshape(rgb.shape[:2])

def psnr(a, b, mask):
    e = ((a.astype(np.float32) - b.astype(np.float32)) ** 2)[mask].mean()
    return 99 if e == 0 else 10 * np.log10(255 * 255 / e)

def try_codecs(label, items):
    if not items: return {}
    idx, mask = atlas(items)
    rgb = pal[idx]; filled = fill_holes(rgb, mask)
    raw = sum(i.size for i, _ in items.values())
    png = f"{OUT}/{label}.png"; Image.fromarray(filled).save(png)
    maskbits = xz(np.packbits(mask).tobytes()) if not mask.all() else 0
    res = {"raw": raw, "idx.xz": xzd(idx.tobytes()), "mask": maskbits}
    H, W = rgb.shape[:2]
    for scale in (1, 2):
        src = Image.fromarray(filled)
        if scale > 1: src = src.resize((W // scale, (H // scale + 1) & ~1), Image.LANCZOS)
        spng = f"{OUT}/{label}-s{scale}.png"; src.save(spng)
        def score(dec):
            dec = dec.convert("RGB")
            if scale > 1: dec = dec.resize((W, H), Image.BILINEAR)
            return psnr(pal[requant(np.array(dec))], rgb, mask)
        for q in (30, 50):
            buf = io.BytesIO(); src.save(buf, "WEBP", quality=q, method=6)
            res[f"s{scale} webp{q}"] = (len(buf.getvalue()), score(Image.open(io.BytesIO(buf.getvalue()))))
        for crf in (50, 42, 34):
            av = f"{OUT}/{label}-s{scale}-{crf}.avif"; back = av + ".png"
            r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", spng, "-c:v", "libsvtav1", "-crf", str(crf), "-preset", "2",
                                "-svtav1-params", "tune=0", "-pix_fmt", "yuv420p", "-frames:v", "1", av], capture_output=True)
            if r.returncode: print(r.stderr.decode()[:300]); continue
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", av, back], check=True)
            res[f"s{scale} av1-{crf}"] = (os.path.getsize(av), score(Image.open(back)))
    return res

print(f"== {MAP}: {len(textures)} textures ({len(used_patches)} patches), {len(flats)} flats, {len(sprites)} sprite frames "
      f"({len(prefixes)} sprites), {len(ui)} UI images; unknown thing types: {unknown}")
for label, items in (("textures", textures), ("flats", flat_imgs), ("sprites", sprites), ("ui", ui)):
    r = try_codecs(label, items)
    print(f"{label:9} raw {r['raw']:>9,}  lossless xz {r['idx.xz']:>8,}  mask {r['mask']:>6,} | " +
          "".join(f"\n      {k:12} {v[0]:>8,}  {v[1]:.1f} dB" for k, v in r.items() if isinstance(v, tuple)))

# ---------- map geometry: split records into per-field streams, delta, then LZMA
def columns(data, fmt, delta=()):
    n = struct.calcsize(fmt); rows = [struct.unpack_from(fmt, data, i) for i in range(0, len(data) - n + 1, n)]
    out = b""
    for c in range(len(rows[0])):
        col = [r[c] for r in rows]
        if isinstance(col[0], bytes): out += b"".join(col); continue
        a = np.array(col, np.int64)
        if c in delta: a = np.diff(a, prepend=0)
        a = a.astype(np.int16).view(np.uint8).reshape(-1, 2)
        out += a[:, 0].tobytes() + a[:, 1].tobytes()
    return out
core = {"THINGS": ("<hhhhh", (0, 1)), "LINEDEFS": ("<hhhhhhh", (0, 1, 5, 6)), "SIDEDEFS": ("<hh8s8s8sh", (5,)),
        "VERTEXES": ("<hh", (0, 1)), "SECTORS": ("<hh8s8shhh", ())}
bsp = {"SEGS": ("<hhhhhh", (0, 1, 3)), "SSECTORS": ("<hh", (1,)), "NODES": "<" + "h" * 14}
c_raw = b"".join(L[k] for k in core); c_cols = b"".join(columns(L[k], *core[k]) for k in core)
b_raw = b"".join(L[k] for k in bsp)
b_cols = columns(L["SEGS"], *bsp["SEGS"]) + columns(L["SSECTORS"], *bsp["SSECTORS"]) + columns(L["NODES"], bsp["NODES"], ())
print(f"map core  raw {len(c_raw):>9,}  xz {xzd(c_raw):>7,}  split+delta+lzma {xz(c_cols):>7,}")
print(f"map bsp   raw {len(b_raw):>9,}  xz {xzd(b_raw):>7,}  split+delta+lzma {xz(b_cols):>7,}   (REJECT/BLOCKMAP {len(L['REJECT']) + len(L['BLOCKMAP']):,} bytes dropped, rebuilt in browser)")
