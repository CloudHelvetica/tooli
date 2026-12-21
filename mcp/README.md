# tooli-mcp

Tooli's exact, offline tools for coding agents: an [MCP](https://modelcontextprotocol.io) server, and the same functions as a typed TypeScript library.

Language models are good at writing code and bad at being exact. They guess hashes, miscount subnet hosts, misread cron schedules, invent UUIDs that aren't random and get Base64 subtly wrong. This server gives an agent the real computation instead. It is built from the same logic modules as the website (`../src`), so both always give the same answers.

Everything runs locally: no network access, no telemetry. File tools read the paths they are given and write only new files; they never overwrite an existing file (see [Files and paths](#files-and-paths)).

## Tools

| Tool                     | What it does                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `hash`                   | MD5, SHA-1, SHA-2, SHA-3, BLAKE2b and BLAKE3 of text, Base64 bytes or a file; HMACs; checksum matching.     |
| `encode`                 | Base64 and Base64url, URL encoding, and HTML, XML, JSON, JavaScript, CSV, SQL and regex escaping.           |
| `jwt_decode`             | A JWT's header, claims and expiry status. Does not verify the signature.                                    |
| `jwt_verify`             | Checks a JWT's signature with an HMAC secret or a public key (PEM, certificate, JWK or JWKS).               |
| `generate_ids`           | UUID v4 and v7, ULID and Nano ID from a cryptographic random source.                                        |
| `generate_password`      | Random passwords with chosen character classes, and their entropy.                                          |
| `cron`                   | A cron expression in plain English, plus its next run times.                                                |
| `subnet`                 | IPv4 network, broadcast, host range and masks; splitting into smaller subnets.                              |
| `regex`                  | JavaScript regex matches with offsets and groups, and replacements. Runaway patterns are stopped.           |
| `json_format`            | Validate JSON (errors give line and column), re-indent, minify, sort keys.                                  |
| `convert_data`           | Convert between JSON, YAML, XML and CSV.                                                                    |
| `timestamp`              | Unix seconds, milliseconds, microseconds or nanoseconds and date strings to ISO, any time zone, ISO week.   |
| `number_base`            | Integers of any size between bases 2 and 36.                                                                |
| `case_convert`           | camelCase, snake_case, kebab-case, Title Case and 7 more.                                                   |
| `text_stats`             | Characters, words, sentences, lines, UTF-8 bytes and reading time.                                          |
| `color`                  | Hex, rgb, hsl and oklch, and WCAG contrast ratios.                                                          |
| `http_status`            | HTTP status codes by number, class or words.                                                                |
| `url_parse`              | A URL's parts with decoded path segments and query parameters.                                              |
| `qr_code`                | A QR code as SVG, returned or written to a new file.                                                        |
| `detect_file_type`       | A file's real type from its bytes, with a warning when the name doesn't match, e.g. a program named `.pdf`. |
| `inspect_image_metadata` | GPS location, camera, serial numbers, dates and other metadata in a JPEG, PNG, WebP, HEIC or AVIF.          |
| `strip_image_metadata`   | A copy of the image without that metadata, pixels untouched.                                                |
| `pdf_metadata`           | A PDF's title, author, producer, dates, XMP and leftovers from earlier edits.                               |
| `clean_pdf_metadata`     | A copy of the PDF without that metadata.                                                                    |
| `pdf_info`               | Pages, page sizes (with paper names), PDF version, encryption, signatures, form fields and metadata.        |
| `pdf_merge`              | Two or more PDFs joined, in order, into a new PDF.                                                          |
| `pdf_split`              | A PDF split into new files by page ranges, single pages or every N pages; or pages extracted or removed.    |
| `pdf_rotate`             | Pages turned by 90, 180 or 270 degrees.                                                                     |
| `pdf_compress`           | Lossless structure optimisation only (see below): duplicates merged, streams recompressed, extras dropped.  |
| `pdf_page_numbers`       | Page numbers, or any header or footer text with `{n}` and `{total}`, stamped on chosen pages.               |
| `pdf_watermark`          | A text watermark across chosen pages, once or tiled.                                                        |
| `pdf_to_text`            | The text of a PDF, line by line with page markers, and which pages have none (probably scans).              |

`pdf_compress` keeps images exactly as they are. Shrinking images means decoding and re-encoding them, and Node has no image codec built in (the website does it with the browser's); text, drawings and images look the same afterwards, and nothing is written if the file can't be made smaller. For scanned or photo-heavy PDFs, use [Compress PDF](https://tooli.tools/pdf-compress/) on the website.

## Files and paths

The file tools work on local paths the agent gives them, with these rules:

- **Paths** may be absolute or relative. Relative paths resolve against the server's working directory, which is usually the project the agent is working in; `~` is not expanded. Outputs are reported as absolute paths.
- **Inputs are only read.** No tool changes, moves or deletes a file it was given.
- **Outputs are always new files.** A tool refuses to write to a path that exists (there is no overwrite option: to replace a file, the agent deletes or renames it first with its own tools), and refuses an output path that is one of its inputs, even through a symlink. The default output is next to the input with a suffix: `report-rotated.pdf`, `report-numbered.pdf`, `photo-clean.jpg`.
- **Folders must exist**, so a mistyped path fails instead of scattering files. The one exception is `pdf_split`'s `output_dir`, which is created if it is missing; its parent must exist. `pdf_split` checks every file name before writing and writes nothing if any is taken; it writes at most 1,000 files.
- **Size limits:** each input may be up to 256 MB, and `pdf_merge`'s inputs up to 256 MB together. `pdf_to_text` returns up to 200,000 characters; give `output_path` to write all of it to a file.
- **Encrypted PDFs** are refused by the tools that change PDFs. `pdf_info` reports encryption instead of failing; `pdf_to_text` reads PDFs that are only restricted, not those that need a password to open.
- **PDF content is never run:** pdf.js reads text without running a PDF's scripts, and fonts and character maps come from the installed `pdfjs-dist` package, never the network.

## Build

The package isn't on npm yet; build it from this repository. It needs Node.js 22 or later, and the site's own dependencies, because the build bundles the site's logic modules:

```bash
npm ci
cd mcp
npm ci
npm run build
```

`npm test` runs the unit tests and an end-to-end test that starts the server over stdio. `npm run check` type-checks.

## Use it from Claude Code

From the project you want to use it in, with the path to this repository's `mcp/dist/cli.js`:

```bash
claude mcp add tooli -- node /path/to/tooli/mcp/dist/cli.js
```

Add `--scope user` to make it available in every project. `claude mcp get tooli` checks that it connects.

## Use it from other MCP clients

Claude Desktop, Cursor and most other clients take a JSON entry like this one in their MCP settings:

```json
{
	"mcpServers": {
		"tooli": {
			"command": "node",
			"args": ["/path/to/tooli/mcp/dist/cli.js"]
		}
	}
}
```

## Use it as a library

The tools are also exported as plain functions that return JSON-serialisable results and throw an `Error` with a readable message on bad input:

```ts
import { cron, hash, subnet } from 'tooli-mcp';

hash({ text: 'abc', algorithms: ['sha256'] }).digests.sha256;
// 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'

cron('0 9 * * 1-5', { count: 3 }).description;
// 'At 09:00, Monday through Friday'

subnet('10.0.0.0/22').details['Usable hosts'];
// '1,022'
```

`createServer()` returns the configured `McpServer`, to serve over another transport.

## How it's built

`src/tools.ts` and `src/pdf-tools.ts` wrap the site's `src/tools/*/logic.ts` and `src/lib/*` modules; nothing is copied. `src/files.ts` holds the file rules above. `scripts/build.mjs` bundles them, with their small dependencies (pdf-lib among them), into `dist/` with esbuild, so at run time the package needs only the MCP SDK, zod and `pdfjs-dist`, which stays a separate package because pdf.js loads its worker, character maps and fonts from its own folder. Tools that need a browser (image conversion, rendering, image compression) or the network (DNS lookups) are left out.
