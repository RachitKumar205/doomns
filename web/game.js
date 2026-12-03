// Stage two: everything that turns DNS records into a running game. It is stored in DNS with the game and
// handed the page's hooks: ui = { screen, status(text, error), step(text), fetchParts(names), dropParts(names) }.
// It starts the engine with only what the title screen needs, then loads each level's pictures, floors,
// sprites and layout from DNS when the level starts, and drops whatever the new level does not use.
import { bootWad, decodeGroup, decodeHud, decodeLevel, colourCube } from "./unpack.js";
import { lzmaDecode } from "./lzma.js";
import * as mapkit from "./mapkit.js";
import * as arcade from "./arcade.js";

const KEYS = {
  ArrowUp: 0xad, KeyW: 0xad, ArrowDown: 0xaf, KeyS: 0xaf, ArrowLeft: 0xac, ArrowRight: 0xae, KeyA: 44, KeyD: 46,
  Space: 0xa2, KeyE: 0xa2, ControlLeft: 0xa3, ControlRight: 0xa3, KeyF: 0xa3, ShiftLeft: 0xb6, ShiftRight: 0xb6,
  Enter: 13, Escape: 27, Backspace: 127, KeyY: 121, KeyN: 110, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52, Digit5: 53, Digit6: 54, Digit7: 55,
};
const TIC = 1000 / 35;
export const BOOT_PARTS = ["meta", "palette", "engine", "hud.pixels", "hud.mask", "title"];
const MONSTERS = new Set([3004, 9, 3001, 3002]);
const LEVEL_LUMPS = ["THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP"];

// The sounds are 12 kHz; decoding them at that rate keeps the decoded buffer a quarter of the size.
function audioContext() {
  try { return new AudioContext({ sampleRate: 12000 }); } catch { return new AudioContext(); }
}
const audio = audioContext(); // starts suspended; the Start click resumes it

const platform = {
  // The browser's own AV1 decoder does the heavy lifting.
  async decodeImage(bytes) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/avif" }), { colorSpaceConversion: "none" });
    const c = new OffscreenCanvas(bitmap.width, bitmap.height), g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    return g.getImageData(0, 0, c.width, c.height);
  },
};

// parts: the boot parts, already fetched (Map name -> { data, size }). Returns { size, play, footprint }.
export async function boot(ui, parts) {
  const { status, step } = ui;
  const lz = (name) => lzmaDecode(parts.get(name).data, parts.get(name).size);
  const meta = JSON.parse(new TextDecoder().decode(lz("meta")));
  const pal = parts.get("palette").data.slice(), cube = colourCube(pal);
  const engine = WebAssembly.compile(lz("engine"));
  const hud = decodeHud(meta, lz("hud.pixels"), lz("hud.mask"));
  const title = await decodeGroup(meta, "title", parts.get("title").data, cube, platform);
  parts.clear();
  const start = bootWad(meta, pal, hud, title);
  step("Built the start-up data: title, status bar, and stand-ins for everything else");

  // Sound arrives in the background; the game runs silent until it is in.
  let sfx = null;
  const where = new Map();
  ui.fetchParts(["sounds"]).then(async (got) => {
    sfx = await audio.decodeAudioData(got.get("sounds").data.slice().buffer);
    let at = 0;
    for (const [name, samples] of meta.sounds.items) { where.set(name, [at / meta.sounds.rate, samples / meta.sounds.rate]); at += samples; }
    ui.dropParts(["sounds"]); // decoded; the compressed copy is not kept
    step("Sound arrived");
  }).catch(() => status("The sounds could not be loaded, so the game is silent.", true));

  // ---------------------------------------------------------------- the engine
  const screen = ui.screen, sx = screen.getContext("2d"), frame = sx.createImageData(320, 200);
  frame.data.fill(255);
  let memory, x, vnow = 0;
  const bytesAt = (ptr, len) => new Uint8Array(memory.buffer, ptr, len); // memory can grow, so look each time
  const channels = new Map(); // engine channel -> { source, gain, pan, ends }
  const mix = (ch, volume, sep) => { ch.gain.gain.value = (volume / 127) * 0.8; ch.pan.pan.value = Math.max(-1, Math.min(1, (sep - 128) / 128)); };
  const stop = (id) => { const ch = channels.get(id); if (ch) { try { ch.source.stop(); } catch {} channels.delete(id); } };
  const text = new TextDecoder();
  // A new seed per page load; it is never stored.
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];

  // ---------------------------------------------------------------- what is in memory
  let wadBase = 0;
  const resident = new Map(); // group -> { ptr, bytes, names }
  let levelBlock = null;      // the layout of the level being played
  let ready = null, loading = null;

  async function install(names) {
    const missing = names.filter((g) => !resident.has(g));
    if (!missing.length) return;
    const got = await ui.fetchParts(missing);
    for (const g of missing) {
      if (resident.has(g)) continue;
      const lumps = await decodeGroup(meta, g, got.get(g).data, cube, platform);
      const total = lumps.reduce((n, [, d]) => n + d.length, 0), ptr = x.dg_malloc(total);
      let off = 0;
      for (const [n, d] of lumps) { bytesAt(ptr + off, d.length).set(d); x.dg_set_lump(start.at.get(n), ptr + off, d.length); off += d.length; }
      resident.set(g, { ptr, bytes: total, names: lumps.map(([n]) => n) });
    }
  }
  function evict(keep) {
    const gone = [];
    for (const [g, r] of resident) {
      if (keep.has(g)) continue;
      for (const n of r.names) { const i = start.at.get(n), [off, len] = start.stubAt(i); x.dg_set_lump(i, wadBase + off, len); }
      x.dg_free(r.ptr);
      resident.delete(g); gone.push(g);
    }
    if (gone.length) ui.dropParts(gone);
  }
  const ownedGroups = () => {
    const bits = x.dg_owned();
    return Object.entries(meta.weaponGroups).filter(([w]) => bits & (1 << w)).map(([, g]) => g);
  };

  // Everything one level needs, from the index in meta; for arcade, worked out from the level just generated.
  async function prepare(map, isArcade, depth) {
    let groups, levelLumps, slot;
    if (isArcade) {
      const L = arcade.generate(seed, depth, meta.arcade);
      const th = new DataView(L.THINGS.buffer), types = new Set();
      for (let i = 0; i < L.THINGS.length; i += 10) types.add(th.getInt16(i + 6, true));
      groups = [...meta.arcade.groups, "s.common", ...([...types].some((t) => MONSTERS.has(t)) ? ["s.monsters"] : []),
        ...[...types].map((t) => meta.thingGroups.pickups[t]).filter(Boolean)];
      const shape = mapkit.parseLevel(L);
      const all = { ...L, ...mapkit.buildNodes(shape), BLOCKMAP: mapkit.buildBlockmap(shape), REJECT: mapkit.buildReject(shape.sectors) };
      levelLumps = LEVEL_LUMPS.map((k) => all[k]);
      slot = start.levelAt.arcade;
    } else {
      const need = meta.needs[map], name = need.find((g) => g.startsWith("level."));
      groups = need.filter((g) => g !== name);
      const got = await ui.fetchParts([name]);
      levelLumps = decodeLevel(got.get(name).data, got.get(name).size, mapkit);
      ui.dropParts([name]); // decoded into the engine's copy below
      slot = start.levelAt[map];
    }
    groups = [...new Set([...groups, ...ownedGroups()])];
    // Nothing is drawn while a level loads, so let go of what the new level does not use first: the old and
    // new levels' data are never in memory together, which keeps the engine's memory from growing.
    evict(new Set(groups));
    if (levelBlock) { x.dg_free(levelBlock.ptr); levelBlock = null; }
    await install(groups);
    const total = levelLumps.reduce((n, d) => n + d.length, 0), ptr = x.dg_malloc(total);
    let off = 0;
    levelLumps.forEach((d, i) => { bytesAt(ptr + off, d.length).set(d); x.dg_set_lump(slot + i, ptr + off, d.length); off += d.length; });
    levelBlock = { ptr, bytes: total };
    step(`${isArcade ? `Arcade depth ${depth + 1}` : `Level ${map}`} ready: ${resident.size} groups in memory`);
  }

  const env = {
    js_frame(ptr) {
      const src = bytesAt(ptr, 320 * 200 * 4), dst = frame.data;
      for (let i = 0; i < 320 * 200 * 4; i += 4) { dst[i] = src[i + 2]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i]; }
      sx.putImageData(frame, 0, 0);
    },
    // The engine gets a clock that moves one tick per call to dg_tick, so it never sits waiting for time to pass.
    js_now: () => (vnow += 0.0001),
    js_sfx(namePtr, id, volume, sep) {
      if (!sfx) return;
      const raw = bytesAt(namePtr, 9), name = text.decode(raw.subarray(0, raw.indexOf(0)));
      const span = where.get(name);
      if (!span) return;
      stop(id);
      const source = audio.createBufferSource(), gain = audio.createGain(), pan = audio.createStereoPanner();
      source.buffer = sfx; source.connect(gain).connect(pan).connect(audio.destination);
      const ch = { source, gain, pan, ends: audio.currentTime + span[1] };
      mix(ch, volume, sep);
      source.start(0, span[0], span[1]);
      channels.set(id, ch);
    },
    js_sfx_update(id, volume, sep) { const ch = channels.get(id); if (ch) mix(ch, volume, sep); },
    js_sfx_stop: stop,
    js_sfx_playing: (id) => (channels.has(id) && channels.get(id).ends > audio.currentTime ? 1 : 0),
    // Asked by the engine before a level starts (and every tick while it waits): 1 once everything is in.
    js_level_ready(map, isArcade, depth) {
      const key = isArcade ? `arcade ${depth}` : `level ${map}`;
      if (ready === key) return 1;
      if (!loading || loading.key !== key) {
        loading = { key };
        prepare(map, !!isArcade, depth).then(() => { ready = key; loading = null; status(`Playing: ${key} came out of DNS.`); },
          (e) => { status(`Could not load ${key} from DNS: ${e.message} Back to the title.`, true); console.error(e); loading = null; x.dg_cancel_load(); });
      }
      return 0;
    },
  };
  let engineLog = "";
  const wasi = new Proxy({}, { get: (_, name) => (...a) => {
    if (name === "fd_write") {
      const v = new DataView(memory.buffer); let n = 0;
      for (let i = 0; i < a[2]; i++) { const p = v.getUint32(a[1] + 8 * i, true), l = v.getUint32(a[1] + 8 * i + 4, true); engineLog += text.decode(bytesAt(p, l)); n += l; }
      v.setUint32(a[3], n, true); return 0;
    }
    if (name === "proc_exit") throw new Error(engineLog.trim().split("\n").pop() || "The engine stopped.");
    return 52;
  } });
  const fallback = new Proxy(env, { get: (t, n) => t[n] ?? (() => -1) });
  x = (await WebAssembly.instantiate(await engine, { env: fallback, wasi_snapshot_preview1: wasi })).exports;
  memory = x.memory;
  x._initialize?.();
  // The start-up data goes straight into the engine's memory; this page keeps no copy.
  wadBase = x.dg_alloc(start.wad.length);
  bytesAt(wadBase, start.wad.length).set(start.wad);
  const size = start.wad.length;
  start.wad = null;

  const play = async () => {
    await audio.resume();
    x.dg_start();
    addEventListener("keydown", (e) => { const k = KEYS[e.code]; if (k) { e.preventDefault(); if (!e.repeat) x.dg_key(1, k); } });
    addEventListener("keyup", (e) => { const k = KEYS[e.code]; if (k) { e.preventDefault(); x.dg_key(0, k); } });
    screen.addEventListener("mousedown", () => x.dg_key(1, 0xa3));
    addEventListener("mouseup", () => x.dg_key(0, 0xa3));
    // A weapon picked up mid-level (or from a cheat) gets its on-screen sprites fetched in the background.
    // Back on the title screen (death or a finished run), nothing from the last level is kept.
    setInterval(() => {
      if (loading) return;
      if (x.dg_on_title()) {
        if (resident.size || levelBlock) {
          evict(new Set());
          if (levelBlock) { x.dg_free(levelBlock.ptr); levelBlock = null; }
          ready = null;
          step("Back at the title: every level's data let go");
        }
      } else if (ready) install(ownedGroups()).catch(() => {});
    }, 1000);

    let prev = performance.now(), owed = 0, stopped = false;
    const loop = () => {
      if (stopped) return;
      const now = performance.now();
      owed = Math.min(owed + now - prev, 200); prev = now;
      try {
        while (owed >= TIC) { vnow += TIC; x.dg_tick(); owed -= TIC; }
      } catch (e) { stopped = true; status(`The game stopped: ${e.message}`, true); return; }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };
  const footprint = () => ({
    engineMB: +(memory.buffer.byteLength / 1e6).toFixed(2),
    groups: [...resident.keys()],
    residentKB: Math.round(([...resident.values()].reduce((n, r) => n + r.bytes, 0) + (levelBlock?.bytes ?? 0)) / 1000),
    soundDecoded: !!sfx, soundRate: sfx?.sampleRate,
  });
  window.doom = { exports: x, footprint }; // for poking at from the console
  return { size, play };
}
