# Contributing to Tooli

Thanks for helping! Most contributions are a new tool or an improvement to one, so this guide is
mostly about that.

## Setup

```sh
npm install
npm run dev
```

Node 22+ is required (see `.nvmrc`). Before opening a pull request run `npm run verify`.

The first `npm run dev`, `check` or `build` downloads Alpine Linux's release files (~34 MB) for the
Linux sandbox into `.cache/linux-image` and builds its boot image there; later runs reuse it. If the
download fails, the site still builds and that page says the image is missing (in CI it fails the
build). It also downloads the Alpine packages that the sandbox's `apk add` installs (see
`src/integrations/linux-packages.ts`): the package indexes on every build, and package files only
when they change. Behind an HTTP proxy, set `NODE_USE_ENV_PROXY=1` so Node's `fetch` uses it.

The first build also downloads the models that machine-learning tools run in the browser (the
Background Remover's, 47 MB) into `.cache/models`; see `src/integrations/models.ts`. They are
served under `vendor/models` and cached by the service worker on first use, not up front.

## Anatomy of a tool

```sh
npm run new-tool -- <slug> ["Title"] [category]
```

A tool is a folder in `src/tools/<slug>/`. The folder name is the URL. Folders starting with `_`
are ignored.

### `meta.ts`

```ts
import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Base64',
	description: 'Encode and decode Base64 with full Unicode and URL-safe support.',
	icon: 'binary', // a Lucide icon name — https://lucide.dev/icons
	category: 'encoding', // see CATEGORIES in src/lib/tool.ts
	keywords: ['b64', 'atob', 'btoa'], // extra search terms
	// accepts: ['application/pdf', '.pdf'],               // file types, for tools that open files
	// network: 'Sends the domain to the resolver you pick', // only if it uses the network
	// credits: [{ name: 'some-lib', url: 'https://…' }],    // third-party libraries
});
```

### `logic.ts` and `logic.test.ts`

Pure functions with no DOM access. Throw an `Error` with a human-readable message for bad input —
the UI shows it as-is. Cover the happy path, edge cases and error cases in `logic.test.ts`.

### `Tool.astro`

Only the tool's own UI — the layout renders the title, description, sidebar and badges.

```astro
---
import Notice from '~/components/ui/Notice.astro';
import TextArea from '~/components/ui/TextArea.astro';
---

<div class="tool-stack">
	<div class="tool-split">
		<TextArea id="input" label="Input" paste clear />
		<TextArea id="output" label="Output" readonly copy />
	</div>
	<Notice />
</div>

<script>
	import { attempt, live, setVal, val } from '~/lib/dom';
	import { transform } from './logic';

	live(['input'], () => {
		setVal('output', attempt(() => transform(val('input'))) ?? '');
	});
</script>
```

## The UI kit

**Components** (`src/components/ui/`): `TextArea`, `Input`, `Select`, `Toggle`, `Button`, `Notice`,
`Panel`, `FileDrop`, `FileList`. Each file documents its props at the top.

**Helpers** (`src/lib/dom.ts`):

| Helper                            | Use                                                           |
| :-------------------------------- | :------------------------------------------------------------ |
| `live(ids, fn)`                   | Re-run `fn` when any field changes, and once on load          |
| `val(id)` / `setVal(id, v)`       | Read / write a field                                          |
| `checked(id)`                     | Read a `Toggle`                                               |
| `attempt(fn)`                     | Run `fn`; show its error in the `Notice`, or clear the notice |
| `showError(msg)` / `clearError()` | Drive the `Notice` directly                                   |
| `persist(slug, ids)`              | Remember option fields in `localStorage`                      |
| `copyText(text)` / `toast(msg)`   | Clipboard and confirmation                                    |
| `download(name, content)`         | Save a file                                                   |

**File tools** put a `<FileDrop id="drop" accept="…" multiple />` on the page (give it `samples={['sample.pdf']}`
to offer files from `public/samples/` as "Try a sample file") and call
`onFiles('drop', handler)`: files can be picked, dropped anywhere on the page, or pasted. Files are read
with the File API and never uploaded. Set `accepts` in `meta.ts` too: the tool is then offered on the
/open page, in the installed app's _Open with_ menu and in the Android share sheet, and `onFiles`
receives files sent from there without extra code. Shared modules:

| Module                  | Use                                                                                                                                                                            |
| :---------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/lib/files`           | `onFiles`, `readBytes`, `toBlob`, `nextFrame` (browser only)                                                                                                                   |
| `~/lib/file-list`       | `fileList()` for `<FileList>`: reorder (buttons or drag) and remove files                                                                                                      |
| `~/lib/accepts`         | Match files against `accepts` lists                                                                                                                                            |
| `~/lib/handoff`         | Pass files between pages through IndexedDB (used by `onFiles`)                                                                                                                 |
| `~/lib/file-utils`      | `formatBytes`, `sizeChange`, `withExtension`, `withSuffix`, `uniqueNames`                                                                                                      |
| `~/lib/zip`             | `createZip` for "Download all", `crc32`                                                                                                                                        |
| `~/lib/exif`            | Read EXIF tags; JPEG and PNG orientation                                                                                                                                       |
| `~/lib/image-metadata`  | Strip metadata from JPEG, PNG and WebP without re-encoding                                                                                                                     |
| `~/lib/pdf`             | `loadPdf` (readable errors, no metadata stamping), `createPdf`, metadata cleaning, page ranges                                                                                 |
| `~/lib/pdf-pages`       | Page lists (`parsePageRanges`, `pageSet`, `formatPageList`, `togglePage`, `describePages`) and PDF error messages, without pdf-lib                                             |
| `~/lib/pdf-render`      | PDF.js, loaded on first use: `openPdf`, `renderPage`, `pageSizes`, `pageText`, `PagePreviews`                                                                                  |
| `~/lib/page-grid`       | `PageGrid`: a lazily rendered page-thumbnail grid cloned from a `<template>`                                                                                                   |
| `~/lib/pdf-stamp`       | Drawing text and images upright on pages, whatever their /Rotate and crop box: `pageFrame`, `drawViewText`, `drawViewImage`, standard fonts and the characters they can't show |
| `~/lib/pdf-annotations` | `bakeAppearance`: draw an annotation's or form field's appearance into its page, for flattening                                                                                |
| `~/lib/stamp-preview`   | `StampPreview`: render one page with a change applied, to preview it before saving                                                                                             |
| `~/lib/image-pixels`    | `imagePixels`: an image file's RGBA pixels, scaled down if very large (browser only)                                                                                           |
| `~/lib/heif`            | Read HEIF/HEIC structure: `isHeic`, `readHeif`, `withPrimaryItem`, `photoDetails`                                                                                              |
| `~/lib/heic`            | `decodeHeic`, `loadHeicDecoder`: lazy HEIC decoding with heic-to (browser only)                                                                                                |
| `~/lib/image-encode`    | `FORMATS`, `encoderQuality`, `encodeImage`, `encodeCanvas`                                                                                                                     |
| `~/lib/unzip`           | `readZip(blobSource(file))`, `extract`, `safePath`: a ranged ZIP reader with ZIP64 and CRC checks                                                                              |
| `~/lib/secrets`         | `findSecrets`, `maskValue`, `parseCustomTerms`: rules shared by the redactor and secret scanner                                                                                |
| `~/lib/asn1`            | Bounds-checked DER reader/writer and PEM parsing for certificates and keys                                                                                                     |
| `~/lib/tar`             | `readTar`: tar entries (ustar, pax, GNU long names) with their byte ranges, for copying entries as they are                                                                    |
| `~/lib/cpio`            | `writeCpio`, `readCpio`: the archive format Linux boots from (used by the Linux image build)                                                                                   |

Before heavy work, show a "Working…" state and `await nextFrame()` so it paints first.
`~/lib/testing/images`, `~/lib/testing/heif` and `~/lib/testing/tar` build byte-exact fixtures for unit tests.

**Declarative actions**: any element with `data-copy="<id>"`, `data-paste="<id>"` or
`data-clear="<id>"` works without extra code.

**Classes** (`src/styles/global.css`): `.tool-stack`, `.tool-split`, `.tool-row` for layout;
`.card`, `.btn` (`.btn-primary`, `.btn-ghost`, `.btn-sm`), `.input`, `.label`, `.mono`, `.chip`,
`.output`, `.kv`.

**Colours**: use the semantic tokens — `bg-surface`, `bg-surface-2`, `border-line`, `text-fg`,
`text-muted`, `text-accent`, `bg-accent-soft`, `text-danger`, `text-success`… They switch with the
theme, so you never need `dark:` variants.

## Conventions

- **Private by default.** No network requests unless the tool cannot work without them, and then
  declare it with `network` in `meta.ts`. The smoke test runs every page with the network blocked.
- **Live, not submit.** Results update as the user types. Buttons are for random, expensive or
  network actions.
- **Never put user input through `innerHTML`.** Use `textContent` and DOM nodes (the Markdown
  preview sanitises with DOMPurify first).
- **Don't persist secrets** (tokens, passwords, large inputs) — only option fields.
- **Works offline.** The service worker caches every page and asset at build time, so never fetch
  code or data from a CDN. Files a library loads at run time are served from our own origin (see
  `vendorAssets` in `astro.config.ts`).
- **Small dependencies only.** Prefer platform APIs (Web Crypto, `Intl`, `URL`, `BigInt`). New
  libraries should be small, maintained and credited via `credits`.
- Tabs, single quotes; `npm run format` fixes style.

## Checks

| Command                | Runs                                                                                   |
| :--------------------- | :------------------------------------------------------------------------------------- |
| `npm test`             | Unit tests                                                                             |
| `npm run check`        | Type-checking                                                                          |
| `npm run build`        | Production build (also validates every tool's metadata)                                |
| `npm run test:e2e`     | Loads every built page in Chromium, online and offline, and fails on any error         |
| `npm run test:sandbox` | Boots the Linux sandbox image in v86 under Node and tests its scripts and file channel |

CI runs all five on every pull request.
