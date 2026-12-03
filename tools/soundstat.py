"""Sizes of the sounds the cut-down game can actually trigger, at low Opus bitrates.
usage: soundstat.py <freedoom1.wad> <tools dir> <out dir>"""
import sys, os, struct, subprocess
import numpy as np
sys.path.insert(0, sys.argv[2])
from wad import read_wad, categorise
OUT = sys.argv[3]; os.makedirs(OUT, exist_ok=True)
RATE = 12000
snd = {}
for name, data, cat, m in categorise(read_wad(sys.argv[1])):
    if cat == "sound":
        fmt, rate, cnt = struct.unpack_from("<HHI", data); pcm = np.frombuffer(data[8 + 16:8 + cnt - 16], np.uint8).astype(np.float32)
        n = max(1, round(len(pcm) * RATE / rate))        # sounds come at mixed rates; bring all to one
        pcm = np.interp(np.linspace(0, len(pcm) - 1, n), np.arange(len(pcm)), pcm)
        snd[name[2:]] = (rate, pcm.astype(np.uint8).tobytes())
GROUPS = [
    ("essential: weapons, doors, pickups, player", "PISTOL SHOTGN SGCOCK PUNCH DOROPN DORCLS SWTCHN SWTCHX ITEMUP WPNUP PLPAIN PLDETH OOF NOWAY BAREXP"),
    ("monsters: one sight + one death + attack each", "POSIT1 PODTH1 POPAIN BGSIT1 BGDTH1 FIRSHT FIRXPL CLAW SGTSIT SGTATK SGTDTH DMPAIN"),
    ("world: lifts, moving floors, teleport, power-ups", "PSTART PSTOP STNMOV TELEPT GETPOW SLOP"),
    ("variety: extra sight/death variants, idle noises", "POSIT2 POSIT3 PODTH2 PODTH3 BGSIT2 BGDTH2 POSACT BGACT DMACT PDIEHI"),
]
def encode(names, br, tag):
    pcm = b"".join(snd[n][1] for n in names)
    raw = f"{OUT}/{tag}.u8"; open(raw, "wb").write(pcm); f = f"{OUT}/{tag}-{br}.ogg"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "u8", "-ar", str(RATE), "-ac", "1", "-i", raw, "-c:a", "libopus",
                    "-b:a", br, "-vbr", "on", "-frame_duration", "60", "-application", "audio", f], check=True)
    return os.path.getsize(f)
missing = [n for _, g in GROUPS for n in g.split() if n not in snd]
print("not in Freedoom:", missing)
print(f"{'group':52}{'count':>6}{'seconds':>9}{'6 kbps':>9}{'9 kbps':>9}{'12 kbps':>9}")
so_far = []
for i, (label, g) in enumerate(GROUPS):
    names = [n for n in g.split() if n in snd]; so_far += names
    secs = sum(len(snd[n][1]) for n in names) / RATE
    print(f"{label:52}{len(names):6}{secs:9.1f}" + "".join(f"{encode(names, br, f'g{i}'):9,}" for br in ("6k", "9k", "12k")))
    print(f"{'  running total':52}{len(so_far):6}{sum(len(snd[n][1]) for n in so_far) / RATE:9.1f}" + "".join(f"{encode(so_far, br, f't{i}'):9,}" for br in ("6k", "9k", "12k")))
longest = sorted(so_far, key=lambda n: -len(snd[n][1]))[:10]
print("longest:", ", ".join(f"{n} {len(snd[n][1]) / RATE:.1f}s" for n in longest))
# trimmed: cap every sound at 1.2 s (most of the length is fading tails)
cap = int(1.2 * RATE); full = dict(snd)
for n in so_far: snd[n] = (snd[n][0], snd[n][1][:cap])
print(f"all {len(so_far)} capped at 1.2 s: {sum(len(snd[n][1]) for n in so_far) / RATE:.1f} s ->", "  ".join(f"{br} {encode(so_far, br, 'cap'):,}" for br in ("6k", "9k", "12k")))
