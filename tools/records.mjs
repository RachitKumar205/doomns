// Splits the bundle into the TXT records that go into DNS, and joins them back.
// Each record holds 1,620 bytes as Z85 characters, written as quoted 255-character strings.
// usage: node tools/records.mjs <bundle.bin> <records.json> [zone]
import fs from "node:fs";
import crypto from "node:crypto";

// 1,620 bytes = 2,025 Z85 characters, in 8 quoted strings with spaces between: exactly Cloudflare's 2,048-character limit.
export const CHUNK_BYTES = 1620;
const Z85 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#";

export function z85Encode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    let v = ((bytes[i] << 24) | ((bytes[i + 1] ?? 0) << 16) | ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0)) >>> 0;
    let five = "";
    for (let k = 0; k < 5; k++) { five = Z85[v % 85] + five; v = Math.floor(v / 85); }
    out += five;
  }
  return out;
}
const quote = (s) => s.match(/.{1,255}/g).map((p) => `"${p}"`).join(" ");

export function toRecords(bundle, zone) {
  const records = [];
  const count = Math.ceil(bundle.length / CHUNK_BYTES);
  for (let i = 0; i < count; i++) {
    records.push({ name: `${i}.${zone}`, content: quote(z85Encode(bundle.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES))) });
  }
  // Every part and the index get their own hash, so each part can be checked and used as soon as it is in.
  // first 16 bytes of SHA-256, base64url: short enough for every part's hash to fit in the manifest record
  const sha = (b) => crypto.createHash("sha256").update(b).digest().subarray(0, 16).toString("base64url");
  const v = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength), n = v.getUint32(0, true), hashes = [];
  let pos = 4 + n * 20;
  for (let k = 0; k < n; k++) { const len = v.getUint32(4 + k * 20 + 12, true); hashes.push(sha(bundle.subarray(pos, pos + len))); pos += len; }
  records.unshift({ name: `m.${zone}`, content: quote(`v=doomdns3;n=${count};s=${bundle.length};r=${CHUNK_BYTES};i=${sha(bundle.subarray(0, 4 + n * 20))};x=${hashes.join(",")}`) });
  return records;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [bundlePath, outPath, zone = "d.rachit-kumar.com"] = process.argv.slice(2);
  const records = toRecords(new Uint8Array(fs.readFileSync(bundlePath)), zone);
  fs.writeFileSync(outPath, JSON.stringify(records));
  const longest = Math.max(...records.map((r) => r.content.length));
  console.log(`${records.length} records (1 manifest + ${records.length - 1} data) for ${zone}; longest TXT content ${longest} characters`);
}
