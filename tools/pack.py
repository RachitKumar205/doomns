"""Packs the cut-down data file, the engine and the game-logic code into one bundle: the bytes that get
split across DNS records. Reports each part's size against the record budget.
usage: pack.py <cut doom.wad> <freedoom1.wad> <tools dir> <engine doom.wasm> <out dir>
The matching unpacker is web/unpack.js. meta.needs is the index of which parts each level needs."""
import sys, os, lzma, gzip, json, struct, subprocess, collections
sys.path.insert(0, sys.argv[3])
import numpy as np
from PIL import Image
from wad import read_wad, categorise, is_map_marker
from maskcoder import encode_mask

CUT, FREEDOOM, TOOLS, ENGINE, OUT = sys.argv[1:6]
ROOT = os.path.dirname(os.path.abspath(TOOLS))
os.makedirs(OUT, exist_ok=True)
RECORD_BYTES, RECORDS = 1620, 190     # 1,620 bytes = 2,025 Z85 characters + quotes = 2,048, Cloudflare's TXT limit
SHEET_WIDTH = 1024
SOUND_RATE = 12000
SOUNDS = ("PISTOL SHOTGN SGCOCK PUNCH DOROPN DORCLS SWTCHN SWTCHX ITEMUP WPNUP PLPAIN PLDETH OOF NOWAY BAREXP "
          "POSIT1 PODTH1 POPAIN BGSIT1 BGDTH1 FIRSHT FIRXPL CLAW SGTSIT SGTATK SGTDTH DMPAIN PSTART PSTOP STNMOV TELEPT GETPOW SLOP "
          "POSIT2 POSIT3 PODTH2 PODTH3 BGSIT2 BGDTH2 POSACT BGACT DMACT PDIEHI "
          "SAWUP SAWIDL SAWFUL SAWHIT RLAUNC RXPLOD PLASMA BFG").split()
# Long tails cost bytes and nobody hears them under gunfire.
MAX_SOUND_SECONDS = 1.6

def squeeze(b):
    """LZMA, single-stream format; the page's decoder is told the unpacked length separately."""
    return lzma.compress(bytes(b), format=lzma.FORMAT_ALONE, preset=9 | lzma.PRESET_EXTREME)

lumps = read_wad(CUT)
by = dict(lumps)
pal = np.frombuffer(by["PLAYPAL"][:768], np.uint8).reshape(256, 3)

def decode_patch(d):
    w, h, lo, to = struct.unpack_from("<hhhh", d)
    img = np.zeros((h, w), np.uint8); mask = np.zeros((h, w), bool)
    for x, off in enumerate(struct.unpack_from(f"<{w}i", d, 8)):
        while d[off] != 0xFF:
            top, n = d[off], d[off + 1]
            n2 = max(0, min(n, h - top))
            img[top:top + n2, x] = np.frombuffer(d, np.uint8, n, off + 3)[:n2]; mask[top:top + n2, x] = True
            off += n + 4
    return img, mask, (lo, to)

# ---- sort the cut-down file's lumps into kinds
walls, flats, sprites, screens, hud, levels = {}, {}, {}, {}, {}, []
section, i = None, 0
while i < len(lumps):
    n, d = lumps[i]
    if is_map_marker(n):
        if len(lumps[i + 1][1]): levels.append(dict(lumps[i + 1:i + 11]))     # the empty arcade slot is skipped
        i += 11; continue
    if n in ("S_START", "F_START"): section = n[0]
    elif n in ("S_END", "F_END"): section = None
    elif section == "S": sprites[n] = decode_patch(d)
    elif section == "F": flats[n] = (np.frombuffer(d, np.uint8).reshape(64, 64), np.ones((64, 64), bool), (0, 0))
    elif len(n) == 4 and n[0] == "T" and n[1:].isdigit(): walls[n] = decode_patch(d)
    elif n in ("TITLEPIC", "M_DOOM"): screens[n] = decode_patch(d)
    elif n not in ("PLAYPAL", "COLORMAP", "TEXTURE1", "PNAMES"): hud[n] = decode_patch(d)
    i += 1

parts = collections.OrderedDict()      # name -> (bytes, unpacked length, label)
meta = {"levels": len(levels)}
def part(name, data, unpacked, label): parts[name] = (bytes(data), unpacked, label)

# ---- the page itself goes first, so the loader can fetch just the first few records and show it
# The page is drawn in the game's own look: its fonts (STCFN for text, STTNUM for the status bar's big red digits),
# the menu skull, the status bar's recessed stone and a floor texture, all taken from the game data at build time.
import base64, io
def png_uri(rgba):
    buf = io.BytesIO(); Image.fromarray(rgba, "RGBA" if rgba.shape[2] == 4 else "RGB").save(buf, "PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
def page_assets(path):
    sets = {"g": {chr(int(n[5:])): n for n in hud if n.startswith("STCFN")},
            "n": {**{str(d): f"STTNUM{d}" for d in range(10)}, "%": "STTPRCNT", "-": "STTMINUS"},
            "skull": {"0": "M_SKULL1", "1": "M_SKULL2"}}
    pieces = [(k, ch, hud[n]) for k, m in sets.items() for ch, n in sorted(m.items())]
    W = sum(img.shape[1] + 1 for _, _, (img, _, _) in pieces); H = max(img.shape[0] for _, _, (img, _, _) in pieces)
    atlas = np.zeros((H, W, 4), np.uint8); out = {k: {} for k in sets}; x = 0
    for k, ch, (img, m, _) in pieces:
        h, w = img.shape
        atlas[:h, x:x + w, :3][m] = pal[img][m]; atlas[:h, x:x + w, 3][m] = 255
        out[k][ch] = [x, 0, w, h]; x += w + 1
    stbar = hud["STBAR"][0]
    stone = pal[stbar[3:19, 3:43]]                       # inside of the status bar's AMMO box: recessed stone
    floor = pal[flats["AQF054"][0]] if "AQF054" in flats else pal[next(iter(flats.values()))[0]]
    assets = {"atlas": png_uri(atlas), **out, "stone": png_uri(stone), "floor": png_uri(floor)}
    open(path, "w").write(json.dumps(assets, separators=(",", ":")))
page_assets(f"{OUT}/page-assets.json")
web = lambda what: subprocess.run(["node", os.path.join(ROOT, "tools", "webbuild.mjs"), what], capture_output=True, check=True, cwd=ROOT,
                                  env={**os.environ, "PAGE_ASSETS": os.path.abspath(f"{OUT}/page-assets.json")}).stdout
page = web("page")
part("page.html", gzip.compress(page, 9, mtime=0), len(page), "this page: HTML, styles and script")

raw_engine = open(ENGINE, "rb").read()
part("engine", squeeze(raw_engine), len(raw_engine), "engine")
part("palette", by["PLAYPAL"][:768], 768, "palette")

# ---- what each scene needs. Scenes: the four campaign levels and arcade mode.
name8 = lambda b: b.split(b"\0")[0].decode("ascii").upper()
tx = by["TEXTURE1"]; ntex = struct.unpack_from("<i", tx)[0]
meta["textures"] = [name8(tx[off:off + 8]) for off in struct.unpack_from(f"<{ntex}i", tx, 4)]
tex_lump = {t: f"T{i:03d}" for i, t in enumerate(meta["textures"])}
SKY = ("SKY1", "F_SKY1")
LIQUID = ("NUKAGE", "WATER", "LAVA", "BLOOD", "SLIME")

def level_art(L):
    sd, sc = L["SIDEDEFS"], L["SECTORS"]
    texs = {name8(sd[i + o:i + o + 8]) for i in range(0, len(sd), 30) for o in (4, 12, 20)} - {"-"}
    for t in list(texs):                       # switches need both faces
        for a_, b_ in (("SW1", "SW2"), ("SW2", "SW1")):
            if t.startswith(a_) and b_ + t[3:] in tex_lump: texs.add(b_ + t[3:])
    texs.add("SKY1")
    fl = {name8(sc[i + o:i + o + 8]) for i in range(0, len(sc), 26) for o in (4, 12)} | {"F_SKY1"}
    return {tex_lump[t] for t in texs if t in tex_lump} | {f for f in fl if f in flats}
def anim_closure(names):
    """Animated textures need every frame resident: TEXTURE1 order and flat order hold them in sequence."""
    out = set(names)
    seqs = [("BLODGR1", "BLODGR4"), ("SLADRIP1", "SLADRIP3"), ("BLODRIP1", "BLODRIP4"), ("FIREWALA", "FIREWALL"), ("GSTFONT1", "GSTFONT3"),
            ("FIRELAV3", "FIRELAVA"), ("FIREMAG1", "FIREMAG3"), ("FIREBLU1", "FIREBLU2"), ("ROCKRED1", "ROCKRED3"), ("BFALL1", "BFALL4"),
            ("SFALL1", "SFALL4"), ("WFALL1", "WFALL4"), ("DBRAIN1", "DBRAIN4")]
    tnames = meta["textures"]
    for a_, b_ in seqs:
        if a_ in tnames and b_ in tnames:
            seq = [tex_lump[t] for t in tnames[tnames.index(a_):tnames.index(b_) + 1]]
            if out & set(seq): out |= set(seq)
    forder = [n for n in flats]
    for a_, b_ in (("NUKAGE1", "NUKAGE3"), ("FWATER1", "FWATER4"), ("SWATER1", "SWATER4"), ("LAVA1", "LAVA4"), ("BLOOD1", "BLOOD3"),
                   ("RROCK05", "RROCK08"), ("SLIME01", "SLIME04"), ("SLIME05", "SLIME08"), ("SLIME09", "SLIME12")):
        if a_ in forder and b_ in forder:
            seq = forder[forder.index(a_):forder.index(b_) + 1]
            if out & set(seq): out |= set(seq)
    return out
scenes = {f"{i + 1}": anim_closure(level_art(L)) for i, L in enumerate(levels)}

# Arcade builds from a small palette: the plain walls and floors the campaign levels share most, plus one switch.
uses = collections.Counter(n for need in scenes.values() for n in need)
plain_wall = lambda n: n in walls and walls[n][1].all() and walls[n][0].shape[0] == 128 and walls[n][0].shape[1] >= 64 and not meta["textures"][int(n[1:])].startswith(("SW", "SKY"))
arc_walls = sorted((n for n in walls if plain_wall(n)), key=lambda n: (-uses[n], n))[:10]
arc_flats = sorted((n for n in flats if not n.startswith(LIQUID) and n != "F_SKY1"), key=lambda n: (-uses[n], n))[:6]
sw = sorted((t for t in meta["textures"] if t.startswith("SW1") and "SW2" + t[3:] in tex_lump), key=lambda t: (-uses[tex_lump[t]], t))[:1]
arc_sw = [tex_lump[t] for t in sw] + [tex_lump["SW2" + t[3:]] for t in sw]
scenes["arcade"] = set(arc_walls) | set(arc_flats) | set(arc_sw) | {tex_lump["SKY1"], "F_SKY1"}
meta["arcade"] = {"walls": [meta["textures"][int(n[1:])] for n in arc_walls], "flats": arc_flats, "switches": sw}

# ---- art groups: walls and floors grouped by which scenes use them; tiny groups merged into a neighbour
art = {**walls, **flats}
sig = {n: frozenset(k for k, need in scenes.items() if n in need) for n in art}
groups = collections.defaultdict(set)
for n, s_ in sig.items():
    groups[s_].add(n)
px = lambda names: sum(art[n][0].size for n in names)
MIN_PX = int(os.environ.get("MIN_GROUP_PX", 60000))
while True:
    small = [g for g in groups if px(groups[g]) < MIN_PX]
    if not small or len(groups) == 1: break
    g = min(small, key=lambda g: px(groups[g]))
    def waste(h):  # bytes some scene would load without needing
        return px(groups[g]) * len(h - g) + px(groups[h]) * len(g - h)
    h = min((h for h in groups if h != g), key=waste)
    merged = groups.pop(g) | groups.pop(h)
    groups[g | h] |= merged

# ---- sprite groups: monsters, each weapon's on-screen hands, and everything else (always needed in play)
WEAPON_HANDS = {2: "SHTG SHTF", 3: "CHGG CHGF", 4: "MISG MISF MISL", 5: "PLSG PLSF PLSS PLSE", 6: "BFGG BFGF BFS1 BFE1 BFE2", 7: "SAWG"}
MONSTERS = "POSS SPOS TROO BAL1 SARG"
sgroups = {f"s.w{w}": set(v.split()) for w, v in WEAPON_HANDS.items()}
sgroups["s.monsters"] = set(MONSTERS.split())
claimed = set().union(*sgroups.values())
sgroups["s.common"] = {n[:4] for n in sprites} - claimed
PICKUP_WEAPON = {2001: 2, 2002: 3, 2003: 4, 2004: 5, 2006: 6, 2005: 7, 9: 2}   # a shotgun guy drops a shotgun
MONSTER_TYPES = (3004, 9, 3001, 3002)
meta["weaponGroups"] = {str(w): f"s.w{w}" for w in WEAPON_HANDS}
def sprite_needs(types):
    out = {"s.common"}
    if any(t in MONSTER_TYPES for t in types): out.add("s.monsters")
    for t in types:
        if t in PICKUP_WEAPON: out.add(f"s.w{PICKUP_WEAPON[t]}")
    return out
meta["thingGroups"] = {"monsters": list(MONSTER_TYPES), "pickups": {str(t): f"s.w{w}" for t, w in PICKUP_WEAPON.items()}}

# ---- image sheets through AV1 (decoded for free by the browser). Each group is its own sheet, stored without
# its AVIF container (rebuilt by the page from a fixed template), with its see-through shapes appended.
def sheet(items):
    order = sorted(items, key=lambda n: (-items[n][0].shape[0], n))
    width = min(SHEET_WIDTH, max(64, sum(items[n][0].shape[1] for n in order)))
    width = (width + 7) & ~7
    x = y = rowh = 0; place = {}
    for n in order:
        h, w = items[n][0].shape
        if x + w > width: x, y, rowh = 0, y + rowh, 0
        place[n] = (x, y); x += w; rowh = max(rowh, h)
    H = (y + rowh + 1) & ~1
    idx = np.zeros((H, width), np.uint8); mask = np.zeros((H, width), bool); region = np.zeros((H, width), bool)
    for n in order:
        img, m, _ = items[n]; h, w = img.shape; px_, py = place[n]
        idx[py:py + h, px_:px_ + w] = img; mask[py:py + h, px_:px_ + w] = m
        if not m.all(): region[py:py + h, px_:px_ + w] = True      # only images with see-through parts need their shape stored
    return idx, mask, region, order, width

def fill_holes(rgb, mask):
    """Spread edge colours into see-through areas so the codec doesn't spend bits on hard cut-outs."""
    rgb = rgb.astype(np.float32); known = mask.copy()
    for _ in range(16):
        if known.all(): break
        acc = np.zeros_like(rgb); cnt = np.zeros(known.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            k = np.roll(known, (dy, dx), (0, 1)); acc += np.roll(rgb, (dy, dx), (0, 1)) * k[..., None]; cnt += k
        new = (~known) & (cnt > 0)
        rgb[new] = acc[new] / cnt[new][:, None]; known |= new
    rgb[~known] = rgb[known].mean(0) if known.any() else 0
    return rgb.astype(np.uint8)

AVIF_TEMPLATE = None
def av1(label, idx, mask, crf):
    """Returns (av1C 4 bytes, AV1 data), checking the page's container rebuild gives back ffmpeg's exact file."""
    global AVIF_TEMPLATE
    png, out = f"{OUT}/{label}.png", f"{OUT}/{label}.avif"
    Image.fromarray(fill_holes(pal[idx], mask)).save(png)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", png, "-c:v", "libsvtav1", "-crf", str(crf), "-preset", "2",
                    "-svtav1-params", "tune=0",
                    # say exactly which colour maths was used, so every browser decodes to the same RGB
                    "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709", "-color_primaries", "bt709",
                    "-color_trc", "iec61966-2-1", "-color_range", "tv", "-pix_fmt", "yuv420p", "-frames:v", "1", out], check=True, stderr=subprocess.DEVNULL)
    f = open(out, "rb").read()
    head = f[:289]; assert f[281:289][4:] == b"mdat", "unexpected AVIF layout"
    av1c = f[head.index(b"av1C") + 4: head.index(b"av1C") + 8]
    data = f[289:]
    rebuilt = build_avif(idx.shape[1], idx.shape[0], av1c, data)
    assert rebuilt == f, f"{label}: container rebuild differs"
    if AVIF_TEMPLATE is None: AVIF_TEMPLATE = head
    return av1c, data

def build_avif(w, h, av1c, data):
    """Mirror of the page's rebuild (web/unpack.js): the 289-byte container ffmpeg writes, with this image's numbers."""
    t = bytearray(AVIF_TEMPLATE or open(f"{OUT}/_template.bin", "rb").read())
    i = t.index(b"ispe") + 8; struct.pack_into(">II", t, i, w, h)
    i = t.index(b"av1C") + 4; t[i:i + 4] = av1c
    i = t.index(b"iloc") + 22; struct.pack_into(">I", t, i, len(data))   # extent length
    struct.pack_into(">I", t, 281, len(data) + 8)
    return bytes(t) + data

if not os.path.exists(f"{OUT}/_template.bin"):
    # first run: take the template from a throwaway encode
    Image.fromarray(np.zeros((8, 8, 3), np.uint8)).save(f"{OUT}/_t.png")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", f"{OUT}/_t.png", "-c:v", "libsvtav1", "-crf", "50", "-preset", "8",
                    "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709", "-color_primaries", "bt709",
                    "-color_trc", "iec61966-2-1", "-color_range", "tv", "-pix_fmt", "yuv420p", "-frames:v", "1", f"{OUT}/_t.avif"], check=True, stderr=subprocess.DEVNULL)
    open(f"{OUT}/_template.bin", "wb").write(open(f"{OUT}/_t.avif", "rb").read()[:289])
AVIF_TEMPLATE = open(f"{OUT}/_template.bin", "rb").read()
meta["avif"] = list(AVIF_TEMPLATE)

meta["groups"] = {}
def image_group(name, items, crf, label):
    idx, mask, region, order, width = sheet(items)
    av1c, data = av1(name, idx, mask, crf)
    shapes = encode_mask(mask, region) if region.any() else b""
    part(name, av1c + struct.pack("<I", len(data)) + data + shapes, 0, label)
    meta["groups"][name] = {"width": width, "height": idx.shape[0],
                            "items": [[n, items[n][0].shape[1], items[n][0].shape[0], *items[n][2], int(items[n][1].all())] for n in order]}

image_group("title", screens, 42, "title picture and logo")
art_names = {}
for k, (s_, names) in enumerate(sorted(groups.items(), key=lambda kv: (-len(kv[0]), sorted(kv[0])))):
    gname = f"a.{k}"
    art_names[gname] = names
    image_group(gname, {n: art[n] for n in names}, int(os.environ.get("WALL_CRF", 42)), f"walls and floors for {', '.join(sorted(s_)) or 'nothing'} ({len(names)} images)")
for gname, prefixes in sgroups.items():
    items = {n: sprites[n] for n in sprites if n[:4] in prefixes}
    if items: image_group(gname, items, int(os.environ.get("SPRITE_CRF", 52)), f"sprites: {gname[2:]} ({len(items)} images)")
meta["flats"] = list(flats)                     # lump order of floors
meta["sprites"] = list(sprites)                 # lump order of sprites

# The index of what to load when: per campaign level, the parts it needs (sprites for its things are added below).
def art_groups_for(need): return sorted(g for g, names in art_names.items() if names & need)
meta["needs"] = {}
for k, L in enumerate(levels):
    th = L["THINGS"]; types = {struct.unpack_from("<h", th, i + 6)[0] for i in range(0, len(th), 10)}
    meta["needs"][str(k + 1)] = art_groups_for(scenes[str(k + 1)]) + sorted(sprite_needs(types)) + [f"level.{k + 1}"]
meta["arcade"]["groups"] = art_groups_for(scenes["arcade"])

# ---- status bar, HUD font and menu text: small and sharp-edged, kept exact
pixels, hmask, hitems = bytearray(), bytearray(), []
for n, (img, m, (lo, to)) in hud.items():
    pixels += img.T[m.T].tobytes(); hmask += np.packbits(m.T).tobytes()
    hitems.append([n, img.shape[1], img.shape[0], lo, to])
meta["hud"] = hitems
part("hud.pixels", squeeze(pixels), len(pixels), f"status bar, font, menu ({len(hud)} images, exact)")
part("hud.mask", squeeze(hmask), len(hmask), "status bar, font, menu shapes")

# ---- maps: merge identical wall definitions, turn texture names into numbers, one stream per field
def pack_map(L):
    sd = L["SIDEDEFS"]; rows = [sd[i:i + 30] for i in range(0, len(sd), 30)]
    uniq = {r: i for i, r in enumerate(dict.fromkeys(rows))}
    names = sorted({r[o:o + 8] for r in uniq for o in (4, 12, 20)}); ni = {n: i for i, n in enumerate(names)}
    assert len(names) < 256
    cols = [bytearray() for _ in range(6)]
    for r in uniq:
        cols[0] += r[0:2]; cols[1] += r[2:4]; cols[5] += r[28:30]
        for k, o in enumerate((4, 12, 20)): cols[2 + k].append(ni[r[o:o + 8]])
    remap = [uniq[r] for r in rows]; ld = bytearray(L["LINEDEFS"])
    for i in range(0, len(ld), 14):
        for o in (10, 12):
            v = struct.unpack_from("<H", ld, i + o)[0]
            if v != 0xFFFF: struct.pack_into("<H", ld, i + o, remap[v])
    split = lambda b, n: b"".join(bytes(b[k::n]) for k in range(n))
    sc = L["SECTORS"]; fl = sorted({sc[i + o:i + o + 8] for i in range(0, len(sc), 26) for o in (4, 12)}); fi = {n: i for i, n in enumerate(fl)}
    assert len(fl) < 256
    secs = bytearray()
    for i in range(0, len(sc), 26): secs += sc[i:i + 4] + bytes((fi[sc[i + 4:i + 12]], fi[sc[i + 12:i + 20]])) + sc[i + 20:i + 26]
    head = struct.pack("<7H", len(L["THINGS"]) // 10, len(ld) // 14, len(L["VERTEXES"]) // 4, len(secs) // 12, len(names), len(fl), len(uniq))
    return (head + split(L["THINGS"], 10) + split(ld, 14) + split(L["VERTEXES"], 4) + split(secs, 12) + b"".join(names) + b"".join(fl)
            + b"".join(bytes(c) for c in cols))
for k, L in enumerate(levels):
    blob = pack_map(L)
    part(f"level.{k + 1}", squeeze(blob), len(blob), f"level {k + 1} layout")

# ---- sounds: one Opus stream at 6 kbps, cut apart again by the page
pcm, table = b"", []
src = {n[2:]: d for n, d, cat, _ in categorise(read_wad(FREEDOOM)) if cat == "sound"}
for n in SOUNDS:
    d = src[n]; fmt, rate, cnt = struct.unpack_from("<HHI", d)
    a = np.frombuffer(d[8 + 16:8 + cnt - 16], np.uint8).astype(np.float32); k = max(1, round(len(a) * SOUND_RATE / rate))
    k = min(k, int(MAX_SOUND_SECONDS * SOUND_RATE))
    full = max(1, round(len(a) * SOUND_RATE / rate))
    a = np.interp(np.linspace(0, len(a) - 1, full), np.arange(len(a)), a)[:k]
    a = (a - 128) * np.minimum(1, np.linspace(k / SOUND_RATE, 0, k) / 0.15) + 128      # fade the cut end over 150 ms
    pcm += a.astype(np.uint8).tobytes()
    table.append([n.lower(), k])
meta["sounds"] = {"rate": SOUND_RATE, "items": table}
open(f"{OUT}/sfx.u8", "wb").write(pcm)
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "u8", "-ar", str(SOUND_RATE), "-ac", "1", "-i", f"{OUT}/sfx.u8", "-c:a", "libopus",
                "-b:a", "6k", "-vbr", "on", "-frame_duration", "60", "-application", "audio", f"{OUT}/sfx.ogg"], check=True)
part("sounds", open(f"{OUT}/sfx.ogg", "rb").read(), 0, f"sounds ({len(SOUNDS)}, Opus 6 kbps)")

# ---- stage two: the unpacker, decoders, BSP builder, arcade generator and engine glue, as one module.
# Gzip, because the browser unpacks it with its own decompressor.
mini = web("game")
part("game.js", gzip.compress(mini, 9, mtime=0), len(mini), "stage two: unpacker, BSP builder, level generator, engine glue")

mj = json.dumps(meta, separators=(",", ":")).encode()
part("meta", squeeze(mj), len(mj), "names and sizes")

# ---- bundle: part count, then per part (name[12], packed length, unpacked length), then the data
# Order: the page, then the code that unpacks everything, then the data, so the page can start
# decoding each part as soon as it lands instead of waiting for the end.
FIRST = ["page.html", "game.js", "meta", "palette", "engine", "hud.pixels", "hud.mask", "title"]
parts = collections.OrderedDict(sorted(parts.items(), key=lambda kv: FIRST.index(kv[0]) if kv[0] in FIRST else len(FIRST)))
index = struct.pack("<I", len(parts)) + b"".join(n.encode().ljust(12, b"\0") + struct.pack("<II", len(d), u) for n, (d, u, _) in parts.items())
bundle = index + b"".join(d for d, _, _ in parts.values())
open(f"{OUT}/bundle.bin", "wb").write(bundle)

total = len(bundle); budget = RECORD_BYTES * (RECORDS - 1)
for n, (d, u, label) in parts.items(): print(f"  {label:62}{len(d):>9,}")
print(f"  {'index':62}{len(index):>9,}")
print(f"  {'TOTAL':62}{total:>9,}   = {-(-total // RECORD_BYTES) + 1} records (budget {RECORDS}: {budget:,} bytes, {budget - total:+,} to spare)")
