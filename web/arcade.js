// Arcade mode: makes a new level for every depth of a run. Rooms on a grid of 128-unit tiles, joined by
// corridors, dressed in the textures the game already has, stocked with more and tougher monsters the
// deeper the run goes. Stored in DNS with the game.
//
// assets: { walls: [texture names], switches: [names starting SW1], flats: [floor/ceiling names] }
// Returns the five lumps a level is described by; the BSP builder makes the rest.

const T = 128, N = 26; // tile size, grid size

export function generate(seed, depth, assets) {
  let s = (seed + depth * 0x9e3779b9) >>> 0;
  const rnd = () => { // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];

  // ---- rooms: region 0 is solid rock, 1..n are rooms, n+1 is corridor
  const grid = new Uint8Array(N * N), rooms = [];
  const want = Math.min(4 + depth, 9);
  for (let tries = 0; rooms.length < want && tries < 400; tries++) {
    const w = int(3, 6), h = int(3, 6), x = int(1, N - w - 1), y = int(1, N - h - 1);
    if (rooms.some((r) => x < r.x + r.w + 2 && r.x < x + w + 2 && y < r.y + r.h + 2 && r.y < y + h + 2)) continue;
    rooms.push({ x, y, w, h, cx: x + (w >> 1), cy: y + (h >> 1) });
  }
  // Visit rooms nearest-first so corridors stay short and the last room is far from the start.
  for (let i = 1; i < rooms.length; i++) {
    let best = i;
    for (let j = i + 1; j < rooms.length; j++) {
      const d = (r) => Math.abs(r.cx - rooms[i - 1].cx) + Math.abs(r.cy - rooms[i - 1].cy);
      if (d(rooms[j]) < d(rooms[best])) best = j;
    }
    [rooms[i], rooms[best]] = [rooms[best], rooms[i]];
  }
  const hall = rooms.length + 1;
  rooms.forEach((r, i) => { for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) grid[y * N + x] = i + 1; });
  const dig = (a, b) => {
    let x = a.cx, y = a.cy;
    const step = () => { if (!grid[y * N + x]) grid[y * N + x] = hall; };
    const flip = rnd() < 0.5;
    for (let leg = 0; leg < 2; leg++) {
      if ((leg === 0) === flip) while (x !== b.cx) { x += Math.sign(b.cx - x); step(); }
      else while (y !== b.cy) { y += Math.sign(b.cy - y); step(); }
    }
  };
  for (let i = 1; i < rooms.length; i++) dig(rooms[i - 1], rooms[i]);
  if (rooms.length > 3) dig(rooms[0], rooms[rooms.length - 2]); // a loop, so there is more than one way round

  // ---- sectors: one per room, one for all corridors
  const walls = [pick(assets.walls), pick(assets.walls), pick(assets.walls)];
  const floors = [pick(assets.flats), pick(assets.flats)], ceil = pick(assets.flats);
  const sectors = [null];
  rooms.forEach((r, i) => sectors.push({
    floor: i % 2 ? 16 : 0, ceil: 16 + int(3, 6) * 32, light: i === 0 ? 192 : pick([112, 144, 160, 192, 224]),
    wall: walls[i % 3], flat: floors[i % 2],
  }));
  sectors.push({ floor: 8, ceil: 104, light: 128, wall: walls[0], flat: floors[0] });

  // ---- walls: every tile edge between two different regions, merged into long lines where possible
  const edges = [];
  const at = (x, y) => (x < 0 || y < 0 || x >= N || y >= N ? 0 : grid[y * N + x]);
  for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
    // horizontal edge under tile (x, y): between (x, y - 1) and (x, y)
    const below = at(x, y - 1), above = at(x, y);
    if (below !== above) {
      // front is on the right of travel; rock is never the front
      if (!above) edges.push({ a: [x, y], b: [x + 1, y], front: below, back: 0 });
      else if (!below) edges.push({ a: [x + 1, y], b: [x, y], front: above, back: 0 });
      else edges.push({ a: [x, y], b: [x + 1, y], front: below, back: above });
    }
    const left = at(x - 1, y), right = at(x, y);
    if (left !== right) {
      if (!left) edges.push({ a: [x, y], b: [x, y + 1], front: right, back: 0 });
      else if (!right) edges.push({ a: [x, y + 1], b: [x, y], front: left, back: 0 });
      else edges.push({ a: [x, y], b: [x, y + 1], front: right, back: left });
    }
  }
  // The exit switch: one rock-facing wall tile of the last room.
  pick(edges.filter((e) => !e.back && e.front === rooms.length)).exit = true;
  const lines = [];
  const key = (e) => `${e.front},${e.back},${Math.sign(e.b[0] - e.a[0])},${Math.sign(e.b[1] - e.a[1])},${e.a[0] === e.b[0] ? e.a[0] : e.a[1]}`;
  const groups = new Map();
  for (const e of edges) {
    if (e.exit) { lines.push(e); continue; }
    if (!groups.has(key(e))) groups.set(key(e), []);
    groups.get(key(e)).push(e);
  }
  for (const g of groups.values()) {
    const next = new Map(g.map((e) => [e.a.join(), e])), starts = g.filter((e) => !g.some((o) => o.b.join() === e.a.join()));
    for (let e of starts) {
      const line = { ...e };
      while ((e = next.get(line.b.join()))) line.b = e.b;
      lines.push(line);
    }
  }

  // ---- write the lumps
  const verts = [], vid = new Map();
  const vertex = ([x, y]) => {
    const k = x + "," + y;
    if (!vid.has(k)) { vid.set(k, verts.length); verts.push([(x - N / 2) * T, (y - N / 2) * T]); }
    return vid.get(k);
  };
  const name = (out, o, str) => { for (let i = 0; i < 8; i++) out[o + i] = i < str.length ? str.charCodeAt(i) : 0; };
  const sides = [];
  const LINEDEFS = new Uint8Array(lines.length * 14), lv = new DataView(LINEDEFS.buffer);
  lines.forEach((l, i) => {
    const o = i * 14, two = l.back !== 0;
    lv.setUint16(o, vertex(l.a), true); lv.setUint16(o + 2, vertex(l.b), true);
    lv.setUint16(o + 4, two ? 4 : 1, true); lv.setUint16(o + 6, l.exit ? 11 : 0, true);
    lv.setUint16(o + 10, sides.length, true);
    sides.push({ sector: l.front, mid: two ? "-" : l.exit ? pick(assets.switches) : sectors[l.front].wall, step: two ? sectors[l.front].wall : "-" });
    lv.setUint16(o + 12, two ? sides.length : 0xffff, true);
    if (two) sides.push({ sector: l.back, mid: "-", step: sectors[l.back].wall });
  });
  const SIDEDEFS = new Uint8Array(sides.length * 30), sv = new DataView(SIDEDEFS.buffer);
  sides.forEach((d, i) => {
    const o = i * 30;
    name(SIDEDEFS, o + 4, d.step); name(SIDEDEFS, o + 12, d.step); name(SIDEDEFS, o + 20, d.mid);
    sv.setUint16(o + 28, d.sector - 1, true);
  });
  const VERTEXES = new Uint8Array(verts.length * 4), vv = new DataView(VERTEXES.buffer);
  verts.forEach(([x, y], i) => { vv.setInt16(i * 4, x, true); vv.setInt16(i * 4 + 2, y, true); });
  const SECTORS = new Uint8Array((sectors.length - 1) * 26), cv = new DataView(SECTORS.buffer);
  sectors.slice(1).forEach((c, i) => {
    const o = i * 26;
    cv.setInt16(o, c.floor, true); cv.setInt16(o + 2, c.ceil, true);
    name(SECTORS, o + 4, c.flat); name(SECTORS, o + 12, ceil);
    cv.setInt16(o + 20, c.light, true);
  });

  // ---- things: player in the first room; monsters and supplies everywhere else, scaled by depth
  const things = [];
  const put = (tx, ty, type, angle = int(0, 7) * 45) => things.push([(tx - N / 2 + 0.5) * T, (ty - N / 2 + 0.5) * T, angle, type]);
  put(rooms[0].cx, rooms[0].cy, 1, 90);
  const monsters = [3004, 3004, 9, 3001, 3001, 3002].slice(0, Math.min(6, 2 + depth));
  const supplies = [2007, 2007, 2008, 2011, 2011, 2012, 2048, 2049, 2018, 2035, ...(depth >= 3 ? [2010, 2046] : []), ...(depth >= 4 ? [2047, 17] : [])];
  rooms.forEach((r, i) => {
    const free = [];
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) if (i || x !== r.cx || y !== r.cy) free.push([x, y]);
    const take = () => free.splice(Math.floor(rnd() * free.length), 1)[0];
    // A weapon early in every level, working up the arsenal: shotgun, chaingun, chainsaw, rocket launcher, plasma rifle, BFG.
    if (i === 1) put(...take(), [2001, 2002, 2005, 2003, 2004, 2006][Math.min(depth, 5)]);
    const foes = i ? Math.min(free.length - 3, 1 + Math.floor((r.w * r.h) / 8 + depth * 0.7 + rnd() * 2)) : 0;
    for (let k = 0; k < foes; k++) put(...take(), pick(monsters));
    for (let k = 0; k < 1 + (i > 0) && free.length; k++) put(...take(), pick(supplies));
  });
  const THINGS = new Uint8Array(things.length * 10), tv = new DataView(THINGS.buffer);
  things.forEach(([x, y, angle, type], i) => {
    const o = i * 10;
    tv.setInt16(o, x, true); tv.setInt16(o + 2, y, true); tv.setInt16(o + 4, angle, true); tv.setInt16(o + 6, type, true); tv.setInt16(o + 8, 7, true);
  });
  return { THINGS, LINEDEFS, SIDEDEFS, VERTEXES, SECTORS };
}
