// The page's own script, stored in DNS with the game. It fetches records when stage two asks for them,
// checks each part's hash, and shows records arriving and being let go.
// The loader that fetched this page from DNS left its helpers and the records it already has.
const { zone: ZONE, resolve, z85: z85Decode, hash, manifest: M, have, t0: T0, manifestAnswer } = window.dnsBoot;
const PARALLEL = 16;
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- the game's look
// Fonts (STCFN for text, STTNUM for the status bar's big red digits), the menu skull, the status bar's stone
// and a floor texture, taken from the game data when the page was built.
const A = /*ASSETS*/null;
const atlas = new Image();
atlas.src = A.atlas;
const atlasReady = atlas.decode();
document.body.style.backgroundImage = `url(${A.floor})`;
for (const el of document.querySelectorAll(".box, .frame")) el.style.backgroundImage = `url(${A.stone})`;

// Draws text into a canvas at one pixel per game pixel; the browser scales it up with hard edges.
async function write(cv, lines, set = A.g, scale = 2, tint = null) {
  await atlasReady;
  lines = [].concat(lines).map((l) => String(l).toUpperCase());
  const lh = Math.max(...Object.values(set).map((g) => g[3]));
  const widthOf = (t) => [...t].reduce((w, c) => w + (set[c] ? set[c][2] + 1 : 4), 0);
  const W = Math.max(1, ...lines.map(widthOf)), H = lines.length * (lh + 2) - 2;
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.imageSmoothingEnabled = false;
  lines.forEach((t, row) => {
    let x = 0;
    for (const c of t) {
      const s = set[c];
      if (!s) { x += 4; continue; }
      g.drawImage(atlas, s[0], s[1], s[2], s[3], x, row * (lh + 2) + lh - s[3], s[2], s[3]);
      x += s[2] + 1;
    }
  });
  if (tint) {
    // Recolour the letters and cut them into the stone: dark shadow up-left, the letter itself in grey.
    const shape = g.getImageData(0, 0, W, H);
    g.globalCompositeOperation = "source-in"; g.fillStyle = tint; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = "destination-over";
    const shadow = new OffscreenCanvas(W, H), sg = shadow.getContext("2d");
    sg.putImageData(shape, 0, 0); sg.globalCompositeOperation = "source-in"; sg.fillStyle = "#0f0f0f"; sg.fillRect(0, 0, W, H);
    g.drawImage(shadow, -1, -1);
    g.globalCompositeOperation = "source-over";
  }
  cv.style.width = `${W * scale}px`; cv.style.maxWidth = "100%"; cv.style.height = "auto";
}
const LABEL = "#a7a7a7";
for (const cv of document.querySelectorAll(".label")) write(cv, cv.dataset.text, A.g, 2, LABEL);
// The menu skull, blinking as it does in the game.
function skull(cv, scale) {
  let on = 0;
  const draw = () => write(cv, String(on ^= 1), A.skull, scale);
  draw();
  return setInterval(draw, 270);
}
write($("logo"), "DOOMNS", A.g, 8);
const spinner = skull($("spinner"), 3);

// ---------------------------------------------------------------- the record map
const KINDS = {
  page: { label: "This page", colour: "--c-page", match: /^page/ },
  engine: { label: "Engine", colour: "--c-engine", match: /^engine/ },
  art: { label: "Art", colour: "--c-art", match: /^(a\.|s\.|title|hud|palette)/ },
  levels: { label: "Levels", colour: "--c-levels", match: /^level/ },
  sound: { label: "Sounds", colour: "--c-sound", match: /^sounds/ },
  code: { label: "Game logic", colour: "--c-code", match: /\.js$/ },
  meta: { label: "Index", colour: "--c-meta", match: /./ },
};
const css = getComputedStyle(document.documentElement);
const rgb = (name) => { const h = css.getPropertyValue(name).trim().slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
for (const k of Object.values(KINDS)) k.rgb = rgb(k.colour);
const RULE = rgb("--rule"), HOT = rgb("--hot");
const LEGEND = { page: "page", engine: "engine", art: "art", levels: "levels", sound: "sound", code: "code", meta: "index" };
for (const [k, text] of Object.entries(LEGEND)) {
  const item = document.createElement("span"), swatch = document.createElement("i"), cv = document.createElement("canvas");
  swatch.style.background = `rgb(${KINDS[k].rgb.join()})`;
  item.append(swatch, cv); $("legend").append(item);
  write(cv, text, A.g, 2, LABEL);
}

const grid = $("grid"), gx = grid.getContext("2d");
const CW = 36, CH = 40, GAP = 4, COLS = 19;
const cells = []; // { state: "waiting" | "asked" | "here", bytes, kind }
function drawCell(i) {
  const c = cells[i], x = (i % COLS) * (CW + GAP), y = Math.floor(i / COLS) * (CH + GAP);
  gx.clearRect(x, y, CW, CH);
  if (c.state === "dropped") {
    // fetched, used, and let go: a faint tile in its colour
    const [r, g, b] = KINDS[c.kind || "meta"].rgb;
    gx.fillStyle = `rgba(${r},${g},${b},0.14)`; gx.fillRect(x, y, CW, CH);
    gx.strokeStyle = `rgba(${r},${g},${b},0.55)`; gx.strokeRect(x + 0.5, y + 0.5, CW - 1, CH - 1);
    return;
  }
  if (c.state !== "here") {
    gx.strokeStyle = `rgb(${(c.state === "asked" ? HOT : RULE).join()})`;
    gx.strokeRect(x + 0.5, y + 0.5, CW - 1, CH - 1);
    return;
  }
  // The record's own bytes, one pixel each, tinted by what they belong to.
  const bytes = c.bytes ?? c.fresh;
  if (!bytes) return;
  const img = gx.createImageData(CW, CH), [r, g, b] = KINDS[c.kind || "meta"].rgb;
  for (let p = 0; p < CW * CH; p++) {
    const v = p < bytes.length ? 0.22 + (bytes[p] / 255) * 0.78 : 0.12;
    img.data[p * 4] = r * v; img.data[p * 4 + 1] = g * v; img.data[p * 4 + 2] = b * v; img.data[p * 4 + 3] = 255;
  }
  gx.putImageData(img, x, y);
}
function setCells(count) {
  grid.width = COLS * (CW + GAP) - GAP;
  grid.height = Math.ceil(count / COLS) * (CH + GAP) - GAP;
  for (let i = 0; i < count; i++) { cells.push({ state: "waiting" }); drawCell(i); }
}
// Once the first data record is in, its index says which bytes are what; colour every tile to match.
function labelCells(index, chunkBytes) {
  const counts = {};
  for (let i = 1; i < cells.length; i++) {
    const mid = (i - 1) * chunkBytes + chunkBytes / 2;
    const part = index.find((p) => mid >= p.from && mid < p.to);
    const kind = !part ? "meta" : Object.keys(KINDS).find((k) => KINDS[k].match.test(part.name));
    cells[i].kind = kind; counts[kind] = (counts[kind] || 0) + 1;
    if (cells[i].state === "here" && cells[i].bytes) drawCell(i);
  }
}

const stats = { records: 0, total: 0, bytes: 0, times: [], t0: T0, done: false };
const shown = {};
function showStats() {
  const sorted = [...stats.times].sort((a, b) => a - b);
  const values = { "n-records": stats.records, "n-kb": Math.round(stats.bytes / 1000), "n-ms": sorted.length ? Math.round(sorted[sorted.length >> 1]) : 0 };
  for (const [id, v] of Object.entries(values)) if (shown[id] !== v) { shown[id] = v; write($(id), v, A.n, 3); }
}
// No running commentary: only errors are shown, in the game's font.
const logLine = () => {};
const step = () => {};
function status(text, error) {
  if (!error) return;
  const words = text.replace(/[^\x21-\x5f\x61-\x7a ]/g, "").split(" "), lines = [""];
  for (const w of words) { if ((lines.at(-1) + " " + w).length > 34) lines.push(w); else lines[lines.length - 1] += (lines.at(-1) ? " " : "") + w; }
  write($("error"), lines, A.g, 2);
  $("error").hidden = false; $("loading").hidden = true;
}

// ---------------------------------------------------------------- records on demand
// Only what the title screen needs is fetched up front. Stage two asks for each level's parts when the level
// starts (fetchParts) and says when it has let parts go (dropParts); the record map shows both.
async function moduleFrom(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  const url = URL.createObjectURL(new Blob([await new Response(stream).arrayBuffer()], { type: "text/javascript" }));
  try { return await import(/* @vite-ignore */ url); } finally { URL.revokeObjectURL(url); }
}

const m = M;
if (m.v !== "doomdns3") throw new Error("The manifest record is not one this page understands.");
const COUNT = Number(m.n), CHUNK = Number(m.r), HASHES = m.x.split(",");
let index = null; // [{ name, from, to, size }] from record 0
const inFlight = new Map(); // record number -> Promise<bytes>
let liveParts = new Set();  // parts in use, for the record map

function getRecord(i) {
  if (!inFlight.has(i)) {
    inFlight.set(i, (async () => {
      cells[i + 1].state = "asked"; drawCell(i + 1);
      const r = have.get(i) ?? await resolve(`${i}.${ZONE}`, i, (n, e) => logLine(n, "retry", e.message, true));
      have.delete(i);
      const bytes = r.bytes ?? z85Decode(r.text);
      cells[i + 1].state = "here"; cells[i + 1].bytes = index ? null : bytes; cells[i + 1].fresh = bytes; drawCell(i + 1); cells[i + 1].fresh = null;
      stats.records++; stats.bytes += bytes.length; stats.times.push(r.ms);
      logLine(`${i}.${ZONE}`, `${bytes.length.toLocaleString("en")} B  ${Math.round(r.ms)} ms`, r.via);
      return bytes;
    })().finally(() => inFlight.delete(i)));
  }
  return inFlight.get(i);
}
const recordsOf = (p) => { const out = []; for (let i = Math.floor(p.from / CHUNK); i * CHUNK < p.to; i++) out.push(i); return out; };

// Fetches whole parts, checks each against its hash in the manifest, and returns Map name -> { data, size }.
async function fetchParts(names) {
  const want = names.map((n) => index.findIndex((p) => p.name === n));
  if (want.includes(-1)) throw new Error(`No such part: ${names[want.indexOf(-1)]}`);
  const records = [...new Set(want.flatMap((k) => recordsOf(index[k])))];
  const got = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, records.length) }, async () => {
    while (next < records.length) { const i = records[next++]; got.set(i, await getRecord(i)); }
  }));
  const out = new Map();
  for (const k of want) {
    const p = index[k], data = new Uint8Array(p.to - p.from);
    for (const i of recordsOf(p)) {
      const start = i * CHUNK, bytes = got.get(i), a = Math.max(p.from, start), b = Math.min(p.to, start + bytes.length);
      data.set(bytes.subarray(a - start, b - start), a - p.from);
    }
    if ((await hash(data)) !== HASHES[k]) throw new Error(`The records for "${p.name}" do not match the hash in the manifest, so nothing was run.`);
    out.set(p.name, { data, size: p.size });
    liveParts.add(p.name);
  }
  showStats();
  return out;
}
// Marks the records of parts that were let go, unless another part still in use shares the record.
function dropParts(names) {
  for (const n of names) liveParts.delete(n);
  const live = new Set(index.filter((p) => liveParts.has(p.name)).flatMap(recordsOf));
  for (const n of names) {
    const p = index.find((q) => q.name === n);
    for (const i of recordsOf(p)) if (!live.has(i) && cells[i + 1].state === "here") { cells[i + 1].state = "dropped"; drawCell(i + 1); }
  }
  stats.dropped = cells.filter((c) => c.state === "dropped").length;
  showStats();
}

async function startGame() {
  stats.total = COUNT + 1; stats.records = 1; stats.times.push(manifestAnswer.ms);
  setCells(COUNT + 1);
  cells[0] = { state: "here", bytes: new TextEncoder().encode(manifestAnswer.text), kind: "meta" }; drawCell(0);
  logLine(`m.${ZONE}`, `${Math.round(manifestAnswer.ms)} ms`, manifestAnswer.via);

  // Record 0 holds the index of parts, with its own hash in the manifest.
  const first = await getRecord(0), v = new DataView(first.buffer, first.byteOffset, first.byteLength), n = v.getUint32(0, true);
  if ((await hash(first.subarray(0, 4 + n * 20))) !== m.i) throw new Error("The bundle's index does not match the manifest, so nothing was run.");
  index = [];
  let pos = 4 + n * 20;
  for (let k = 0; k < n; k++) {
    const o = 4 + k * 20, len = v.getUint32(o + 12, true);
    index.push({ name: new TextDecoder().decode(first.subarray(o, o + 12)).replace(/\0.*$/, ""), from: pos, to: pos + len, size: v.getUint32(o + 16, true) });
    pos += len;
  }
  labelCells(index, CHUNK);
  for (const c of cells) if (c.state === "here") c.bytes = null;
  liveParts.add("page.html");

  const code = await fetchParts(["game.js"]);
  const stage = await moduleFrom(code.get("game.js").data);
  dropParts(["game.js"]);
  step("Started the code that came out of DNS");
  const parts = await fetchParts(stage.BOOT_PARTS);
  const game = await stage.boot({ screen: $("screen"), status, step, fetchParts, dropParts }, parts);
  dropParts(stage.BOOT_PARTS);
  return game;
}

const ticker = setInterval(showStats, 100);
try {
  const game = await startGame();
  stats.done = true; showStats(); clearInterval(ticker);
  setInterval(showStats, 500); // levels keep fetching records as you play
  clearInterval(spinner); $("loading").hidden = true;

  const start = $("start");
  write($("start-label"), "START", A.g, 5);
  const blink = skull($("skull"), 3);
  start.hidden = false; start.focus();
  const go = async () => {
    removeEventListener("keydown", onKey);
    clearInterval(blink); start.remove();
    $("frame").hidden = false;
    try { await game.play(); } catch (e) { status(`The game could not start: ${e.message}`, true); }
  };
  const onKey = (e) => { if (e.code === "Enter" || e.code === "Space") { e.preventDefault(); go(); } };
  addEventListener("keydown", onKey);
  start.addEventListener("click", go, { once: true });
} catch (e) {
  clearInterval(ticker);
  status(e.message, true);
  console.error(e);
}
