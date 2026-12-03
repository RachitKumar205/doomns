"""Context-modelled coding of a see-through mask (the idea behind fax compression): each pixel is
predicted from neighbours already seen and coded with an adaptive binary range coder.
The decoder is decodeMask() in web/lzma.js and must use the same TEMPLATE."""
import numpy as np

# neighbours already decoded when scanning row by row, left to right: (dy, dx)
TEMPLATE = [(0, -1), (0, -2), (0, -3), (0, -4), (-1, -2), (-1, -1), (-1, 0), (-1, 1), (-1, 2), (-2, -1), (-2, 0), (-2, 1)]

def contexts(mask):
    m = np.pad(mask.astype(np.uint16), ((2, 0), (4, 2)))
    h, w = mask.shape; ctx = np.zeros((h, w), np.uint16)
    for dy, dx in TEMPLATE:
        ctx = (ctx << 1) | m[2 + dy:2 + dy + h, 4 + dx:4 + dx + w]
    return ctx

def encode_bits(ctxs, bits, ncontexts):
    """LZMA-style range encoder over (context, bit) pairs."""
    probs = [1024] * ncontexts
    low, rng, cache, cache_size, out = 0, 0xFFFFFFFF, 0, 1, bytearray()
    def shift_low():
        nonlocal low, cache, cache_size
        if low < 0xFF000000 or low >= 0x100000000:
            carry = low >> 32; temp = cache
            while True:
                out.append((temp + carry) & 0xFF); temp = 0xFF; cache_size -= 1
                if cache_size == 0: break
            cache = (low >> 24) & 0xFF
        cache_size += 1
        low = (low & 0x00FFFFFF) << 8
    for c, b in zip(ctxs, bits):
        p = probs[c]; bound = (rng >> 11) * p
        if b:
            low += bound; rng -= bound; probs[c] = p - (p >> 5)
        else:
            rng = bound; probs[c] = p + ((2048 - p) >> 5)
        while rng < 0x1000000:
            rng = (rng << 8) & 0xFFFFFFFF; shift_low()
    for _ in range(5): shift_low()
    return bytes(out)

def encode_mask(mask, region):
    """Codes only the pixels inside `region` (images that have see-through parts). Everything else is
    known to the decoder already: fully solid images are 1, the gaps between images are 0."""
    keep = region.ravel()
    return encode_bits(contexts(mask).ravel()[keep].tolist(), mask.ravel()[keep].astype(np.uint8).tolist(), 1 << len(TEMPLATE))
