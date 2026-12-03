// Local stand-in for production (RECORDS picks another records file; BREAK and MISSING inject faults;
// UPSTREAM=public answers from the real records on 1.1.1.1 and 8.8.8.8 over plain DNS): serves the loader (the one file that is served over HTTP), and answers DNS-over-HTTPS style queries
// from build/pack/records.json instead of real DNS. usage: node tools/dev.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, execFile } from "node:child_process";
let bridged = 0;
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2] ?? process.env.PORT ?? 8787);
http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/dns-query" && process.env.UPSTREAM === "public") {
    // Bridge: answer from the real public resolvers over plain DNS (for networks that intercept DNS-over-HTTPS).
    const name = url.searchParams.get("name") ?? "", server = (bridged++ % 2) ? "8.8.8.8" : "1.1.1.1";
    return execFile("dig", [`@${server}`, "+short", "+tcp", "TXT", name], (e, out) => {
      const lines = e ? [] : out.trim().split("\n").filter(Boolean);
      const body = lines.length ? { Status: 0, Answer: lines.map((data) => ({ name: name + ".", type: 16, TTL: 300, data })), via: server } : { Status: 3 };
      res.writeHead(200, { "content-type": "application/dns-json" }).end(JSON.stringify(body));
    });
  }
  if (url.pathname === "/dns-query") {
    const records = JSON.parse(fs.readFileSync(path.join(root, process.env.RECORDS ?? "build/pack/records.json")));
    let hit = records.find((r) => r.name === url.searchParams.get("name"));
    // Fault injection for testing: BREAK=12 serves record 12 with one character changed; MISSING=12 says it does not exist.
    const n = hit && hit.name.split(".")[0];
    if (hit && n === process.env.MISSING) hit = null;
    if (hit && n === process.env.BREAK) hit = { ...hit, content: hit.content.replace(/[0-9a-z]/, (c) => (c === "0" ? "1" : "0")) };
    const body = JSON.stringify(hit ? { Status: 0, Answer: [{ name: hit.name + ".", type: 16, TTL: 3600, data: hit.content }] } : { Status: 3 });
    // real resolvers take tens of milliseconds
    return setTimeout(() => res.writeHead(200, { "content-type": "application/dns-json" }).end(body), 15 + Math.random() * 60);
  }
  if (url.pathname !== "/") return res.writeHead(404).end("not found");
  // the same minified loader that gets deployed
  const loader = execFileSync("node", [path.join(root, "tools/webbuild.mjs"), "loader"]);
  res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(loader);
}).listen(port, () => console.log(`http://localhost:${port}`));
