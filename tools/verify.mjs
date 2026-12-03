// Reads every record back from public DNS (Cloudflare's and Google's DNS-over-HTTPS resolvers) and checks
// it decodes to exactly what was published. usage: node tools/verify.mjs <records.json> [--plain]
// --plain asks the same resolvers over ordinary DNS instead (for networks that intercept HTTPS to them).
import fs from "node:fs";
import { execFile } from "node:child_process";
const records = JSON.parse(fs.readFileSync(process.argv[2]));
const RESOLVERS = [
  ["1.1.1.1", (n) => `https://cloudflare-dns.com/dns-query?type=TXT&name=${n}`],
  ["8.8.8.8", (n) => `https://dns.google/resolve?type=TXT&name=${n}`],
];
const strip = (s) => s.replace(/["\s]/g, "");
const problems = [], times = [];
let next = 0;
const plain = process.argv.includes("--plain");
const dig = (server, name) => new Promise((res) => execFile("dig", [`@${server}`, "+short", "+tcp", "TXT", name], (e, out) => {
  const lines = e ? [] : out.trim().split("\n").filter(Boolean);
  res(lines.length ? { Status: 0, Answer: lines.map((data) => ({ type: 16, data })) } : { Status: 3 });
}));
async function check(r, k) {
  const [label, url] = RESOLVERS[k % 2];
  const t0 = performance.now();
  let body;
  if (plain) body = await dig(label, r.name);
  else {
    const res = await fetch(url(r.name), { headers: { accept: "application/dns-json" } }).catch((e) => {
      console.error(`Could not reach ${label} over HTTPS (${e.cause?.code ?? e.message}). If your network intercepts HTTPS, try --plain.`);
      process.exit(2);
    });
    body = await res.json().catch(() => ({}));
  }
  times.push(performance.now() - t0);
  const answers = (body.Answer || []).filter((a) => a.type === 16);
  if (answers.length !== 1) return problems.push(`${r.name} via ${label}: ${answers.length} TXT answers (status ${body.Status})`);
  if (strip(answers[0].data) !== strip(r.content)) problems.push(`${r.name} via ${label}: content differs`);
}
await Promise.all(Array.from({ length: 12 }, async () => { while (next < records.length) { const k = next++; await check(records[k], k); } }));
times.sort((a, b) => a - b);
console.log(`${records.length} records checked, alternating 1.1.1.1 and 8.8.8.8${plain ? " over plain DNS" : ""}; median answer ${Math.round(times[times.length >> 1])} ms, slowest ${Math.round(times.at(-1))} ms`);
console.log(problems.length ? `${problems.length} problems:\n  ${problems.slice(0, 20).join("\n  ")}` : "All records match.");
process.exit(problems.length ? 1 : 0);
