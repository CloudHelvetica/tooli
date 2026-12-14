/**
 * End to end: build the package, start `dist/cli.js` over stdio with the official MCP client,
 * then list and call tools the way an agent would.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { photoJpeg, tempDir, textPdf } from './fixtures';

const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = tempDir();
let client: Client;

beforeAll(async () => {
	execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root, stdio: 'pipe' });
	client = new Client({ name: 'tooli-mcp-test', version: '0.0.0' });
	// Run from the temp folder so relative paths resolve there, as they would in a project.
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [`${root}/dist/cli.js`],
			cwd: tmp.dir,
			stderr: 'pipe',
		}),
	);
});

afterAll(async () => {
	await client?.close();
	tmp.cleanup();
});

async function call(name: string, args: Record<string, unknown>) {
	const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
	const first = result.content[0];
	return { isError: result.isError ?? false, text: first?.type === 'text' ? first.text : '' };
}

describe('tooli MCP server', () => {
	it('identifies itself and lists every tool with a schema', async () => {
		expect(client.getServerVersion()?.name).toBe('tooli');
		expect(client.getInstructions()).toMatch(/Nothing leaves this\s+machine/);
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name).sort()).toEqual(
			[
				'case_convert',
				'clean_pdf_metadata',
				'color',
				'convert_data',
				'cron',
				'detect_file_type',
				'encode',
				'generate_ids',
				'generate_password',
				'hash',
				'http_status',
				'inspect_image_metadata',
				'json_format',
				'jwt_decode',
				'jwt_verify',
				'number_base',
				'pdf_compress',
				'pdf_info',
				'pdf_merge',
				'pdf_metadata',
				'pdf_page_numbers',
				'pdf_rotate',
				'pdf_split',
				'pdf_to_text',
				'pdf_watermark',
				'qr_code',
				'regex',
				'strip_image_metadata',
				'subnet',
				'text_stats',
				'timestamp',
				'url_parse',
			].sort(),
		);
		for (const tool of tools) {
			expect(tool.description, tool.name).toBeTruthy();
			expect(tool.inputSchema.type).toBe('object');
			expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
		}
		const hash = tools.find((t) => t.name === 'hash')!;
		expect(Object.keys(hash.inputSchema.properties ?? {})).toContain('hmac_key');
	});

	it('hashes text', async () => {
		const { text } = await call('hash', { text: 'abc', algorithms: ['sha256'] });
		expect(JSON.parse(text).digests.sha256).toBe(
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
		);
	});

	it('returns transformed text as plain text', async () => {
		expect((await call('encode', { text: 'hello', scheme: 'base64', direction: 'encode' })).text).toBe(
			'aGVsbG8=',
		);
		expect((await call('json_format', { json: '{"a":1}', indent: 'min' })).text).toBe('{"a":1}');
		expect((await call('case_convert', { text: 'hello world', case: 'constant' })).text).toBe('HELLO_WORLD');
	});

	it('explains cron schedules and subnets', async () => {
		const cron = JSON.parse(
			(await call('cron', { expression: '*/15 * * * *', from: '2024-01-01T00:00:00Z', count: 2 })).text,
		);
		expect(cron.nextRuns).toEqual(['2024-01-01T00:15:00.000Z', '2024-01-01T00:30:00.000Z']);
		const subnet = JSON.parse((await call('subnet', { address: '10.0.0.0/22' })).text);
		expect(subnet.details['Usable hosts']).toBe('1,022');
	});

	it('reports bad input as a tool error, not a protocol failure', async () => {
		const invalid = await call('json_format', { json: '{"a": }' });
		expect(invalid.isError).toBe(true);
		expect(invalid.text).toMatch(/Invalid JSON.*line 1/);

		const runaway = await call('regex', { pattern: '(a+)+$', text: `${'a'.repeat(40)}!` });
		expect(runaway.isError).toBe(true);
		expect(runaway.text).toMatch(/stopped/);

		// Schema validation happens before the tool runs.
		const wrongType = await call('number_base', { value: 'ff', from: 99 });
		expect(wrongType.isError).toBe(true);
		// A misspelt PDF field is an error, not silently dropped.
		const misspelt = await call('clean_pdf_metadata', { path: 'x.pdf', fields: { title: 'x' } });
		expect(misspelt.isError).toBe(true);
		expect(misspelt.text).toMatch(/Unrecognized key: "title"/);
	});

	it('strips image metadata at relative paths, never overwriting', async () => {
		tmp.write('photo.jpg', photoJpeg());
		const result = await call('strip_image_metadata', { path: 'photo.jpg' });
		expect(result.isError).toBe(false);
		const output = JSON.parse(result.text);
		expect(output.output).toBe(tmp.path('photo-clean.jpg'));
		expect(output.location.latitude).toBeCloseTo(37.7749, 4);
		expect(readFileSync(output.output).includes('SN-12345')).toBe(false);

		const again = await call('strip_image_metadata', { path: 'photo.jpg' });
		expect(again.isError).toBe(true);
		expect(again.text).toMatch(/already exists/);
	});

	it('works on PDFs at relative paths: info, merge, watermark, split and text', async () => {
		tmp.write('a.pdf', await textPdf(['Alpha one', 'Alpha two']));
		tmp.write('b.pdf', await textPdf(['Bravo']));
		const info = JSON.parse((await call('pdf_info', { path: 'a.pdf' })).text);
		expect(info).toMatchObject({ pages: 2, encrypted: false });
		expect(info.pageSizes[0].paper).toBe('A4 portrait');

		const merged = await call('pdf_merge', { paths: ['a.pdf', 'b.pdf'], output_path: 'ab.pdf' });
		expect(merged.isError).toBe(false);
		expect(JSON.parse(merged.text)).toMatchObject({ output: tmp.path('ab.pdf'), pages: 3 });

		const marked = JSON.parse(
			(await call('pdf_watermark', { path: 'ab.pdf', text: 'SECRET', pages: '2' })).text,
		);
		expect(marked.output).toBe(tmp.path('ab-watermarked.pdf'));

		// pdf.js runs from the built package: the text shows the watermark on page 2 only.
		const extracted = JSON.parse((await call('pdf_to_text', { path: 'ab-watermarked.pdf' })).text);
		const pages = extracted.text.split(/--- Page \d ---/).slice(1);
		expect(pages.map((page: string) => page.replace(/\s+/g, ''))).toEqual([
			'Alphaone',
			expect.stringContaining('SECRET'),
			'Bravo',
		]);

		const split = JSON.parse(
			(await call('pdf_split', { path: 'ab.pdf', pages: '1-2, 3', output_dir: 'parts' })).text,
		);
		expect(split.files.map((f: { path: string }) => f.path)).toEqual([
			tmp.path('parts/ab-p1-2.pdf'),
			tmp.path('parts/ab-p3.pdf'),
		]);

		const overwrite = await call('pdf_rotate', { path: 'ab.pdf', angle: 90, output_path: 'a.pdf' });
		expect(overwrite.isError).toBe(true);
		expect(overwrite.text).toMatch(/already exists/);
		const badAngle = await call('pdf_rotate', { path: 'ab.pdf', angle: 45 });
		expect(badAngle.isError).toBe(true);
		const lossless = await call('pdf_compress', { path: 'ab.pdf' });
		expect(lossless.isError).toBe(false);
		const tools = (await client.listTools()).tools;
		expect(tools.find((t) => t.name === 'pdf_compress')!.description).toMatch(/Lossless[\s\S]*NOT resized/);
	});
});
