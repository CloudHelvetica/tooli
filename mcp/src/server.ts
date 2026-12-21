import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };
import * as pdf from './pdf-tools.js';
import * as tools from './tools.js';

const INSTRUCTIONS =
	`Exact, offline utilities from Tooli (https://tooli.tools). Use them instead of computing by hand
when the answer must be exact: hashes, encodings, JWT claims, cron schedules, subnet maths, regex matches,
JSON/YAML/XML/CSV conversion, timestamps, number bases, colour contrast and file types. The pdf_* tools
inspect, merge, split, rotate, compress, number, watermark and read the text of local PDFs. Nothing leaves
this machine. File tools take local paths (relative paths resolve against the server's working directory),
only read their inputs and write new files: they never overwrite an existing file.`.replace(/\s*\n\s*/g, ' ');

/** Tool result: plain text for transformed text, pretty JSON for structured results. */
const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const json = (value: unknown): CallToolResult => text(JSON.stringify(value, null, 2));

const READ: ToolAnnotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const RANDOM: ToolAnnotations = { readOnlyHint: true, idempotentHint: false, openWorldHint: false };
const WRITE: ToolAnnotations = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: false,
};

/** Run a tool body, turning thrown errors into MCP tool errors the model can read. */
async function run(body: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
	try {
		return await body();
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}
}

/** Create the MCP server with every tool registered. Connect it to a transport to serve. */
export function createServer(): McpServer {
	const server = new McpServer({ name: 'tooli', version: pkg.version }, { instructions: INSTRUCTIONS });

	server.registerTool(
		'hash',
		{
			title: 'Hash or HMAC',
			description: `Hash text, Base64 bytes or a local file with ${tools.HASH_ALGORITHMS.join(', ')}. With hmac_key, computes HMACs instead (not for BLAKE). With expected, reports which algorithms produce that digest, e.g. to verify a download checksum.`,
			inputSchema: {
				text: z.string().optional().describe('Text to hash, encoded as UTF-8.'),
				base64: z.string().optional().describe('Bytes to hash, Base64-encoded.'),
				path: z.string().optional().describe('Local file to hash.'),
				algorithms: z.array(z.string()).optional().describe('Algorithm ids to compute. Default: all.'),
				encoding: z.enum(['hex', 'base64']).optional().describe('Digest encoding. Default hex.'),
				hmac_key: z.string().optional().describe('Secret key (UTF-8) for HMAC.'),
				expected: z.string().optional().describe('A known digest (hex or Base64) to compare against.'),
			},
			annotations: READ,
		},
		(args) =>
			run(() =>
				json(
					tools.hash({
						text: args.text,
						base64: args.base64,
						path: args.path,
						algorithms: args.algorithms,
						encoding: args.encoding,
						hmacKey: args.hmac_key,
						expected: args.expected,
					}),
				),
			),
	);

	server.registerTool(
		'encode',
		{
			title: 'Encode or decode text',
			description:
				'Encode or decode text. base64/base64url: UTF-8 text ↔ Base64. url-component: encodeURIComponent; url: encodeURI (keeps :/?#&=). html, xml: entities. json, js: string-literal escapes. csv: quote a field. sql: double single quotes. regex: escape metacharacters. Returns the result as plain text.',
			inputSchema: {
				text: z.string().describe('The input text.'),
				scheme: z.enum(tools.SCHEMES),
				direction: z.enum(['encode', 'decode']),
			},
			annotations: READ,
		},
		(args) => run(() => text(tools.transcode(args.text, args.scheme, args.direction))),
	);

	server.registerTool(
		'jwt_decode',
		{
			title: 'Decode a JWT',
			description:
				'Decode a JSON Web Token: header, payload, algorithm and iat/nbf/exp as ISO dates, with expiry status. Does NOT verify the signature.',
			inputSchema: { token: z.string().describe('The token; a leading "Bearer " is ignored.') },
			annotations: READ,
		},
		(args) => run(() => json(tools.jwtDecode(args.token))),
	);

	server.registerTool(
		'jwt_verify',
		{
			title: 'Verify a JWT signature',
			description:
				'Check a JSON Web Token\'s signature with an HMAC secret (HS256/384/512) or a public key as PEM, X.509 certificate, JWK or JWKS (RS*, PS*, ES*, EdDSA). Returns valid, invalid, unsupported or error, plus the decoded claims and expiry status. Tokens with alg "none" are never valid.',
			inputSchema: {
				token: z.string().describe('The token; a leading "Bearer " is ignored.'),
				key: z.string().describe('The HMAC secret, or the public key, certificate, JWK or JWKS.'),
				secret_encoding: z
					.enum(['utf8', 'base64'])
					.default('utf8')
					.describe('How an HMAC secret is written. Ignored for public keys.'),
			},
			annotations: READ,
		},
		(args) => run(async () => json(await tools.jwtVerify(args.token, args.key, args.secret_encoding))),
	);

	server.registerTool(
		'generate_ids',
		{
			title: 'Generate UUIDs, ULIDs or Nano IDs',
			description:
				'Cryptographically random ids: uuid-v4, uuid-v7 (time-ordered), ulid or nanoid. v7 and ULID batches are strictly increasing.',
			inputSchema: {
				type: z.enum(['uuid-v4', 'uuid-v7', 'ulid', 'nanoid']).optional().describe('Default uuid-v4.'),
				count: z.number().int().min(1).max(100).optional(),
				uppercase: z.boolean().optional().describe('UUIDs only.'),
				no_hyphens: z.boolean().optional().describe('UUIDs only.'),
			},
			annotations: RANDOM,
		},
		(args) =>
			run(() =>
				text(
					tools
						.generateIds({
							type: args.type ?? 'uuid-v4',
							count: args.count,
							uppercase: args.uppercase,
							noHyphens: args.no_hyphens,
						})
						.join('\n'),
				),
			),
	);

	server.registerTool(
		'generate_password',
		{
			title: 'Generate passwords',
			description:
				'Secure random passwords (crypto.getRandomValues, no modulo bias) with at least one character of each selected class, plus entropy in bits.',
			inputSchema: {
				length: z.number().int().min(4).max(128).optional().describe('Default 20.'),
				count: z.number().int().min(1).max(100).optional(),
				lowercase: z.boolean().optional(),
				uppercase: z.boolean().optional(),
				digits: z.boolean().optional(),
				symbols: z.boolean().optional(),
				exclude_lookalikes: z.boolean().optional().describe('Leave out O 0 I l 1.'),
			},
			annotations: RANDOM,
		},
		(args) =>
			run(() =>
				json(
					tools.generatePasswords({
						length: args.length,
						count: args.count,
						lowercase: args.lowercase,
						uppercase: args.uppercase,
						digits: args.digits,
						symbols: args.symbols,
						excludeLookalikes: args.exclude_lookalikes,
					}),
				),
			),
	);

	server.registerTool(
		'cron',
		{
			title: 'Explain a cron expression',
			description:
				'Explain a standard 5-field cron expression (or @daily-style macro) in English and list its next run times. Day-of-month and day-of-week combine with OR when both are restricted, as in Vixie cron.',
			inputSchema: {
				expression: z.string(),
				count: z.number().int().min(1).max(100).optional().describe('How many runs to list. Default 5.'),
				from: z.string().optional().describe('ISO date to start from. Default now.'),
				utc: z
					.boolean()
					.optional()
					.describe("Evaluate in UTC (default) or in the server machine's local time zone."),
			},
			annotations: READ,
		},
		(args) =>
			run(() => json(tools.cron(args.expression, { count: args.count, from: args.from, utc: args.utc }))),
	);

	server.registerTool(
		'subnet',
		{
			title: 'IPv4 subnet calculator',
			description:
				'Network, broadcast, host range, masks, class and type for an IPv4 address in CIDR form (10.0.0.0/22) or with a dotted mask. Optionally split it into smaller subnets.',
			inputSchema: {
				address: z.string().describe('e.g. 192.168.1.10/24'),
				mask: z.string().optional().describe('Dotted subnet mask, when address has no /prefix.'),
				split_prefix: z
					.number()
					.int()
					.min(1)
					.max(32)
					.optional()
					.describe('Split into subnets of this prefix.'),
			},
			annotations: READ,
		},
		(args) =>
			run(() => json(tools.subnet(args.address, { mask: args.mask, splitPrefix: args.split_prefix }))),
	);

	server.registerTool(
		'regex',
		{
			title: 'Test a regular expression',
			description:
				'Run a JavaScript regular expression against text: every match with its offsets and capture groups, and optionally the replaced text. Stops patterns that backtrack for over 2 s.',
			inputSchema: {
				pattern: z.string().describe('Pattern without slashes.'),
				flags: z.string().optional().describe('Flags from dgimsuvy. Default "g".'),
				text: z.string(),
				replacement: z.string().optional().describe('Replacement with $1, $<name>, $& …'),
				limit: z.number().int().min(1).max(1000).optional().describe('Maximum matches. Default 1000.'),
			},
			annotations: READ,
		},
		(args) => run(() => json(tools.regex(args))),
	);

	server.registerTool(
		'json_format',
		{
			title: 'Validate and format JSON',
			description:
				'Validate JSON (errors give line and column) and re-indent or minify it, optionally sorting keys. Returns the formatted JSON as plain text.',
			inputSchema: {
				json: z.string(),
				indent: z.enum(['2', '4', 'tab', 'min']).optional().describe('Default 2; "min" minifies.'),
				sort_keys: z.boolean().optional(),
			},
			annotations: READ,
		},
		(args) =>
			run(() =>
				text(tools.formatJsonText(args.json, { indent: args.indent, sortKeys: args.sort_keys }).output),
			),
	);

	server.registerTool(
		'convert_data',
		{
			title: 'Convert JSON, YAML, XML and CSV',
			description:
				'Convert between json, yaml, xml and csv. XML attributes become "@_name" keys and text "#text". CSV becomes an array of objects keyed by the header row (values stay strings). Returns the converted text.',
			inputSchema: {
				input: z.string(),
				from: z.enum(tools.DATA_FORMATS),
				to: z.enum(tools.DATA_FORMATS),
				indent: z.number().int().min(0).max(8).optional().describe('Default 2.'),
				delimiter: z.string().length(1).optional().describe('CSV separator. Default ",".'),
				header: z.boolean().optional().describe('CSV has / gets a header row. Default true.'),
			},
			annotations: READ,
		},
		(args) =>
			run(() =>
				text(
					tools.convertData(args.input, args.from, args.to, {
						indent: args.indent,
						delimiter: args.delimiter,
						header: args.header,
					}),
				),
			),
	);

	server.registerTool(
		'timestamp',
		{
			title: 'Convert a timestamp',
			description:
				'Convert a Unix timestamp (seconds, milliseconds, microseconds or nanoseconds, detected by size) or a date string to ISO, UTC, a given time zone, relative time and ISO week.',
			inputSchema: {
				input: z.string().describe('e.g. 1700000000, 1700000000123 or 2024-05-17T13:45:30Z'),
				time_zone: z.string().optional().describe('IANA zone for the "local" output. Default UTC.'),
			},
			annotations: READ,
		},
		(args) => run(() => json(tools.timestamp(args.input, { timeZone: args.time_zone }))),
	);

	server.registerTool(
		'number_base',
		{
			title: 'Convert number bases',
			description:
				'Convert an integer of any size between bases 2–36 (exact, BigInt). Prefixes 0b/0o/0x, spaces and underscores are accepted.',
			inputSchema: {
				value: z.string(),
				from: z.number().int().min(2).max(36).describe('Base of value, e.g. 16.'),
				to: z
					.array(z.number().int().min(2).max(36))
					.optional()
					.describe('Target bases. Default [2, 8, 10, 16].'),
			},
			annotations: READ,
		},
		(args) => run(() => json(tools.numberBase(args.value, args.from, args.to))),
	);

	server.registerTool(
		'case_convert',
		{
			title: 'Convert text case',
			description: `Convert text to ${tools.CASE_IDS.join(', ')}. Returns all styles, or one when case is given.`,
			inputSchema: {
				text: z.string(),
				case: z
					.enum(tools.CASE_IDS as [string, ...string[]])
					.optional()
					.describe('Only this style.'),
			},
			annotations: READ,
		},
		(args) =>
			run(() =>
				args.case
					? text(tools.convertCase(args.text, args.case)[args.case]!)
					: json(tools.convertCase(args.text)),
			),
	);

	server.registerTool(
		'text_stats',
		{
			title: 'Count text',
			description:
				'Characters (grapheme clusters, so an emoji counts once), words, sentences, paragraphs, lines, UTF-8 bytes, reading time and the most frequent words.',
			inputSchema: { text: z.string() },
			annotations: READ,
		},
		(args) => run(() => json(tools.textStats(args.text))),
	);

	server.registerTool(
		'color',
		{
			title: 'Convert a colour and check contrast',
			description:
				'Convert a CSS colour (hex, rgb(), hsl()) to hex, rgb, hsl and oklch, with WCAG 2 contrast ratios against white, black and an optional second colour.',
			inputSchema: {
				color: z.string(),
				against: z.string().optional().describe('Second colour for a contrast check, e.g. a background.'),
			},
			annotations: READ,
		},
		(args) => run(() => json(tools.color(args.color, args.against))),
	);

	server.registerTool(
		'http_status',
		{
			title: 'Look up HTTP status codes',
			description: 'Find HTTP status codes by code ("418", "5xx", "40x") or by words in the name or meaning.',
			inputSchema: { query: z.string() },
			annotations: READ,
		},
		(args) => run(() => json(tools.httpStatus(args.query))),
	);

	server.registerTool(
		'url_parse',
		{
			title: 'Parse a URL',
			description:
				'Break a URL into protocol, host, port, path, fragment and decoded path segments and query parameters.',
			inputSchema: { url: z.string() },
			annotations: READ,
		},
		(args) => run(() => json(tools.parseUrl(args.url))),
	);

	server.registerTool(
		'qr_code',
		{
			title: 'Make a QR code',
			description:
				'Encode text or a URL as a QR code SVG. Returns the SVG, or writes it to output_path (a new file; existing files are never overwritten).',
			inputSchema: {
				text: z.string(),
				ecc: z.enum(['L', 'M', 'Q', 'H']).optional().describe('Error correction. Default M.'),
				border: z.number().int().min(0).max(10).optional().describe('Quiet zone in modules. Default 2.'),
				output_path: z.string().optional().describe('Write the SVG here instead of returning it.'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(() => {
				const result = tools.qrCode(args.text, {
					ecc: args.ecc,
					border: args.border,
					outputPath: args.output_path,
				});
				return result.path
					? json({ path: result.path, version: result.version, modules: result.modules })
					: text(result.svg);
			}),
	);

	server.registerTool(
		'detect_file_type',
		{
			title: 'Detect a file type',
			description:
				'Identify a file from its leading bytes (over 100 formats: images, archives, Office documents, executables…) and warn when its name does not match, e.g. a program named .pdf.',
			inputSchema: {
				path: z.string().optional().describe('Local file.'),
				base64: z.string().optional().describe('Or the first bytes, Base64-encoded.'),
				name: z.string().optional().describe('File name to compare against (with base64).'),
			},
			annotations: READ,
		},
		(args) => run(() => json(tools.detectFileType(args))),
	);

	server.registerTool(
		'inspect_image_metadata',
		{
			title: 'Read image metadata',
			description:
				'List the metadata in a JPEG, PNG, WebP, HEIC or AVIF: GPS location, camera and lens, serial numbers, dates, software, XMP and IPTC fields, embedded thumbnails. Changes nothing.',
			inputSchema: { path: z.string() },
			annotations: READ,
		},
		(args) => run(() => json(tools.inspectImageMetadata(args.path))),
	);

	server.registerTool(
		'strip_image_metadata',
		{
			title: 'Remove image metadata',
			description:
				'Write a copy of a JPEG, PNG, WebP, HEIC or AVIF without EXIF, GPS, XMP, IPTC, comments and text chunks, without re-encoding the pixels. Default output: <name>-clean.<ext> next to the input. Never overwrites.',
			inputSchema: {
				path: z.string(),
				output_path: z.string().optional(),
				keep_orientation: z
					.boolean()
					.optional()
					.describe('Keep just the EXIF orientation so photos stay upright. Default true.'),
				keep_color_profile: z
					.boolean()
					.optional()
					.describe('Keep the ICC profile so colours do not shift. Default true.'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(() =>
				json(
					tools.stripImageMetadata(args.path, {
						outputPath: args.output_path,
						keepOrientation: args.keep_orientation,
						keepColorProfile: args.keep_color_profile,
					}),
				),
			),
	);

	server.registerTool(
		'pdf_metadata',
		{
			title: 'Read PDF metadata',
			description:
				'Read a PDF’s Title, Author, Subject, Keywords, Creator, Producer, dates, custom info keys, XMP streams and unreferenced objects left by earlier edits. Changes nothing.',
			inputSchema: { path: z.string() },
			annotations: READ,
		},
		(args) => run(async () => json(await tools.pdfMetadata(args.path))),
	);

	server.registerTool(
		'clean_pdf_metadata',
		{
			title: 'Remove PDF metadata',
			description:
				'Write a copy of a PDF without document info, XMP streams, /PieceInfo and leftover objects from earlier edits; set fields to keep or replace specific info fields. Default output: <name>-clean.pdf. Never overwrites. Encrypted PDFs are refused.',
			inputSchema: {
				path: z.string(),
				output_path: z.string().optional(),
				fields: z
					.object(Object.fromEntries(tools.PDF_FIELDS.map((f) => [f, z.string().optional()])))
					.strict()
					.optional()
					.describe(`Info fields to write into the copy: ${tools.PDF_FIELDS.join(', ')}.`),
				keep_dates: z.boolean().optional().describe('Keep CreationDate and ModDate.'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () =>
				json(
					await tools.cleanPdfMetadata(args.path, {
						outputPath: args.output_path,
						fields: args.fields as Record<string, string> | undefined,
						keepDates: args.keep_dates,
					}),
				),
			),
	);

	// ----- PDF files -----

	const pages = z
		.string()
		.optional()
		.describe('Pages, e.g. "1-3, 5, 8-", "last", "odd". Default: every page.');
	const outputPath = (suffix: string) =>
		z
			.string()
			.optional()
			.describe(`New file to write. Default: <name>-${suffix}.pdf next to the input. Never overwrites.`);
	const hexColor = z
		.string()
		.regex(/^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, 'Give the colour as #rrggbb.')
		.optional();

	server.registerTool(
		'pdf_info',
		{
			title: 'Inspect a PDF',
			description:
				'Page count, page sizes (points, millimetres and paper names like "A4 portrait"), PDF version, whether it is encrypted or digitally signed, form fields, and its metadata (as pdf_metadata). Changes nothing.',
			inputSchema: { path: z.string() },
			annotations: READ,
		},
		(args) => run(async () => json(await pdf.pdfInfo(args.path))),
	);

	server.registerTool(
		'pdf_merge',
		{
			title: 'Merge PDFs',
			description: `Join two or more PDFs, in the order given, into a new PDF. Pages keep their content, links and annotations; bookmarks, forms and document metadata are not copied. Inputs may be up to ${tools.MAX_FILE_BYTES / 1024 / 1024} MB together. Encrypted PDFs are refused.`,
			inputSchema: {
				paths: z.array(z.string()).min(2).describe('The PDFs, in order.'),
				output_path: z.string().describe('New file to write. Never overwrites.'),
			},
			annotations: WRITE,
		},
		(args) => run(async () => json(await pdf.pdfMerge(args.paths, args.output_path))),
	);

	server.registerTool(
		'pdf_split',
		{
			title: 'Split a PDF',
			description: `Split a PDF into new files named <name>-p1-3.pdf, <name>-p4.pdf … Modes: ranges (one file per comma-separated item of pages, e.g. "1-3, 4-6, 7-"), each (one file per page), every (files of N pages), extract (one file with the pages), remove (one file without them). At most ${pdf.MAX_SPLIT_FILES} files. Nothing is written if any file name is taken.`,
			inputSchema: {
				path: z.string(),
				mode: z
					.enum(pdf.SPLIT_MODES as [pdf.SplitMode, ...pdf.SplitMode[]])
					.optional()
					.describe('Default: ranges when pages is given, otherwise each.'),
				pages: z.string().optional().describe('Page list for ranges, each, extract and remove.'),
				every: z.number().int().min(1).optional().describe('Pages per file, for mode every.'),
				output_dir: z
					.string()
					.optional()
					.describe(
						"Folder for the files, created if missing (its parent must exist). Default: the input's folder.",
					),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () =>
				json(
					await pdf.pdfSplit(args.path, {
						mode: args.mode,
						pages: args.pages,
						every: args.every,
						outputDir: args.output_dir,
					}),
				),
			),
	);

	server.registerTool(
		'pdf_rotate',
		{
			title: 'Rotate PDF pages',
			description:
				'Turn pages of a PDF by 90, 180 or 270 degrees clockwise (-90 turns anticlockwise), adding to any rotation they already have. Nothing else in the file changes.',
			inputSchema: {
				path: z.string(),
				angle: z.union([z.literal(90), z.literal(180), z.literal(270), z.literal(-90)]),
				pages,
				output_path: outputPath('rotated'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () =>
				json(
					await pdf.pdfRotate(args.path, {
						angle: args.angle,
						pages: args.pages,
						outputPath: args.output_path,
					}),
				),
			),
	);

	server.registerTool(
		'pdf_compress',
		{
			title: 'Compress a PDF losslessly',
			description:
				'Lossless structure optimisation only: merges duplicate objects, recompresses streams with Deflate, drops unused objects and (unless remove_extras is false) XMP metadata, page thumbnails and private application data. Images are NOT resized or re-encoded: that needs an image codec, which this Node server does not have (the Tooli website does it in the browser). Text, drawings and images look exactly the same. Writes nothing when the result is not smaller.',
			inputSchema: {
				path: z.string(),
				remove_extras: z
					.boolean()
					.optional()
					.describe('Remove XMP metadata, thumbnails and app data. Default true.'),
				output_path: outputPath('compressed'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () =>
				json(
					await pdf.pdfCompress(args.path, {
						removeExtras: args.remove_extras,
						outputPath: args.output_path,
					}),
				),
			),
	);

	server.registerTool(
		'pdf_page_numbers',
		{
			title: 'Add page numbers to a PDF',
			description:
				'Stamp page numbers, or any header or footer text, on PDF pages. In format, {n} is the page number and {total} the last number, e.g. "Page {n} of {total}". The chosen pages are numbered in order from start. The built-in PDF fonts cover Western European scripts only.',
			inputSchema: {
				path: z.string(),
				format: z.string().optional().describe('Default "{n}".'),
				position: z
					.enum(pdf.NUMBER_POSITIONS as [pdf.NumberPosition, ...pdf.NumberPosition[]])
					.optional()
					.describe('Default bottom-center.'),
				start: z.number().int().min(0).optional().describe('Number of the first numbered page. Default 1.'),
				digits: z
					.number()
					.int()
					.min(0)
					.max(12)
					.optional()
					.describe('Pad with zeros, e.g. 6 for Bates numbers.'),
				mirror: z.boolean().optional().describe('Swap left and right on even pages (double-sided printing).'),
				font: z
					.enum(pdf.PDF_FONTS as [pdf.PdfFont, ...pdf.PdfFont[]])
					.optional()
					.describe('Default helvetica.'),
				size: z.number().min(4).max(144).optional().describe('Font size in points. Default 10.'),
				margin: z
					.number()
					.min(0)
					.max(500)
					.optional()
					.describe('Distance from the edge in points. Default 24.'),
				color: hexColor.describe('Default #000000.'),
				pages: pages.describe('Pages to number, e.g. "2-" to skip a cover. Default: every page.'),
				output_path: outputPath('numbered'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () => {
				const { path, output_path, ...rest } = args;
				return json(await pdf.pdfPageNumbers(path, { ...rest, outputPath: output_path }));
			}),
	);

	server.registerTool(
		'pdf_watermark',
		{
			title: 'Watermark a PDF',
			description:
				'Stamp a text watermark (e.g. CONFIDENTIAL, DRAFT) on PDF pages, once in the middle or tiled across the page. A watermark marks copies; it can be removed with a PDF editor. The built-in PDF fonts cover Western European scripts only.',
			inputSchema: {
				path: z.string(),
				text: z.string(),
				font: z
					.enum(pdf.PDF_FONTS as [pdf.PdfFont, ...pdf.PdfFont[]])
					.optional()
					.describe('Default helvetica-bold.'),
				size: z
					.number()
					.min(0)
					.max(500)
					.optional()
					.describe('Font size in points; 0 (default) fits the page.'),
				color: hexColor.describe('Default #d32f2f.'),
				opacity: z.number().gt(0).max(1).optional().describe('0–1. Default 0.3.'),
				angle: z.number().min(-360).max(360).optional().describe('Anticlockwise, in degrees. Default 45.'),
				layout: z.enum(['center', 'tile']).optional().describe('Default center.'),
				pages,
				output_path: outputPath('watermarked'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () => {
				const { path, output_path, ...rest } = args;
				return json(await pdf.pdfWatermark(path, { ...rest, outputPath: output_path }));
			}),
	);

	server.registerTool(
		'pdf_to_text',
		{
			title: 'Extract the text of a PDF',
			description: `The text of a PDF as a viewer shows it, line by line, with a "--- Page N ---" marker between pages by default. Reports pages with no text (probably scanned images; there is no OCR). Returns up to ${pdf.MAX_TEXT_CHARACTERS.toLocaleString('en')} characters, or writes all of it to output_path. Password-protected PDFs can't be read.`,
			inputSchema: {
				path: z.string(),
				pages,
				layout: z
					.enum(['lines', 'paragraphs'])
					.optional()
					.describe('Keep line breaks (default) or join lines into paragraphs.'),
				page_break: z.enum(['marker', 'blank', 'formfeed', 'none']).optional().describe('Default marker.'),
				max_characters: z
					.number()
					.int()
					.min(1)
					.max(pdf.MAX_TEXT_CHARACTERS)
					.optional()
					.describe('Most characters to return.'),
				output_path: z.string().optional().describe('Write the whole text to this new file instead.'),
			},
			annotations: WRITE,
		},
		(args) =>
			run(async () =>
				json(
					await pdf.pdfToText(args.path, {
						pages: args.pages,
						layout: args.layout,
						pageBreak: args.page_break,
						maxCharacters: args.max_characters,
						outputPath: args.output_path,
					}),
				),
			),
	);

	return server;
}
