# doomns: the DOOM engine, served from DNS

The game is stored as 184 TXT records under `d.rachit-kumar.com`: the engine (DOOM compiled to WebAssembly),
four [Freedoom](https://freedoom.github.io/) levels, all art and sound, the page you see, and the code that
unpacks it. The only file served over HTTP is a 2.5 KB loader. It asks public DNS-over-HTTPS resolvers
(Cloudflare's and Google's) for the records, checks each part's hash against the manifest record, and runs
what comes back.

Nothing loads that isn't needed yet. The title screen needs 71 records; each level's walls, floors, sprites
and layout are fetched when it starts and let go when the next level doesn't use them.

## How it works

1. **Loader** (`web/index.html`, served as `docs/index.html`): reads the manifest `m.d.rachit-kumar.com`,
   fetches the first few records, checks the page's hash, and swaps the page in.
2. **Page** (`web/page.html`, `page.js`, `style.css`, stored in DNS): fetches records on demand and draws the
   record map, where tiles fill in as records arrive and fade when their data is let go.
3. **Stage two** (`web/game.js` with `unpack.js`, `lzma.js`, `mapkit.js`, `arcade.js`, stored in DNS): starts
   the engine with stand-ins for every picture, then loads and drops groups of data per level, using the
   index in the bundle's metadata (`meta.needs`, `meta.thingGroups`, `meta.weaponGroups`).
4. **Engine** (`engine/`): [doomgeneric](https://github.com/ozkl/doomgeneric) patched for the browser:
   no files, saves, config, demos or automap; a title screen, campaign and an arcade mode with generated
   levels; waits on screen while a level's data arrives from DNS.

Images are packed into AV1 sheets (decoded by the browser), see-through shapes are context-coded, levels
are stored without their BSP data (rebuilt in the browser), and sound is one 6 kbps Opus stream.

## Layout

| Path | What |
|---|---|
| `engine/` | Browser platform layer, patches and stubs applied to doomgeneric, build script |
| `web/` | Loader, page, stage two and the decoders |
| `tools/` | Cut-down data builder, packer, record splitter, publish/verify scripts, local test server |
| `dist/records.json` | The records as published |
| `docs/` | The loader, for GitHub Pages |

## Building

Needs Emscripten, Node, Python 3 with numpy and Pillow, and ffmpeg built with SVT-AV1 and libopus.

```sh
# third-party sources (not in this repository)
mkdir -p vendor/freedoom && curl -L -o vendor/freedoom/freedoom-0.13.0.zip \
  https://github.com/freedoom/freedoom/releases/download/v0.13.0/freedoom-0.13.0.zip
(cd vendor/freedoom && unzip freedoom-0.13.0.zip)
git clone https://github.com/ozkl/doomgeneric vendor/doomgeneric   # built against e257a09

npm install
npm run engine   # build/engine/doom.wasm
npm run data     # build/cut/doom.wad: the four levels, re-dressed in E1M1's textures
npm run pack     # build/pack/bundle.bin -> dist/records.json (must fit 190 records)
npm run site     # docs/index.html and build/site/index.html
```

## Testing locally

```sh
npm run dev                          # http://localhost:8787, records served from dist/ by a stand-in resolver
UPSTREAM=public node tools/dev.mjs   # answers from the real published records over plain DNS
```

Open `http://localhost:8787/?dns=public` to use the real DNS-over-HTTPS resolvers from a local page.
`BREAK=<n>` or `MISSING=<n>` on the dev server corrupts or withholds record `n`.

## Publishing

```sh
export CLOUDFLARE_API_TOKEN=...   # "Edit zone DNS" on the zone only
export CLOUDFLARE_ZONE_ID=...
node tools/publish.mjs dist/records.json --apply
node tools/verify.mjs dist/records.json    # add --plain on networks that intercept HTTPS to the resolvers
```

The loader is deployed by GitHub Pages from `docs/` at https://doomns.rachit-kumar.com (`docs/CNAME`; the
Cloudflare record is made by `node tools/pages-dns.mjs`), or to Cloudflare with `npm run deploy`.

## Known limitation

Networks that intercept or block DNS-over-HTTPS (some company firewalls do) stop the loader from reaching
the resolvers, and the page shows "Failed to fetch".

## Licences

- The engine and this repository's engine changes: GNU GPL v2 (`LICENSE`), from doomgeneric / Chocolate Doom
  and id Software's DOOM source release.
- Game data: Freedoom, BSD-style licence (`licences/FREEDOOM-COPYING.txt`), cut down and recompressed.
- This is not id Software's DOOM game data.
