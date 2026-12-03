// Writes the game's TXT records to the Cloudflare zone. Without --apply it only prints what it would do.
// usage: CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ZONE_ID=... node tools/publish.mjs <records.json> [--apply]
// The token needs "Zone > DNS > Edit" on this zone only.
// Optional: TTL (seconds, default 300), ZONE_LIMIT (records the zone may hold, default 200).
import fs from "node:fs";
const [file, flag] = process.argv.slice(2);
const apply = flag === "--apply";
const records = JSON.parse(fs.readFileSync(file));
const COMMENT = "doomdns";           // marks the records this script owns, so it never touches anything else
const token = process.env.CLOUDFLARE_API_TOKEN, zone = process.env.CLOUDFLARE_ZONE_ID;
const TTL = Number(process.env.TTL ?? 300), LIMIT = Number(process.env.ZONE_LIMIT ?? 200);
const base = records[0].name.slice(2); // d.rachit-kumar.com
const domain = base.split(".").slice(-2).join(".");

console.log(`${records.length} TXT records: m.${base} and 0..${records.length - 2}.${base}, TTL ${TTL} s`);
console.log(`longest content: ${Math.max(...records.map((r) => r.content.length))} characters (Cloudflare's limit is 2,048)`);
if (!apply) { console.log("Dry run: nothing was sent. Add --apply to publish."); process.exit(0); }
if (!token || !zone) { console.error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID first."); process.exit(1); }

async function call(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(`Cloudflare API ${res.status}: ${body?.errors?.map((e) => `${e.code} ${e.message}`).join("; ") ?? "no detail"}`);
  return body;
}

// 1. Is this the right zone? (A DNS-only token may not be allowed to read the zone itself; then check record names.)
const zoneName = await call("").then((b) => b.result.name, () => null);
const sample = (await call("/dns_records?per_page=100")).result;
const seen = zoneName ?? sample[0]?.zone_name ?? sample[0]?.name;
if (seen && !seen.endsWith(domain)) { console.error(`This zone is ${seen}, not ${domain}. Nothing was changed.`); process.exit(1); }
console.log(`zone: ${zoneName ?? `(name not readable with this token; records seen: ${sample.slice(0, 3).map((r) => r.name).join(", ") || "none"})`}`);

// 2. Will it fit?
const old = [];
for (let page = 1; ; page++) {
  const q = new URLSearchParams({ type: "TXT", "comment.startswith": COMMENT, per_page: "1000", page: String(page) });
  const body = await call(`/dns_records?${q}`);
  old.push(...body.result);
  if (page >= (body.result_info?.total_pages ?? 1)) break;
}
const total = (await call("/dns_records?per_page=5")).result_info.total_count;
const after = total - old.length + records.length;
console.log(`zone has ${total} records (${old.length} from an earlier publish); after publishing: ${after} of ${LIMIT}`);
if (after > LIMIT) { console.error(`That is over the zone's ${LIMIT}-record limit. Nothing was changed.`); process.exit(1); }

// 3. The records are filled to exactly 2,048 characters. Check Cloudflare accepts one before touching anything.
const longest = records.reduce((a, b) => (b.content.length > a.content.length ? b : a));
const probe = await call("/dns_records", { method: "POST", body: JSON.stringify({ type: "TXT", name: `preflight.${base}`, content: longest.content, ttl: 60, comment: COMMENT }) });
await call(`/dns_records/${probe.result.id}`, { method: "DELETE" });
console.log("preflight: a full-size record was accepted");

// 4. Replace name by name. Each batch deletes the old records under some names and writes the new ones under the
//    same names; Cloudflare applies a batch's deletes before its posts, as one change. So the zone never holds
//    both sets at once (which is what ran it over its record quota before), and a name never has two values.
//    The manifest goes last: until the new one exists, visitors still start from a consistent set.
const posts = records.map((r) => ({ type: "TXT", name: r.name, content: r.content, ttl: TTL, comment: COMMENT }));
const order = [...posts.slice(1), posts[0]];
const oldByName = new Map();
for (const r of old) oldByName.set(r.name, [...(oldByName.get(r.name) ?? []), r.id]);
let removed = 0;
for (let i = 0; i < order.length; i += 50) {
  const chunk = order.slice(i, i + 50);
  const deletes = chunk.flatMap((p) => oldByName.get(p.name) ?? []).map((id) => ({ id }));
  for (const p of chunk) oldByName.delete(p.name);
  await call("/dns_records/batch", { method: "POST", body: JSON.stringify({ deletes, posts: chunk }) });
  removed += deletes.length;
  console.log(`  ${Math.min(i + 50, order.length)}/${order.length} written (${deletes.length} old records replaced)`);
}
// Old records under names the new set no longer uses.
const leftover = [...oldByName.values()].flat().map((id) => ({ id }));
for (let i = 0; i < leftover.length; i += 100) {
  await call("/dns_records/batch", { method: "POST", body: JSON.stringify({ deletes: leftover.slice(i, i + 100) }) });
}
if (leftover.length) console.log(`  removed ${leftover.length} old records no longer used`);
console.log(`Published. Check it with: node tools/verify.mjs ${file}`);
