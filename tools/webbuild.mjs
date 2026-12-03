// Builds the two web pieces from web/:
//   page   - web/page.html with style.css and page.js minified and inlined (stored in DNS)
//   loader - web/index.html with its script minified (the only file served over HTTP)
//   game   - web/game.js bundled with the unpacker, decoders, BSP builder and level generator (stored in DNS)
// usage: node tools/webbuild.mjs page|loader|game  (writes to stdout)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const read = (f) => fs.readFileSync(path.join(web, f), "utf8");
const js = async (code) => (await esbuild.transform(code, { minify: true, format: "esm", target: "es2022" })).code.trim();
const html = (s) => s.replace(/>\s+</g, "><").replace(/\n\s*/g, " ").trim();

const what = process.argv[2];
let out;
if (what === "page") {
  const css = (await esbuild.transform(read("style.css"), { loader: "css", minify: true })).code.trim();
  // The game's own fonts, skull and textures, taken from the game data by tools/pack.py (PAGE_ASSETS).
  const assets = process.env.PAGE_ASSETS ? fs.readFileSync(process.env.PAGE_ASSETS, "utf8") : "null";
  const script = await js(read("page.js").replace("/*ASSETS*/null", () => assets));
  if (script.includes("</script")) throw new Error("the page script must not contain a closing script tag");
  out = html(read("page.html")).replace("/*STYLE*/", () => css).replace("/*SCRIPT*/", () => script);
} else if (what === "loader") {
  const src = read("index.html"), a = src.indexOf("<script type=\"module\">") + 22, b = src.indexOf("</script>");
  out = html(src.slice(0, a)) + (await js(src.slice(a, b))) + "</script>";
} else if (what === "game") {
  out = (await esbuild.build({ entryPoints: [path.join(web, "game.js")], bundle: true, format: "esm", minify: true, write: false, target: "es2022" })).outputFiles[0].text;
} else throw new Error("say page, loader or game");
process.stdout.write(out);
