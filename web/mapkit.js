// Builds the parts of a DOOM level that are not stored in DNS: the BSP tree (SEGS, SSECTORS, NODES),
// the collision grid (BLOCKMAP) and an all-visible REJECT table. Works in the browser and in Node.
//
// A level here is { vertexes: [[x, y]...], linedefs: [{ v1, v2, right, left }...], sectors: count }
// where right/left are sidedef numbers (0xffff = none).

const NONE = 0xffff;
const EPS = 0.25; // closer to a dividing line than this counts as on it (map units)

export function buildNodes(level) {
  const verts = level.vertexes.map(([x, y]) => [x, y]);
  let segs = [];
  level.linedefs.forEach((l, i) => {
    const [ax, ay] = verts[l.v1], [bx, by] = verts[l.v2];
    if (ax === bx && ay === by) return;
    if (l.right !== NONE) segs.push({ v1: l.v1, v2: l.v2, line: i, side: 0, offset: 0 });
    if (l.left !== NONE) segs.push({ v1: l.v2, v2: l.v1, line: i, side: 1, offset: 0 });
  });

  const outSegs = [], outSubs = [], outNodes = [];

  // Which side of the divider is point (x, y) on: > 0 right (front), < 0 left, 0 on it.
  const sideOf = (p, x, y) => {
    const d = (p.dy * (x - p.x) - p.dx * (y - p.y)) / p.len;
    return d > EPS ? 1 : d < -EPS ? -1 : 0;
  };
  const divider = (s) => {
    const [x, y] = verts[s.v1], [x2, y2] = verts[s.v2];
    const dx = x2 - x, dy = y2 - y;
    return { x, y, dx, dy, len: Math.hypot(dx, dy) };
  };
  // 1 = wholly right, -1 = wholly left, 0 = crosses
  const classify = (p, s) => {
    const [ax, ay] = verts[s.v1], [bx, by] = verts[s.v2];
    const a = sideOf(p, ax, ay), b = sideOf(p, bx, by);
    if (a === 0 && b === 0) return (bx - ax) * p.dx + (by - ay) * p.dy > 0 ? 1 : -1;
    if (a >= 0 && b >= 0) return 1;
    if (a <= 0 && b <= 0) return -1;
    return 0;
  };

  function choose(list) {
    let best = null, bestCost = Infinity;
    // Trying every wall as the divider is quadratic; on big sets sample evenly instead.
    const step = Math.max(1, Math.floor(list.length / 96));
    for (let i = 0; i < list.length; i += step) {
      const p = divider(list[i]);
      let left = 0, right = 0, splits = 0;
      for (const s of list) {
        const c = classify(p, s);
        if (c > 0) right++; else if (c < 0) left++; else splits++;
      }
      if (left + splits === 0) continue; // everything already on one side: not a useful divider
      const cost = splits * 8 + Math.abs(left - right);
      if (cost < bestCost) { bestCost = cost; best = p; }
    }
    if (best || step === 1) return best;
    // Sampling found nothing; make sure before calling the set convex.
    for (const s of list) {
      const p = divider(s);
      if (list.some((t) => classify(p, t) <= 0)) return p;
    }
    return null;
  }

  const bbox = (list) => {
    let top = -Infinity, bottom = Infinity, left = Infinity, right = -Infinity;
    for (const s of list) for (const v of [verts[s.v1], verts[s.v2]]) {
      if (v[0] < left) left = v[0]; if (v[0] > right) right = v[0];
      if (v[1] < bottom) bottom = v[1]; if (v[1] > top) top = v[1];
    }
    return [top, bottom, left, right];
  };

  function build(list) {
    const p = choose(list);
    if (!p) {
      outSubs.push({ count: list.length, first: outSegs.length });
      for (const s of list) outSegs.push(s);
      return 0x8000 | (outSubs.length - 1);
    }
    const rights = [], lefts = [];
    for (const s of list) {
      const c = classify(p, s);
      if (c > 0) { rights.push(s); continue; }
      if (c < 0) { lefts.push(s); continue; }
      const [ax, ay] = verts[s.v1], [bx, by] = verts[s.v2];
      const da = p.dy * (ax - p.x) - p.dx * (ay - p.y), db = p.dy * (bx - p.x) - p.dx * (by - p.y);
      const t = da / (da - db);
      const mx = Math.round(ax + (bx - ax) * t), my = Math.round(ay + (by - ay) * t);
      if ((mx === ax && my === ay) || (mx === bx && my === by)) {
        // The cut lands on an end point once rounded: no split, go by the other end.
        const far = mx === ax && my === ay ? sideOf(p, bx, by) : sideOf(p, ax, ay);
        (far >= 0 ? rights : lefts).push(s);
        continue;
      }
      verts.push([mx, my]);
      const mid = verts.length - 1;
      const first = { ...s, v2: mid };
      const second = { ...s, v1: mid, offset: s.offset + Math.hypot(mx - ax, my - ay) };
      if (da > 0) { rights.push(first); lefts.push(second); } else { lefts.push(first); rights.push(second); }
    }
    if (!rights.length || !lefts.length) {
      // Rounding left nothing on one side; treat the set as one subsector rather than recurse forever.
      outSubs.push({ count: list.length, first: outSegs.length });
      for (const s of list) outSegs.push(s);
      return 0x8000 | (outSubs.length - 1);
    }
    const node = { p, rbox: bbox(rights), lbox: bbox(lefts), right: 0, left: 0 };
    node.right = build(rights);
    node.left = build(lefts);
    outNodes.push(node);
    return outNodes.length - 1;
  }
  build(segs);

  const VERTEXES = new DataView(new ArrayBuffer(verts.length * 4));
  verts.forEach(([x, y], i) => { VERTEXES.setInt16(i * 4, x, true); VERTEXES.setInt16(i * 4 + 2, y, true); });
  const SEGS = new DataView(new ArrayBuffer(outSegs.length * 12));
  outSegs.forEach((s, i) => {
    const [ax, ay] = verts[s.v1], [bx, by] = verts[s.v2];
    const angle = Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * 65536) & 0xffff;
    SEGS.setUint16(i * 12, s.v1, true); SEGS.setUint16(i * 12 + 2, s.v2, true);
    SEGS.setUint16(i * 12 + 4, angle, true); SEGS.setUint16(i * 12 + 6, s.line, true);
    SEGS.setUint16(i * 12 + 8, s.side, true); SEGS.setUint16(i * 12 + 10, Math.round(s.offset), true);
  });
  const SSECTORS = new DataView(new ArrayBuffer(outSubs.length * 4));
  outSubs.forEach((s, i) => { SSECTORS.setUint16(i * 4, s.count, true); SSECTORS.setUint16(i * 4 + 2, s.first, true); });
  const NODES = new DataView(new ArrayBuffer(outNodes.length * 28));
  outNodes.forEach((n, i) => {
    const o = i * 28;
    [n.p.x, n.p.y, n.p.dx, n.p.dy, ...n.rbox, ...n.lbox].forEach((v, k) => NODES.setInt16(o + k * 2, v, true));
    NODES.setUint16(o + 24, n.right, true); NODES.setUint16(o + 26, n.left, true);
  });
  const bytes = (v) => new Uint8Array(v.buffer);
  return { VERTEXES: bytes(VERTEXES), SEGS: bytes(SEGS), SSECTORS: bytes(SSECTORS), NODES: bytes(NODES) };
}

// The collision grid: for every 128x128 block, the lines that pass through it.
export function buildBlockmap(level) {
  const V = level.vertexes;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of V) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const ox = minX - 8, oy = minY - 8;
  const cols = ((maxX - ox) >> 7) + 1, rows = ((maxY - oy) >> 7) + 1;
  const blocks = Array.from({ length: cols * rows }, () => []);
  level.linedefs.forEach((l, i) => {
    const [x1, y1] = V[l.v1], [x2, y2] = V[l.v2];
    const bx1 = Math.min(x1, x2) - ox >> 7, bx2 = Math.max(x1, x2) - ox >> 7;
    const by1 = Math.min(y1, y2) - oy >> 7, by2 = Math.max(y1, y2) - oy >> 7;
    const dx = x2 - x1, dy = y2 - y1;
    for (let by = by1; by <= by2; by++) for (let bx = bx1; bx <= bx2; bx++) {
      // Does the line touch this block? All four corners strictly on one side means it misses.
      const l0 = ox + bx * 128, b0 = oy + by * 128;
      let pos = 0, neg = 0;
      for (const [cx, cy] of [[l0, b0], [l0 + 128, b0], [l0, b0 + 128], [l0 + 128, b0 + 128]]) {
        const d = dx * (cy - y1) - dy * (cx - x1);
        if (d > 0) pos++; else if (d < 0) neg++;
      }
      if (pos === 4 || neg === 4) continue;
      blocks[by * cols + bx].push(i);
    }
  });
  const words = [ox, oy, cols, rows];
  const table = 4 + blocks.length;
  const lists = [], seen = new Map();
  const offsets = blocks.map((b) => {
    const key = b.join(",");
    if (!seen.has(key)) { seen.set(key, table + lists.length); lists.push(0, ...b, 0xffff); }
    return seen.get(key);
  });
  const all = [...words, ...offsets, ...lists];
  if (table + lists.length > 0xffff) throw new Error("level too large for a blockmap");
  const out = new DataView(new ArrayBuffer(all.length * 2));
  all.forEach((w, i) => out.setUint16(i * 2, w & 0xffff, true));
  return new Uint8Array(out.buffer);
}

export const buildReject = (sectorCount) => new Uint8Array(Math.ceil((sectorCount * sectorCount) / 8));

// Parses the stored lumps of a level into the shape the builders take.
export function parseLevel(lumps) {
  const v = new DataView(lumps.VERTEXES.buffer, lumps.VERTEXES.byteOffset, lumps.VERTEXES.byteLength);
  const l = new DataView(lumps.LINEDEFS.buffer, lumps.LINEDEFS.byteOffset, lumps.LINEDEFS.byteLength);
  const vertexes = [], linedefs = [];
  for (let i = 0; i < v.byteLength; i += 4) vertexes.push([v.getInt16(i, true), v.getInt16(i + 2, true)]);
  for (let i = 0; i < l.byteLength; i += 14) {
    linedefs.push({ v1: l.getUint16(i, true), v2: l.getUint16(i + 2, true), right: l.getUint16(i + 10, true), left: l.getUint16(i + 12, true) });
  }
  return { vertexes, linedefs, sectors: lumps.SECTORS.byteLength / 26 };
}
