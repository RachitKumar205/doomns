// LZMA decoder (the ".lzma" single-stream format) and the see-through-mask decoder that shares its
// adaptive bit decoder. Plain JavaScript, no dependencies.

class RangeDecoder {
  constructor(data, pos) {
    this.data = data; this.pos = pos + 1; // first byte is always 0
    this.range = 0xffffffff; this.code = 0;
    for (let i = 0; i < 4; i++) this.code = ((this.code << 8) | data[this.pos++]) >>> 0;
  }
  normalize() {
    if (this.range < 0x1000000) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | this.data[this.pos++]) >>> 0;
    }
  }
  bit(probs, i) {
    const p = probs[i], bound = (this.range >>> 11) * p;
    let b;
    if (this.code < bound) { this.range = bound; probs[i] = p + ((2048 - p) >>> 5); b = 0; }
    else { this.code = (this.code - bound) >>> 0; this.range = (this.range - bound) >>> 0; probs[i] = p - (p >>> 5); b = 1; }
    this.normalize();
    return b;
  }
  direct(n) {
    let res = 0;
    for (; n > 0; n--) {
      this.range >>>= 1;
      this.code = (this.code - this.range) >>> 0;
      const t = 0 - (this.code >>> 31);
      this.code = (this.code + (this.range & t)) >>> 0;
      this.normalize();
      res = ((res << 1) + t + 1) >>> 0;
    }
    return res;
  }
  tree(probs, off, bits) {
    let m = 1;
    for (let i = 0; i < bits; i++) m = (m << 1) + this.bit(probs, off + m);
    return m - (1 << bits);
  }
  reverseTree(probs, off, bits) {
    let m = 1, sym = 0;
    for (let i = 0; i < bits; i++) { const b = this.bit(probs, off + m); m = (m << 1) + b; sym |= b << i; }
    return sym;
  }
}

const fresh = (n) => new Uint16Array(n).fill(1024);

class LenDecoder {
  constructor() { this.choice = fresh(2); this.low = fresh(16 << 3); this.mid = fresh(16 << 3); this.high = fresh(256); }
  decode(rc, posState) {
    if (rc.bit(this.choice, 0) === 0) return rc.tree(this.low, posState << 3, 3);
    if (rc.bit(this.choice, 1) === 0) return 8 + rc.tree(this.mid, posState << 3, 3);
    return 16 + rc.tree(this.high, 0, 8);
  }
}

// data: a .lzma stream. size: the unpacked length (the stream's own size field is ignored).
export function lzmaDecode(data, size) {
  const props = data[0];
  const lc = props % 9, rest = (props / 9) | 0, lp = rest % 5, pb = (rest / 5) | 0;
  const out = new Uint8Array(size);
  const rc = new RangeDecoder(data, 13);
  const lit = fresh(0x300 << (lc + lp));
  const isMatch = fresh(12 << 4), isRep = fresh(12), isRepG0 = fresh(12), isRepG1 = fresh(12), isRepG2 = fresh(12), isRep0Long = fresh(12 << 4);
  const posSlot = fresh(4 << 6), posSpecial = fresh(115), align = fresh(16);
  const lenDec = new LenDecoder(), repLenDec = new LenDecoder();
  let rep0 = 0, rep1 = 0, rep2 = 0, rep3 = 0, state = 0, pos = 0;
  const pbMask = (1 << pb) - 1, lpMask = (1 << lp) - 1;

  while (pos < size) {
    const posState = pos & pbMask;
    if (rc.bit(isMatch, (state << 4) + posState) === 0) {
      const prev = pos > 0 ? out[pos - 1] : 0;
      const base = 0x300 * (((pos & lpMask) << lc) + (prev >>> (8 - lc)));
      let sym = 1;
      if (state >= 7) {
        let matchByte = out[pos - rep0 - 1];
        do {
          const matchBit = (matchByte >>> 7) & 1; matchByte <<= 1;
          const b = rc.bit(lit, base + ((1 + matchBit) << 8) + sym);
          sym = (sym << 1) | b;
          if (matchBit !== b) break;
        } while (sym < 0x100);
      }
      while (sym < 0x100) sym = (sym << 1) | rc.bit(lit, base + sym);
      out[pos++] = sym & 0xff;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
      continue;
    }
    let len;
    if (rc.bit(isRep, state) === 0) {
      rep3 = rep2; rep2 = rep1; rep1 = rep0;
      len = lenDec.decode(rc, posState);
      state = state < 7 ? 7 : 10;
      const slot = rc.tree(posSlot, Math.min(len, 3) << 6, 6);
      if (slot < 4) rep0 = slot;
      else {
        const direct = (slot >> 1) - 1;
        let dist = ((2 | (slot & 1)) << direct) >>> 0;
        if (slot < 14) dist += rc.reverseTree(posSpecial, dist - slot, direct);
        else { dist += rc.direct(direct - 4) << 4; dist = (dist + rc.reverseTree(align, 0, 4)) >>> 0; }
        rep0 = dist >>> 0;
      }
      if (rep0 === 0xffffffff) break; // end marker
    } else {
      if (rc.bit(isRepG0, state) === 0) {
        if (rc.bit(isRep0Long, (state << 4) + posState) === 0) {
          state = state < 7 ? 9 : 11;
          out[pos] = out[pos - rep0 - 1]; pos++;
          continue;
        }
      } else {
        let dist;
        if (rc.bit(isRepG1, state) === 0) dist = rep1;
        else {
          if (rc.bit(isRepG2, state) === 0) dist = rep2; else { dist = rep3; rep3 = rep2; }
          rep2 = rep1;
        }
        rep1 = rep0; rep0 = dist;
      }
      len = repLenDec.decode(rc, posState);
      state = state < 7 ? 8 : 11;
    }
    len += 2;
    const from = pos - rep0 - 1;
    if (from < 0) throw new Error("corrupt LZMA stream");
    for (let i = 0; i < len && pos < size; i++, pos++) out[pos] = out[from + i];
  }
  return out;
}

// Neighbours already known when scanning row by row: must match tools/maskcoder.py.
const TEMPLATE = [[0, -1], [0, -2], [0, -3], [0, -4], [-1, -2], [-1, -1], [-1, 0], [-1, 1], [-1, 2], [-2, -1], [-2, 0], [-2, 1]];

// m: width*height array, already 1 for solid images and 0 elsewhere. region: 1 where a pixel was coded.
// Fills in the coded pixels (1 = solid).
export function decodeMask(data, width, height, m, region) {
  const rc = new RangeDecoder(data, 0);
  const probs = fresh(1 << TEMPLATE.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!region[y * width + x]) continue;
      let ctx = 0;
      for (let k = 0; k < TEMPLATE.length; k++) {
        const yy = y + TEMPLATE[k][0], xx = x + TEMPLATE[k][1];
        ctx = (ctx << 1) | (yy >= 0 && xx >= 0 && xx < width ? m[yy * width + xx] : 0);
      }
      m[y * width + x] = rc.bit(probs, ctx);
    }
  }
  return m;
}
