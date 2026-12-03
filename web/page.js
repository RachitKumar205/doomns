// The page's own script, stored in DNS with the game. It fetches records when stage two asks for them,
// checks each part's hash, and shows records arriving and being let go.
// The loader that fetched this page from DNS left its helpers and the records it already has.
const { zone: ZONE, resolve, z85: z85Decode, hash, manifest: M, have, t0: T0, manifestAnswer } = window.dnsBoot;
const PARALLEL = 16;
const $ = (id) => document.getElementById(id);
$("zone").textContent = ZONE;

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
  $("legend").replaceChildren(...Object.entries(KINDS).filter(([k]) => counts[k]).map(([k, v]) => {
    const li = document.createElement("li");
    li.style.color = `rgb(${v.rgb.join()})`;
    li.innerHTML = `<i></i><b>${v.label}</b> ${counts[k]} record${counts[k] === 1 ? "" : "s"}`;
    return li;
  }));
}

const stats = { records: 0, total: 0, bytes: 0, times: [], t0: T0, done: false };
function showStats() {
  // records whose data is in use right now, out of all of them
  $("s-records").textContent = `${cells.filter((c) => c.state === "here").length}/${stats.total || "?"}`;
  $("s-bytes").textContent = stats.bytes.toLocaleString("en");
  const sorted = [...stats.times].sort((a, b) => a - b);
  $("s-latency").textContent = sorted.length ? `${Math.round(sorted[sorted.length >> 1])} ms` : "–";
  if (!stats.done) $("s-elapsed").textContent = `${((performance.now() - stats.t0) / 1000).toFixed(1)} s`;
}
function logLine(name, right, via, retry) {
  const li = document.createElement("li");
  if (retry) li.className = "retry";
  for (const t of [name, right, via]) { const s = document.createElement("span"); s.textContent = t; li.append(s); }
  const log = $("log");
  log.append(li);
  while (log.children.length > 11) log.firstChild.remove();
}
const status = (text, error) => { $("status").textContent = text; $("status").classList.toggle("error", !!error); };
function step(text) {
  const li = document.createElement("li");
  li.className = "done"; li.textContent = `${text} · ${((performance.now() - stats.t0) / 1000).toFixed(1)} s`;
  $("steps").append(li);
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
  status(`The manifest lists ${COUNT} records. Fetching what the title screen needs…`);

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
  stats.done = true; showStats();
  status(`Ready after ${stats.records} of ${stats.total} records (${((performance.now() - stats.t0) / 1000).toFixed(1)} s). The rest arrive level by level as you play, and leave when a level no longer needs them.`);

  $("stage").classList.add("live");
  const start = $("start");
  start.hidden = false; start.focus();
  start.addEventListener("click", async () => {
    start.remove();
    $("screen").hidden = false; $("keys").hidden = false;
    document.body.classList.add("playing");
    try { await game.play(); } catch (e) { status(`The game could not start: ${e.message}`, true); }
  }, { once: true });
} catch (e) {
  status(e.message, true);
  console.error(e);
}
