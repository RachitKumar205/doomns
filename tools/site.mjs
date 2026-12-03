// Writes the minified loader, the only file deployed (everything else is in DNS), to build/site/ for
// Cloudflare (wrangler) and to docs/ for GitHub Pages.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "build/site");
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const loader = execFileSync("node", [path.join(root, "tools/webbuild.mjs"), "loader"]);
fs.writeFileSync(path.join(out, "index.html"), loader);
// The same file for GitHub Pages, which serves the repository's docs/ folder.
const docs = path.join(root, "docs");
fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(docs, "index.html"), loader);
fs.writeFileSync(path.join(docs, ".nojekyll"), "");
console.log(`build/site/index.html and docs/index.html: ${loader.length.toLocaleString("en")} bytes`);
