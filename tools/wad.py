"""Minimal WAD reader and lump categoriser."""
import struct

MAP_LUMPS = ["THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP"]


def read_wad(path):
    data = open(path, "rb").read()
    magic, n, off = struct.unpack_from("<4sii", data, 0)
    assert magic in (b"IWAD", b"PWAD"), magic
    lumps = []
    for i in range(n):
        pos, size, name = struct.unpack_from("<ii8s", data, off + 16 * i)
        lumps.append((name.rstrip(b"\0").decode("ascii"), data[pos:pos + size]))
    return lumps


def is_map_marker(name):
    return (len(name) == 4 and name[0] == "E" and name[2] == "M" and name[1].isdigit() and name[3].isdigit()) or (
        len(name) == 5 and name.startswith("MAP") and name[3:].isdigit())


def categorise(lumps):
    """Yields (name, data, category, map_name)."""
    section, cur_map, map_left = None, None, 0
    for name, data in lumps:
        if is_map_marker(name):
            cur_map, map_left = name, len(MAP_LUMPS)
            yield name, data, "marker", cur_map
            continue
        if map_left and name in MAP_LUMPS:
            map_left -= 1
            yield name, data, "map:" + name, cur_map
            continue
        map_left = 0
        if name in ("S_START", "SS_START"): section = "sprite"
        elif name in ("P_START", "PP_START"): section = "patch"
        elif name in ("F_START", "FF_START"): section = "flat"
        elif name in ("S_END", "SS_END", "P_END", "PP_END", "F_END", "FF_END"):
            section = None
            yield name, data, "marker", None
            continue
        if len(data) == 0:
            yield name, data, "marker", None
        elif section:
            yield name, data, section, None
        elif name.startswith("DS"): yield name, data, "sound", None
        elif name.startswith("DP"): yield name, data, "pcspeaker", None
        elif name.startswith("D_"): yield name, data, "music", None
        elif name.startswith("DEMO"): yield name, data, "demo", None
        elif name in ("PLAYPAL", "COLORMAP", "ENDOOM", "GENMIDI", "DMXGUS", "TEXTURE1", "TEXTURE2", "PNAMES"):
            yield name, data, "sys:" + name, None
        else:
            yield name, data, "ui-graphic", None
