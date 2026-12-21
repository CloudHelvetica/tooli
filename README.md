# Tooli

**Private tools that run in your browser.** Fast, open-source tools for PDFs, images, files and code. Nothing is uploaded: everything runs on your device, even offline.

- **Private by design** — no ads, no analytics, no trackers. Your input never leaves the page[^1].
- **Instant** — tools update as you type; `⌘K` / `Ctrl+K` / `/` jumps between them.
- **Works offline, installable** — a service worker caches the site; installed, Tooli shows up in _Open with_ for PDFs and images (Chrome, Edge) and in the Android share sheet.
- **Static & self-hostable** — the build is plain HTML/CSS/JS; host it anywhere.
- **Easy to extend** — a tool is one folder. No registry, router or nav to edit.

[^1]: Tools that need the network say so on their page (e.g. DNS Lookup sends the domain to the DoH resolver you pick).

## Quick start

```sh
npm install
npm run dev        # http://localhost:4321
```

The first run also downloads Alpine Linux (~34 MB) for the Linux sandbox into `.cache/`.

| Command                | What it does                                         |
| :--------------------- | :--------------------------------------------------- |
| `npm run dev`          | Dev server with hot reload                           |
| `npm run new-tool`     | Scaffold a new tool (see below)                      |
| `npm test`             | Unit tests (Vitest) for every tool's logic           |
| `npm run check`        | Type-check `.astro` and `.ts` files                  |
| `npm run build`        | Production build to `dist/`                          |
| `npm run test:e2e`     | Opens every built page in headless Chromium, offline |
| `npm run test:sandbox` | Boots the Linux sandbox image in v86 (after a build) |
| `npm run verify`       | check + test + build — what CI runs                  |
| `npm run format`       | Prettier                                             |

## Add a tool in two minutes

```sh
npm run new-tool -- slugify "Slugify" text
```

creates a working page at `/slugify`:

```
src/tools/slugify/
├── meta.ts         title, description, icon, category, search keywords
├── logic.ts        pure functions — no DOM, easy to test
├── logic.test.ts   Vitest tests
└── Tool.astro      the UI, composed from the shared kit
```

That is the whole integration: the folder name is the URL, and the home page, sidebar, command
palette and sitemap pick the tool up automatically. See [CONTRIBUTING.md](CONTRIBUTING.md) for the
UI kit and conventions.

## How it is built

| Piece       | Choice                                                                                                                                                                                                                                                                                                              |
| :---------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Framework   | [Astro](https://astro.build) — static output, zero JS by default                                                                                                                                                                                                                                                    |
| Styling     | [Tailwind CSS v4](https://tailwindcss.com) with semantic design tokens (light/dark)                                                                                                                                                                                                                                 |
| Interaction | Plain TypeScript modules + a ~150-line helper (`src/lib/dom.ts`). No UI framework runtime.                                                                                                                                                                                                                          |
| Icons       | [Lucide](https://lucide.dev), inlined at build time                                                                                                                                                                                                                                                                 |
| PDF         | [pdf-lib](https://pdf-lib.js.org) to edit and [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) to show pages, loaded only by the PDF tools; PDF.js's fonts and character maps are served from `/vendor/pdfjs`                                                                                               |
| HEIC photos | [heic-to](https://github.com/hoppergee/heic-to) (libheif + libde265 in WebAssembly, LGPL-3.0), loaded only when a HEIC file is opened                                                                                                                                                                               |
| Linux       | [v86](https://github.com/copy/v86) (BSD-2-Clause) emulates a 32-bit PC running [Alpine Linux](https://alpinelinux.org); the boot image is built from Alpine's release files at build time (`src/integrations/linux-image.ts`) and served from `/vendor/linux`, with [xterm.js](https://xtermjs.org) as the terminal |
| Audio/video | [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0) over the browser's WebCodecs, and [gifenc](https://github.com/mattdesl/gifenc) in a worker for GIFs                                                                                                                                                  |
| Offline     | A service worker generated at build time (`src/integrations/service-worker.ts`)                                                                                                                                                                                                                                     |
| Tests       | [Vitest](https://vitest.dev) for logic, Playwright smoke test for pages, online and offline                                                                                                                                                                                                                         |
| Deploy      | GitHub Pages via Actions (`.github/workflows/deploy.yml`), or any static host                                                                                                                                                                                                                                       |

```
src/
├── tools/<slug>/     one folder per tool (auto-discovered)
├── components/ui/    TextArea, Input, Select, Toggle, Button, Notice, Panel, FileDrop, FileList, Timeline
├── components/       Header, Footer, CommandPalette, ToolCard, Icon
├── layouts/          Base (page shell) and ToolLayout (sidebar + tool chrome)
├── integrations/     build steps: service worker, locally served pdf.js data files, Linux image
├── lib/              tool contract, registry, DOM and file helpers, preferences
├── pages/            index, [tool], open (file chooser), manifest, 404
└── styles/global.css design tokens and component classes
```

### Deploying

`npm run build` writes a static site to `dist/`. Set `SITE_URL` (and `BASE_PATH` when serving from a
sub-folder, e.g. `/tooli`) at build time; all internal links respect the base path.

## For coding agents

The [`mcp/`](mcp/) folder packages Tooli's exact, offline tools as an [MCP](https://modelcontextprotocol.io)
server and a TypeScript library, so agents like Claude Code compute hashes, cron schedules, subnets,
encodings, conversions and file metadata instead of guessing them. It reuses the site's own logic
modules, so the site and the server always give the same answers. See [mcp/README.md](mcp/README.md)
to build it and add it with `claude mcp add tooli -- node /path/to/tooli/mcp/dist/cli.js`.

## Privacy

Tooli ships no analytics and makes no network requests of its own. Preferences (theme, favourites,
recent tools, tool options) are stored in your browser's `localStorage` only. The service worker
caches the site itself, never your files. Files you open with Tooli from your file manager, share to
it or hand from the /open page to a tool wait in IndexedDB only until that tool's page takes them. The public site is
hosted on GitHub Pages, whose
[standard access logging](https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages#data-collection)
applies.

## Contributing

Ideas, bug reports and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Acknowledgements & license

Built on the shoulders of open-source giants; libraries are credited on the pages of the tools that
use them. Each dependency is licensed under its own terms. heic-to is LGPL-3.0: it is shipped unmodified as its own
lazily loaded file, so it can be replaced, and its source is at the link above.

The diagram editor serves Mermaid's own bundle (MIT) unmodified, loaded only on that page. Besides MIT,
ISC and BSD code, it bundles [DOMPurify](https://github.com/cure53/DOMPurify) (MPL-2.0 or Apache-2.0),
chevrotain (Apache-2.0) and the [Eclipse Layout Kernel](https://github.com/kieler/elkjs) through elkjs
(EPL-2.0 or GPL-3.0); their sources are at those links. The SVG optimiser bundles
[SVGO](https://github.com/svg/svgo) (MIT) and sax (BlueOak-1.0.0).

Graphviz diagrams are drawn by [Viz.js](https://github.com/mdaines/viz-js) (MIT), which contains
[Graphviz](https://graphviz.org) (EPL-2.0) compiled to WebAssembly, unmodified; its source is at
[gitlab.com/graphviz/graphviz](https://gitlab.com/graphviz/graphviz).

The Linux sandbox serves binaries from Alpine Linux 3.25.0 for x86, downloaded at build time from
Alpine's release mirror and checked against pinned checksums: the `linux-lts` kernel and six of its
modules (GPL-2.0) and the minimal root filesystem (BusyBox, GPL-2.0; musl, MIT; and others). They are
unmodified; their sources are in [Alpine's aports](https://gitlab.alpinelinux.org/alpine/aports) and
on [kernel.org](https://kernel.org). The BIOS files in `src/tools/linux-sandbox/bios` are
[SeaBIOS](https://www.seabios.org) 1.16.2 (LGPL-3.0) and its VGA BIOS as built by the v86 project.
For the sandbox's `apk add`, the build also downloads a set of Alpine packages (listed in
`src/integrations/linux-packages.ts`) and their dependencies from the current Alpine 3.25 indexes and
serves them unmodified, with Alpine's signed indexes; each package's license and sources are in its
aports entry.

The audio and video tools load [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0) only when a
file is opened. Its files are shipped unmodified, and its source is at that link.

Several tools serve WebAssembly builds of larger programs, unmodified and loaded only on their own pages:
[pandoc](https://github.com/jgm/pandoc) 3.14 (GPL-2.0-or-later, via
[pandoc-wasm](https://github.com/haskell-wasm/pandoc)) in the document converter, with
[typst.ts](https://github.com/Myriad-Dreamin/typst.ts) (Apache-2.0) and the Libertinus, DejaVu and New Computer
Modern fonts (OFL and free licences) for PDF;
[Wiregasm](https://github.com/good-tools/wiregasm) 2.1.0, Wireshark 4.6's dissectors (GPL-2.0-or-later), in the
packet capture viewer; [7-Zip](https://www.7-zip.org) through [7z-wasm](https://github.com/use-strict/7z-wasm)
(LGPL-2.1, with the unRAR restriction on RAR code) in the archive tools;
[DuckDB-Wasm](https://github.com/duckdb/duckdb-wasm) (MIT) and [SQLite](https://sqlite.org) (public domain) in
SQL Studio; and [Pyodide](https://pyodide.org) 314 (MPL-2.0, with CPython under the PSF licence and its packages
under their own licences) in the Python notebook. Their sources are at those links. The AI PII Redactor downloads
OpenAI's [Privacy Filter](https://huggingface.co/openai/privacy-filter) model (Apache-2.0) from Hugging Face
when it is first used.
