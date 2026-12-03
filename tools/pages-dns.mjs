// Points a subdomain at the GitHub Pages site: a CNAME record, DNS only (GitHub issues the HTTPS certificate).
// usage: CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ZONE_ID=... node tools/pages-dns.mjs [name] [target]
// defaults: doomns.rachit-kumar.com -> rachitkumar205.github.io. Creates the record, or updates it if it exists.
const [name = "doomns.rachit-kumar.com", target = "rachitkumar205.github.io"] = process.argv.slice(2);
const token = process.env.CLOUDFLARE_API_TOKEN, zone = process.env.CLOUDFLARE_ZONE_ID;
if (!token || !zone) { console.error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID first."); process.exit(1); }
async function call(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(`Cloudflare API ${res.status}: ${body?.errors?.map((e) => `${e.code} ${e.message}`).join("; ") ?? "no detail"}`);
  return body;
}
const existing = (await call(`/dns_records?${new URLSearchParams({ name })}`)).result;
const other = existing.find((r) => r.type !== "CNAME");
if (other) { console.error(`${name} already has a ${other.type} record; not touching it.`); process.exit(1); }
const record = { type: "CNAME", name, content: target, proxied: false, ttl: 300, comment: "GitHub Pages for the doomns loader" };
if (existing.length) await call(`/dns_records/${existing[0].id}`, { method: "PUT", body: JSON.stringify(record) });
else await call("/dns_records", { method: "POST", body: JSON.stringify(record) });
console.log(`${existing.length ? "Updated" : "Created"}: ${name} CNAME ${target} (DNS only)`);
