# tooli-mcp

Tooli's exact, offline tools for coding agents: an [MCP](https://modelcontextprotocol.io) server, and the same functions as a typed TypeScript library.

Language models are good at writing code and bad at being exact. They guess hashes, miscount subnet hosts, misread cron schedules, invent UUIDs that aren't random and get Base64 subtly wrong. This server gives an agent the real computation instead. It is built from the same logic modules as the website (`../src`), so both always give the same answers.

Everything runs locally: no network access, no telemetry. File tools read the paths they are given and write only new files; they never overwrite an existing file.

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
| `inspect_image_metadata` | GPS location, camera, serial numbers, dates and other metadata in a JPEG, PNG or WebP.                      |
| `strip_image_metadata`   | A copy of the image without that metadata, pixels untouched.                                                |
| `pdf_metadata`           | A PDF's title, author, producer, dates, XMP and leftovers from earlier edits.                               |
| `clean_pdf_metadata`     | A copy of the PDF without that metadata.                                                                    |

File paths may be absolute or relative; relative paths resolve against the server's working directory, which is usually the project the agent is working in.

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

`src/tools.ts` wraps the site's `src/tools/*/logic.ts` and `src/lib/*` modules; nothing is copied. `scripts/build.mjs` bundles them, with their small dependencies, into `dist/` with esbuild, so at run time the package needs only the MCP SDK and zod. Tools that need a browser (image conversion, rendering) or the network (DNS lookups) are left out.
