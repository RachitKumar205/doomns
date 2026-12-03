// Turns the bundle's parts back into what the engine needs: the start-up data file with stand-ins, and each
// group of pictures or level as it is loaded on demand. Mirrors tools/pack.py. Works in the browser and in Node.
import { lzmaDecode, decodeMask } from "./lzma.js";

const text = new TextDecoder();
const LEVEL_LUMPS = ["THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP"];
const empty = new Uint8Array(0);

// Reads the index at the start of the bundle: [{ name, from, to, size }] in bundle order.
export function readIndex(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), count = v.getUint32(0, true);
  const out = [];
  let pos = 4 + count * 20;
  for (let i = 0; i < count; i++) {
    const o = 4 + i * 20, packed = v.getUint32(o + 12, true);
    out.push({ name: text.decode(bytes.subarray(o, o + 12)).replace(/\0.*$/, ""), from: pos, to: pos + packed, size: v.getUint32(o + 16, true) });
    pos += packed;
  }
  return out;
}

// ---- colour
function nearestIndex(pal, r, g, b) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < 256; i++) {
    const dr = pal[i * 3] - r, dg = pal[i * 3 + 1] - g, db = pal[i * 3 + 2] - b, d = dr * dr + dg * dg + db * db;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
// 32x32x32 lookup from decoded colour to palette index, so matching a pixel is one array read.
function colourCube(pal) {
  const cube = new Uint8Array(32768);
  for (let r = 0; r < 32; r++) for (let g = 0; g < 32; g++) for (let b = 0; b < 32; b++) {
    cube[(r << 10) | (g << 5) | b] = nearestIndex(pal, r * 8 + 4, g * 8 + 4, b * 8 + 4);
  }
  return cube;
}
// The 13 tinted palettes (pain, pickup, radiation suit) are blends of the first one.
function buildPlaypal(pal) {
  const out = new Uint8Array(14 * 768);
  const blend = (n, [tr, tg, tb], f) => {
    for (let i = 0; i < 256; i++) {
      const o = n * 768 + i * 3;
      out[o] = pal[i * 3] + (tr - pal[i * 3]) * f; out[o + 1] = pal[i * 3 + 1] + (tg - pal[i * 3 + 1]) * f; out[o + 2] = pal[i * 3 + 2] + (tb - pal[i * 3 + 2]) * f;
    }
  };
  blend(0, [0, 0, 0], 0);
  for (let i = 1; i <= 8; i++) blend(i, [255, 0, 0], i / 9);
  for (let i = 1; i <= 4; i++) blend(8 + i, [215, 186, 69], i / 8);
  blend(13, [0, 255, 0], 1 / 8);
  return out;
}
// The light table: every colour at 32 brightness levels, plus the inverted greyscale used for invulnerability.
function buildColormap(pal) {
  const out = new Uint8Array(34 * 256);
  for (let l = 0; l < 32; l++) {
    const f = (32 - l) / 32;
    for (let i = 0; i < 256; i++) out[l * 256 + i] = l === 0 ? i : nearestIndex(pal, pal[i * 3] * f, pal[i * 3 + 1] * f, pal[i * 3 + 2] * f);
  }
  for (let i = 0; i < 256; i++) {
    const grey = 255 - (0.299 * pal[i * 3] + 0.587 * pal[i * 3 + 1] + 0.114 * pal[i * 3 + 2]);
    out[32 * 256 + i] = nearestIndex(pal, grey, grey, grey);
    out[33 * 256 + i] = nearestIndex(pal, 0, 0, 0);
  }
  return out;
}

// ---- DOOM's picture format: columns of runs of solid pixels. pixel(x, y) returns -1 for see-through.
function encodePatch(w, h, left, top, pixel) {
  const cols = [];
  let size = 8 + 4 * w;
  for (let x = 0; x < w; x++) {
    const col = [];
    let y = 0;
    while (y < h) {
      if (pixel(x, y) < 0) { y++; continue; }
      const y0 = y, run = [];
      while (y < h && pixel(x, y) >= 0 && run.length < 255) run.push(pixel(x, y++));
      col.push(y0, run.length, run[0], ...run, run[run.length - 1]);
    }
    col.push(0xff);
    cols.push(col); size += col.length;
  }
  const out = new Uint8Array(size), v = new DataView(out.buffer);
  v.setInt16(0, w, true); v.setInt16(2, h, true); v.setInt16(4, left, true); v.setInt16(6, top, true);
  let pos = 8 + 4 * w;
  cols.forEach((col, x) => { v.setUint32(8 + 4 * x, pos, true); out.set(col, pos); pos += col.length; });
  return out;
}

const name8 = (s) => { const b = new Uint8Array(8); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };

// ---- levels
function unpackLevels(blob, count, mapkit) {
  const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let pos = 0;
  const take = (n) => { const s = blob.subarray(pos, pos + n); pos += n; return s; };
  // Fields were stored one after another ("all the x values, then all the y values..."); weave them back.
  const weave = (records, width) => {
    const src = take(records * width), out = new Uint8Array(records * width);
    for (let k = 0; k < width; k++) for (let i = 0; i < records; i++) out[i * width + k] = src[k * records + i];
    return out;
  };
  const levels = [];
  for (let n = 0; n < count; n++) {
    const [nThings, nLines, nVerts, nSecs, nNames, nFlats, nSides] = Array.from({ length: 7 }, (_, i) => v.getUint16(pos + i * 2, true));
    pos += 14;
    const THINGS = weave(nThings, 10), lines = weave(nLines, 14), VERTEXES = weave(nVerts, 4), secs = weave(nSecs, 12);
    const names = take(nNames * 8), flats = take(nFlats * 8);
    const xoff = take(nSides * 2), yoff = take(nSides * 2), upper = take(nSides), lower = take(nSides), mid = take(nSides), sector = take(nSides * 2);

    const SECTORS = new Uint8Array(nSecs * 26);
    for (let i = 0; i < nSecs; i++) {
      const s = secs.subarray(i * 12, i * 12 + 12), o = i * 26;
      SECTORS.set(s.subarray(0, 4), o);
      SECTORS.set(flats.subarray(s[4] * 8, s[4] * 8 + 8), o + 4);
      SECTORS.set(flats.subarray(s[5] * 8, s[5] * 8 + 8), o + 12);
      SECTORS.set(s.subarray(6, 12), o + 20);
    }
    // Identical wall definitions were merged for storage. Give every line side its own copy again:
    // a switch or scrolling wall changes its definition, and that must not leak onto other walls.
    const sides = [];
    const lv = new DataView(lines.buffer, lines.byteOffset, lines.byteLength);
    for (let i = 0; i < nLines; i++) for (const o of [10, 12]) {
      const u = lv.getUint16(i * 14 + o, true);
      if (u === 0xffff) continue;
      const rec = new Uint8Array(30);
      rec.set(xoff.subarray(u * 2, u * 2 + 2), 0); rec.set(yoff.subarray(u * 2, u * 2 + 2), 2);
      rec.set(names.subarray(upper[u] * 8, upper[u] * 8 + 8), 4);
      rec.set(names.subarray(lower[u] * 8, lower[u] * 8 + 8), 12);
      rec.set(names.subarray(mid[u] * 8, mid[u] * 8 + 8), 20);
      rec.set(sector.subarray(u * 2, u * 2 + 2), 28);
      lv.setUint16(i * 14 + o, sides.length, true);
      sides.push(rec);
    }
    const SIDEDEFS = new Uint8Array(sides.length * 30);
    sides.forEach((r, i) => SIDEDEFS.set(r, i * 30));

    const shape = mapkit.parseLevel({ VERTEXES, LINEDEFS: lines, SECTORS });
    const built = mapkit.buildNodes(shape);
    levels.push({ THINGS, LINEDEFS: lines, SIDEDEFS, SECTORS, ...built, BLOCKMAP: mapkit.buildBlockmap(shape), REJECT: mapkit.buildReject(shape.sectors) });
  }
  return levels;
}


// ---- image groups: [av1C 4 bytes][AV1 length u32][AV1 data][see-through shapes]. The AVIF container is rebuilt
// here from the fixed template the packer checked against (meta.avif).
function avif(template, w, h, av1c, data) {
  const t = new Uint8Array(template.length + data.length), v = new DataView(t.buffer);
  t.set(template); t.set(data, template.length);
  const find = (tag) => { for (let i = 0; i < template.length; i++) if (String.fromCharCode(...template.subarray(i, i + 4)) === tag) return i; };
  v.setUint32(find("ispe") + 8, w); v.setUint32(find("ispe") + 12, h);
  t.set(av1c, find("av1C") + 4);
  v.setUint32(find("iloc") + 22, data.length);
  v.setUint32(281, data.length + 8);
  return t;
}

// Decodes one image group into finished lumps: [[name, bytes]...]. Floors become raw 64x64 flats.
export async function decodeGroup(meta, name, bytes, cube, platform) {
  const g = meta.groups[name], v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = v.getUint32(4, true), data = bytes.subarray(8, 8 + len), shapes = bytes.subarray(8 + len);
  const W = g.width, H = g.height;
  const img = await platform.decodeImage(avif(new Uint8Array(meta.avif), W, H, bytes.subarray(0, 4), data));
  if (img.width !== W || img.height < H) throw new Error(`${name}: decoded sheet is ${img.width}x${img.height}`);
  let x = 0, y = 0, rowh = 0;
  const placed = g.items.map(([n, w, h, left, top, solid]) => {
    if (x + w > W) { x = 0; y += rowh; rowh = 0; }
    const at = { n, w, h, left, top, solid, x0: x, y0: y };
    x += w; rowh = Math.max(rowh, h);
    return at;
  });
  const mask = new Uint8Array(W * H), region = new Uint8Array(W * H);
  for (const p of placed) for (let r = 0; r < p.h; r++) (p.solid ? mask : region).fill(1, (p.y0 + r) * W + p.x0, (p.y0 + r) * W + p.x0 + p.w);
  if (shapes.length) decodeMask(shapes, W, H, mask, region);
  const px = img.data, flats = new Set(meta.flats);
  return placed.map((p) => {
    const pixel = (cx, cy) => {
      const i = (p.y0 + cy) * W + p.x0 + cx;
      return mask[i] ? cube[((px[i * 4] >> 3) << 10) | ((px[i * 4 + 1] >> 3) << 5) | (px[i * 4 + 2] >> 3)] : -1;
    };
    if (flats.has(p.n)) {
      const flat = new Uint8Array(4096);
      for (let fy = 0; fy < 64; fy++) for (let fx = 0; fx < 64; fx++) flat[fy * 64 + fx] = pixel(fx, fy);
      return [p.n, flat];
    }
    return [p.n, encodePatch(p.w, p.h, p.left, p.top, pixel)];
  });
}

// One level's stored layout -> its ten lumps (BSP and blockmap built here).
export const decodeLevel = (bytes, size, mapkit) => {
  const L = unpackLevels(lzmaDecode(bytes, size), 1, mapkit)[0];
  return LEVEL_LUMPS.map((k) => L[k]);
};

// A picture that draws nothing but has the real one's size and offsets: what the engine sees until the
// real picture is loaded (and after it is dropped).
function stub(w, h, left, top) {
  const out = new Uint8Array(8 + 4 * w + 1), v = new DataView(out.buffer);
  v.setInt16(0, w, true); v.setInt16(2, h, true); v.setInt16(4, left, true); v.setInt16(6, top, true);
  for (let x = 0; x < w; x++) v.setUint32(8 + 4 * x, 8 + 4 * w, true);
  out[8 + 4 * w] = 0xff;
  return out;
}

// The data file the engine starts with: everything for the title screen and status bar, and stand-ins for
// every picture, floor and level. Returns the file and where each lump sits in it.
export function bootWad(meta, pal, hudLumps, titleLumps) {
  const lumps = [["PLAYPAL", buildPlaypal(pal)], ["COLORMAP", buildColormap(pal)]];
  const levelAt = {};
  for (let i = 1; i <= meta.levels; i++) { levelAt[i] = lumps.length + 1; lumps.push([`E1M${i}`, empty], ...LEVEL_LUMPS.map((k) => [k, empty])); }
  levelAt.arcade = lumps.length + 1;
  lumps.push(["E1M9", empty], ...LEVEL_LUMPS.map((k) => [k, empty]));
  // every image's size, whichever group holds it
  const dims = new Map();
  for (const g of Object.values(meta.groups)) for (const [n, w, h, left, top] of g.items) dims.set(n, [w, h, left, top]);
  const nTex = meta.textures.length;
  const tex = new Uint8Array(4 + nTex * 4 + nTex * 32), tv = new DataView(tex.buffer);
  const pnames = new Uint8Array(4 + nTex * 8), pv = new DataView(pnames.buffer);
  tv.setInt32(0, nTex, true); pv.setInt32(0, nTex, true);
  const wallNames = meta.textures.map((_, i) => "T" + String(i).padStart(3, "0"));
  meta.textures.forEach((name, i) => {
    const [w, h] = dims.get(wallNames[i]), o = 4 + nTex * 4 + i * 32;
    tv.setInt32(4 + i * 4, o, true);
    tex.set(name8(name), o); tv.setInt16(o + 12, w, true); tv.setInt16(o + 14, h, true); tv.setInt16(o + 20, 1, true);
    tv.setInt16(o + 26, i, true); tv.setInt16(o + 28, 1, true);
    pnames.set(name8(wallNames[i]), 4 + i * 8);
  });
  lumps.push(["TEXTURE1", tex], ["PNAMES", pnames]);
  const at = new Map(); // lump name -> index, for everything that can be swapped
  const add = (n, d) => { at.set(n, lumps.length); lumps.push([n, d]); };
  for (const n of wallNames) add(n, stub(...dims.get(n)));
  lumps.push(...hudLumps, ...titleLumps);
  lumps.push(["S_START", empty]);
  for (const n of meta.sprites) add(n, stub(...dims.get(n)));
  lumps.push(["S_END", empty], ["F_START", empty]);
  const blank = new Uint8Array(4096);
  for (const n of meta.flats) add(n, blank);
  lumps.push(["F_END", empty]);
  // Every floor stand-in shares one blank 4 KB block.
  const { wad, pos } = writeWad(lumps, blank);
  return { wad, at, levelAt, stubAt: (i) => [pos[i], lumps[i][1].length] };
}

function writeWad(lumps, shared) {
  let size = 12;
  const pos = [], seen = new Map();
  for (const [, d] of lumps) {
    if (d === shared && seen.has(d)) { pos.push(seen.get(d)); continue; }
    pos.push(size); if (d === shared) seen.set(d, size);
    size += d.length;
  }
  const out = new Uint8Array(size + lumps.length * 16), v = new DataView(out.buffer);
  out.set([73, 87, 65, 68]); v.setInt32(4, lumps.length, true); v.setInt32(8, size, true);
  lumps.forEach(([name, d], i) => {
    out.set(d, pos[i]);
    const o = size + i * 16;
    v.setInt32(o, pos[i], true); v.setInt32(o + 4, d.length, true); out.set(name8(name), o + 8);
  });
  return { wad: out, pos };
}

export { colourCube, encodePatch };

// The status bar, font and menu text, kept exact: [[name, patch]...].
export function decodeHud(meta, pixels, maskBits) {
  let pp = 0, mp = 0;
  return meta.hud.map(([name, w, h, left, top]) => {
    const idx = new Int16Array(w * h).fill(-1); // column by column, as stored
    for (let i = 0; i < w * h; i++) if (maskBits[mp + (i >> 3)] & (0x80 >> (i & 7))) idx[i] = pixels[pp++];
    mp += Math.ceil((w * h) / 8);
    return [name, encodePatch(w, h, left, top, (cx, cy) => idx[cx * h + cy])];
  });
}
