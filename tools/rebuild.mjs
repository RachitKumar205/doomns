// Replaces every level's BSP, blockmap and reject in a WAD with ones built by web/mapkit.js.
// usage: node tools/rebuild.mjs <in.wad> <out.wad>
import fs from "node:fs";
import { buildNodes, buildBlockmap, buildReject, parseLevel } from "../web/mapkit.js";
const [inPath, outPath] = process.argv.slice(2);
const wad = fs.readFileSync(inPath);
const n = wad.readInt32LE(4), dir = wad.readInt32LE(8);
const lumps = [];
for (let i = 0; i < n; i++) {
  const pos = wad.readInt32LE(dir + i * 16), size = wad.readInt32LE(dir + i * 16 + 4);
  lumps.push({ name: wad.toString("latin1", dir + i * 16 + 8, dir + i * 16 + 16).replace(/\0.*$/, ""), data: new Uint8Array(wad.subarray(pos, pos + size)) });
}
for (let i = 0; i < lumps.length; i++) {
  if (!/^E\dM\d$/.test(lumps[i].name)) continue;
  const m = Object.fromEntries(lumps.slice(i + 1, i + 11).map((l) => [l.name, l]));
  const level = parseLevel({ VERTEXES: m.VERTEXES.data, LINEDEFS: m.LINEDEFS.data, SECTORS: m.SECTORS.data });
  const before = { segs: m.SEGS.data.length / 12, subs: m.SSECTORS.data.length / 4, nodes: m.NODES.data.length / 28 };
  const t0 = performance.now();
  const built = buildNodes(level);
  const ms = performance.now() - t0;
  for (const k of ["VERTEXES", "SEGS", "SSECTORS", "NODES"]) m[k].data = built[k];
  m.BLOCKMAP.data = buildBlockmap(level);
  m.REJECT.data = buildReject(level.sectors);
  console.log(`${lumps[i].name}: segs ${before.segs} -> ${built.SEGS.length / 12}, subsectors ${before.subs} -> ${built.SSECTORS.length / 4}, ` +
    `nodes ${before.nodes} -> ${built.NODES.length / 28}, ${ms.toFixed(0)} ms`);
}
let pos = 12; const parts = [], entries = [];
for (const l of lumps) { entries.push([pos, l.data.length, l.name]); parts.push(Buffer.from(l.data)); pos += l.data.length; }
const head = Buffer.alloc(12); head.write("IWAD"); head.writeInt32LE(lumps.length, 4); head.writeInt32LE(pos, 8);
const d = Buffer.alloc(lumps.length * 16);
entries.forEach(([p, s, name], i) => { d.writeInt32LE(p, i * 16); d.writeInt32LE(s, i * 16 + 4); d.write(name, i * 16 + 8, "latin1"); });
fs.writeFileSync(outPath, Buffer.concat([head, ...parts, d]));
