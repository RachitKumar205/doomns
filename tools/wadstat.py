import sys, lzma, zlib, collections
sys.path.insert(0, sys.argv[2])
from wad import read_wad, categorise

lumps = read_wad(sys.argv[1])
cats = collections.defaultdict(lambda: [0, 0, bytearray()])
for name, data, cat, m in categorise(lumps):
    key = "map" if cat.startswith("map:") else cat
    c = cats[key]; c[0] += 1; c[1] += len(data); c[2] += data
tot = sum(c[1] for c in cats.values())
print(f"{'category':14}{'lumps':>7}{'raw':>12}{'%':>6}{'gzip-9':>11}{'xz-9e':>11}")
tg = tx = 0
for k, (n, sz, blob) in sorted(cats.items(), key=lambda kv: -kv[1][1]):
    g = len(zlib.compress(bytes(blob), 9)); x = len(lzma.compress(bytes(blob), preset=9 | lzma.PRESET_EXTREME))
    tg += g; tx += x
    print(f"{k:14}{n:7}{sz:12,}{100*sz/tot:6.1f}{g:11,}{x:11,}")
print(f"{'TOTAL':14}{len(lumps):7}{tot:12,}{'':6}{tg:11,}{tx:11,}")
