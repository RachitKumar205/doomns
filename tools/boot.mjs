// Boots the test build of the engine in Node on a virtual clock (so runs are repeatable) and plays
// through the flow: title, menu, skill, then on each level walk, turn, fire and clear it.
// Saves a frame at each step. usage: node tools/boot.mjs <doom.wasm> <wad> <out dir>
import fs from "node:fs";
import * as mapkit from "../web/mapkit.js";
import { generate } from "../web/arcade.js";
const [wasmPath, wadPath, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
let mem, frames = 0, last, log = "", now = 0;
const sfx = new Map(), playing = new Map();
const text = new TextDecoder();
const wasi = new Proxy({}, { get: (_, name) => (...a) => {
  if (name === "fd_write") {
    const v = new DataView(mem.buffer); let n = 0;
    for (let i = 0; i < a[2]; i++) {
      const p = v.getUint32(a[1] + 8 * i, true), l = v.getUint32(a[1] + 8 * i + 4, true);
      log += text.decode(new Uint8Array(mem.buffer, p, l)); n += l;
    }
    v.setUint32(a[3], n, true); return 0;
  }
  if (name === "proc_exit") throw new Error("engine exited with code " + a[0]);
  return 52;
} });
const env = new Proxy({
  js_frame: (p) => { frames++; last = new Uint8Array(mem.buffer, p, 320 * 200 * 4).slice(); },
  js_now: () => (now += 0.001),          // creeps forward so the engine never waits on a frozen clock
  js_sfx: (p, ch) => {
    const b = new Uint8Array(mem.buffer, p, 9); const name = text.decode(b.subarray(0, b.indexOf(0)));
    sfx.set(name, (sfx.get(name) ?? 0) + 1); playing.set(ch, now + 300);
  },
  js_level_ready: (map, arcade, depth) => { if (arcade) env.js_level(depth); return 1; },
  js_level: (depth) => {
    // What the page does for arcade mode: generate a level, build its BSP, hand the lumps to the engine.
    const L = generate(SEED, depth, assets);
    const shape = mapkit.parseLevel(L);
    const all = { ...L, ...mapkit.buildNodes(shape), BLOCKMAP: mapkit.buildBlockmap(shape), REJECT: mapkit.buildReject(shape.sectors) };
    const order = ["THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP"];
    const base = x.dg_malloc(order.reduce((n, k) => n + all[k].length, 0));
    let off = 0;
    order.forEach((k, i) => { new Uint8Array(mem.buffer).set(all[k], base + off); x.dg_set_lump(ARCADE_SLOT + 1 + i, base + off, all[k].length); off += all[k].length; });
    generated.push(`depth ${depth}: ${L.LINEDEFS.length / 14} lines, ${L.SECTORS.length / 26} sectors, ${L.THINGS.length / 10} things, ${all.SEGS.length / 12} segs`);
  },
  js_sfx_update: () => {}, js_sfx_stop: (ch) => playing.delete(ch),
  js_sfx_playing: (ch) => ((playing.get(ch) ?? 0) > now ? 1 : 0),
}, { get: (t, n) => t[n] ?? (() => -1) });
const mod = await WebAssembly.compile(fs.readFileSync(wasmPath));
const { exports: x } = await WebAssembly.instantiate(mod, { env, wasi_snapshot_preview1: wasi });
mem = x.memory; x._initialize?.();
const wad = fs.readFileSync(wadPath);
const at = x.dg_alloc(wad.length); // memory may grow during the call, so look at it afterwards
new Uint8Array(mem.buffer).set(wad, at);
// Arcade building blocks, read straight from the data file (the page gets the same list from the bundle).
const SEED = Number(process.env.SEED ?? 1234), generated = [];
let ARCADE_SLOT = -1;
const assets = (() => {
  const n = wad.readInt32LE(4), dir = wad.readInt32LE(8), L = new Map(), names = [];
  for (let i = 0; i < n; i++) {
    const name = wad.toString("latin1", dir + i * 16 + 8, dir + i * 16 + 16).replace(/\0.*$/, "");
    if (name === "E1M9") ARCADE_SLOT = i;
    names.push(name); if (!L.has(name)) L.set(name, wad.subarray(wad.readInt32LE(dir + i * 16), wad.readInt32LE(dir + i * 16) + wad.readInt32LE(dir + i * 16 + 4)));
  }
  const tx = L.get("TEXTURE1"), count = tx.readInt32LE(0), tex = [];
  for (let i = 0; i < count; i++) {
    const o = tx.readInt32LE(4 + i * 4), p = L.get("T" + String(i).padStart(3, "0")), w = tx.readInt16LE(o + 12), h = tx.readInt16LE(o + 14);
    let solid = true;
    for (let c = 0; c < w && solid; c++) { const q = p.readInt32LE(8 + c * 4); solid = p[q] === 0 && p[q + 1] === h && p[q + h + 4] === 0xff; }
    tex.push({ name: tx.toString("latin1", o, o + 8).replace(/\0.*$/, ""), w, h, solid });
  }
  const all = new Set(tex.map((t) => t.name));
  return {
    walls: tex.filter((t) => t.solid && t.h === 128 && t.w >= 64 && !/^(SW[12]|SKY)/.test(t.name)).map((t) => t.name),
    switches: tex.map((t) => t.name).filter((t) => t.startsWith("SW1") && all.has("SW2" + t.slice(3))),
    flats: names.slice(names.indexOf("F_START") + 1, names.indexOf("F_END")).filter((f) => !/SKY|NUKAGE|WATER|LAVA|BLOOD|SLIME/.test(f)),
  };
})();
function shot(name) {
  const ppm = Buffer.alloc(15 + 320 * 200 * 3); ppm.write("P6\n320 200\n255\n");
  for (let i = 0; i < 64000; i++) { ppm[15 + i * 3] = last[i * 4 + 2]; ppm[16 + i * 3] = last[i * 4 + 1]; ppm[17 + i * 3] = last[i * 4]; }
  fs.writeFileSync(`${out}/${name}.ppm`, ppm);
}
const ENTER = 13, USE = 0xa2, FIRE = 0xa3, UP = 0xad, LEFT = 0xac, RIGHT = 0xae, DOWN = 0xaf;
const LEVELS = Number(process.env.LEVELS ?? 5);
// [time ms, action, ...]: "key" code down?, "tap" code, "shot" name, "debug" n
let script, t;
if (process.env.MODE === "arcade") {
  // title -> menu -> Arcade; on each depth look around and clear it; then die and read the score screen.
  script = [[600, "shot", "0-title"], [700, "tap", ENTER], [1100, "shot", "1-menu"], [1200, "tap", DOWN], [1500, "shot", "2-menu-arcade"], [1600, "tap", ENTER]];
  t = 3200;
  for (let l = 0; l < 3; l++) {
    script.push([t, "shot", `${3 + l}a-depth${l}`], [t + 100, "key", UP, 1], [t + 1300, "key", UP, 0], [t + 1400, "key", LEFT, 1], [t + 2300, "key", LEFT, 0],
      [t + 2400, "tap", FIRE], [t + 2700, "shot", `${3 + l}b-depth${l}`], l ? [t + 2800, "debug", 1] : [t + 2800, "exit"]);
    t += 4500;
  }
  script.push([t, "shot", "6-depth3"], [t + 100, "debug", 2], [t + 1500, "shot", "7-score"], [t + 1600, "tap", USE], [t + 3200, "shot", "8-title-again"]);
} else {
  script = [[600, "shot", "0-title"], [700, "tap", ENTER], [1200, "tap", ENTER], [1700, "tap", ENTER]];
  t = 3200;
  for (let l = 1; l <= LEVELS; l++) {
    script.push([t, "shot", `${l}a-start`], [t + 100, "key", UP, 1], [t + 1600, "key", UP, 0], [t + 1700, "shot", `${l}b-walked`],
      [t + 1800, "key", LEFT, 1], [t + 2500, "key", LEFT, 0], [t + 2600, "key", UP, 1], [t + 3800, "key", UP, 0], [t + 3900, "tap", FIRE],
      [t + 4000, "tap", USE], [t + 4300, "shot", `${l}c-turned`], [t + 4400, "debug", 1]);
    t += 6000;
  }
  script.push([t, "shot", "9-run-complete"], [t + 600, "tap", ENTER], [t + 1000, "shot", "9b-menu-after"]);
}
const queue = [];
for (const [at, kind, a, b] of script) {
  if (kind === "tap") queue.push([at, "key", a, 1], [at + 120, "key", a, 0]); else queue.push([at, kind, a, b]);
}
queue.sort((p, q) => p[0] - q[0]);
try {
  x.dg_start();
  // Screen wipes run inside one engine call and spin on the clock; that time is not counted against the script.
  let clock = 0;
  while (queue.length) {
    const before = (now += 1000 / 35);
    x.dg_tick();
    clock += 1000 / 35 + Math.min(now - before, 5);
    while (queue.length && clock >= queue[0][0]) {
      const [, kind, a, b] = queue.shift();
      if (kind === "key") x.dg_key(b, a);
      if (kind === "debug") x.dg_debug(a);
      if (kind === "exit") console.log("pressed exit switch on line", x.dg_press_exit());
      if (kind === "shot") shot(a);
    }
  }
} catch (e) { console.log(log.split("\n").slice(-6).join("\n")); throw e; }
if (generated.length) console.log(generated.join("\n"));
console.log("frames:", frames, " sounds asked for:", [...sfx].map(([n, c]) => `${n}x${c}`).join(" "));
