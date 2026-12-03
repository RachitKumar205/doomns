"""What each level needs, and what the rest of the time needs: sizes of each slice of the game data."""
import sys, struct, collections
sys.path.insert(0, "tools")
from wad import read_wad, is_map_marker
lumps = read_wad(sys.argv[1]); by = {}; order = []
levels = collections.OrderedDict(); section = None; i = 0; cat = {}
while i < len(lumps):
    n, d = lumps[i]
    if is_map_marker(n):
        if len(lumps[i + 1][1]): levels[n] = dict(lumps[i + 1:i + 11])
        i += 11; continue
    if n in ("S_START", "F_START"): section = n[0]
    elif n in ("S_END", "F_END"): section = None
    else:
        by[n] = d; cat[n] = section or ("wall" if n[0] == "T" and n[1:].isdigit() else "other")
    i += 1
name8 = lambda b: b.split(b"\0")[0].decode("ascii").upper()
tx = by["TEXTURE1"]; ntex = struct.unpack_from("<i", tx)[0]
tex_lump = {name8(tx[off:off + 8]): f"T{i:03d}" for i, off in enumerate(struct.unpack_from(f"<{ntex}i", tx, 4))}
CHAIN = {3004: "POSS", 9: "SPOS", 3001: "TROO BAL1", 3002: "SARG", 2001: "SHOT SHTG SHTF", 2002: "MGUN CHGG CHGF",
         2003: "LAUN MISG MISF MISL", 2004: "PLAS PLSG PLSF PLSS PLSE", 2005: "CSAW SAWG", 2006: "BFUG BFGG BFGF BFS1 BFE1 BFE2",
         2035: "BAR1 BEXP MISL", 2010: "ROCK", 2046: "BROK", 2047: "CELL", 17: "CELP"}
ALWAYS_SPRITES = set("PUNG PISG PISF PUFF BLUD TFOG CLIP".split())
def sprites_for(types):
    need = set(ALWAYS_SPRITES)
    for t in types:
        need.update(CHAIN.get(t, "").split())
    return need
spr = {n: d for n, d in by.items() if cat[n] == "S"}
from buildwad_T import T  # thing type -> sprite names
def level_need(L):
    sd, sc, th = L["SIDEDEFS"], L["SECTORS"], L["THINGS"]
    texs = {name8(sd[i + o:i + o + 8]) for i in range(0, len(sd), 30) for o in (4, 12, 20)} - {"-"}
    for t in list(texs):
        if t.startswith("SW1"): texs.add("SW2" + t[3:])
        if t.startswith("SW2"): texs.add("SW1" + t[3:])
    texs.add("SKY1")
    flats = {name8(sc[i + o:i + o + 8]) for i in range(0, len(sc), 26) for o in (4, 12)} | {"F_SKY1"}
    types = {struct.unpack_from("<h", th, i + 6)[0] for i in range(0, len(th), 10)}
    pre = sprites_for(types)
    for t in types: pre.update(T.get(t, "").split())
    walls = {tex_lump[t] for t in texs if t in tex_lump}
    sp = {n for n in spr if n[:4] in pre}
    level_bytes = sum(len(v) for v in L.values())
    return walls, {f for f in flats if f in by}, sp, level_bytes
size = lambda names: sum(len(by[n]) for n in names)
hud = [n for n in by if cat[n] == "other" and n not in ("TITLEPIC", "M_DOOM", "PLAYPAL", "COLORMAP", "TEXTURE1", "PNAMES")]
print(f"whole data file: walls {size([n for n in by if cat[n]=='wall']):,}  floors {size([n for n in by if cat[n]=='F']):,}  sprites {size(spr):,}  "
      f"hud {size(hud):,}  title {size(['TITLEPIC','M_DOOM']):,}  levels {sum(sum(len(v) for v in L.values()) for L in levels.values()):,}")
allw = set()
for m, L in levels.items():
    w, f, s, lb = level_need(L)
    print(f"{m}: walls {len(w):3} ({size(w):>9,})  floors {len(f):2} ({size(f):>7,})  sprites {len(s):3} ({size(s):>8,})  level {lb:>8,}  "
          f"=> {size(w) + size(f) + size(s) + lb + size(hud):>9,} bytes resident while playing it")
