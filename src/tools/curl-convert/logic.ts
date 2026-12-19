/** Parse a curl command line into a request, and write that request as code. */

export interface CurlRequest {
	method: string;
	url: string;
	headers: [string, string][];
	/** Raw body text, if any. */
	body: string | null;
	/** multipart/form-data fields from -F; values starting with @ are files. */
	form: [string, string][];
	auth: { user: string; password: string } | null;
	insecure: boolean;
	followRedirects: boolean;
	notes: string[];
}

/** Split a shell command into words, handling quotes, $'…' and line continuations. */
export function shellWords(input: string): string[] {
	const words: string[] = [];
	let cur = '';
	let has = false;
	let i = 0;
	const s = input.replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ');
	while (i < s.length) {
		const c = s[i];
		if (/\s/.test(c)) {
			if (has) words.push(cur);
			cur = '';
			has = false;
			i++;
		} else if (c === "'") {
			const end = s.indexOf("'", i + 1);
			if (end < 0) throw new Error('A single quote is never closed.');
			cur += s.slice(i + 1, end);
			has = true;
			i = end + 1;
		} else if (c === '$' && s[i + 1] === "'") {
			i += 2;
			while (i < s.length && s[i] !== "'") {
				if (s[i] === '\\' && i + 1 < s.length) {
					const n = s[i + 1];
					const map: Record<string, string> = {
						n: '\n',
						t: '\t',
						r: '\r',
						'\\': '\\',
						"'": "'",
						'"': '"',
						'0': '\0',
					};
					if (n === 'x') {
						cur += String.fromCharCode(parseInt(s.slice(i + 2, i + 4), 16));
						i += 4;
					} else if (n === 'u') {
						cur += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
						i += 6;
					} else {
						cur += map[n] ?? n;
						i += 2;
					}
				} else cur += s[i++];
			}
			if (i >= s.length) throw new Error("A $'…' string is never closed.");
			i++;
			has = true;
		} else if (c === '"') {
			i++;
			while (i < s.length && s[i] !== '"') {
				if (s[i] === '\\' && '"\\$`'.includes(s[i + 1])) {
					cur += s[i + 1];
					i += 2;
				} else cur += s[i++];
			}
			if (i >= s.length) throw new Error('A double quote is never closed.');
			i++;
			has = true;
		} else if (c === '\\' && i + 1 < s.length) {
			cur += s[i + 1];
			has = true;
			i += 2;
		} else {
			cur += c;
			has = true;
			i++;
		}
	}
	if (has) words.push(cur);
	return words;
}

const WITH_VALUE = new Set([
	'-X',
	'--request',
	'-H',
	'--header',
	'-d',
	'--data',
	'--data-raw',
	'--data-binary',
	'--data-ascii',
	'--data-urlencode',
	'--json',
	'-u',
	'--user',
	'-F',
	'--form',
	'--form-string',
	'-A',
	'--user-agent',
	'-e',
	'--referer',
	'-b',
	'--cookie',
	'-o',
	'--output',
	'-m',
	'--max-time',
	'--connect-timeout',
	'-x',
	'--proxy',
	'--url',
	'-w',
	'--write-out',
	'--retry',
	'-c',
	'--cookie-jar',
	'-T',
	'--upload-file',
	'--cacert',
	'--cert',
	'--key',
	'-r',
	'--range',
	'--resolve',
	'--limit-rate',
	'--oauth2-bearer',
]);

export function parseCurl(input: string): CurlRequest {
	const words = shellWords(input.trim());
	if (!words.length) throw new Error('Paste a curl command.');
	if (words[0] !== 'curl' && !words[0].endsWith('/curl') && words[0] !== 'curl.exe')
		throw new Error('The command should start with curl.');
	const req: CurlRequest = {
		method: '',
		url: '',
		headers: [],
		body: null,
		form: [],
		auth: null,
		insecure: false,
		followRedirects: false,
		notes: [],
	};
	const data: string[] = [];
	let get = false;
	let head = false;
	let json = false;

	const args = words.slice(1);
	for (let i = 0; i < args.length; i++) {
		let a = args[i];
		let value: string | undefined;
		// --opt=value and -Xvalue forms
		const eq = /^(--[a-z0-9-]+)=(.*)$/s.exec(a);
		if (eq && WITH_VALUE.has(eq[1])) [a, value] = [eq[1], eq[2]];
		else if (/^-[A-Za-z]./.test(a) && WITH_VALUE.has(a.slice(0, 2))) [a, value] = [a.slice(0, 2), a.slice(2)];
		if (WITH_VALUE.has(a) && value === undefined) {
			if (i + 1 >= args.length) throw new Error(`${a} needs a value.`);
			value = args[++i];
		}
		switch (a) {
			case '-X':
			case '--request':
				req.method = value!.toUpperCase();
				break;
			case '-H':
			case '--header': {
				const idx = value!.indexOf(':');
				if (idx > 0) req.headers.push([value!.slice(0, idx).trim(), value!.slice(idx + 1).trim()]);
				break;
			}
			case '-d':
			case '--data':
			case '--data-ascii':
			case '--data-binary':
			case '--data-raw':
				if (value!.startsWith('@') && a !== '--data-raw')
					req.notes.push(
						`The body is read from the file ${value!.slice(1)}; the code sends the file name instead.`,
					);
				data.push(
					a === '-d' || a === '--data' || a === '--data-ascii' ? value!.replace(/[\r\n]/g, '') : value!,
				);
				break;
			case '--data-urlencode': {
				const k = value!.indexOf('=');
				data.push(
					k >= 0
						? `${value!.slice(0, k)}=${encodeURIComponent(value!.slice(k + 1))}`
						: encodeURIComponent(value!),
				);
				break;
			}
			case '--json':
				data.push(value!);
				json = true;
				break;
			case '-F':
			case '--form':
			case '--form-string': {
				const k = value!.indexOf('=');
				if (k < 0) throw new Error(`-F ${value} should look like name=value.`);
				req.form.push([value!.slice(0, k), value!.slice(k + 1)]);
				break;
			}
			case '-u':
			case '--user': {
				const k = value!.indexOf(':');
				req.auth =
					k >= 0
						? { user: value!.slice(0, k), password: value!.slice(k + 1) }
						: { user: value!, password: '' };
				break;
			}
			case '--oauth2-bearer':
				req.headers.push(['Authorization', `Bearer ${value}`]);
				break;
			case '-A':
			case '--user-agent':
				req.headers.push(['User-Agent', value!]);
				break;
			case '-e':
			case '--referer':
				req.headers.push(['Referer', value!]);
				break;
			case '-b':
			case '--cookie':
				if (value!.includes('=')) req.headers.push(['Cookie', value!]);
				else req.notes.push(`Cookies are read from the file ${value}; the code leaves them out.`);
				break;
			case '--url':
				req.url = value!;
				break;
			case '-G':
			case '--get':
				get = true;
				break;
			case '-I':
			case '--head':
				head = true;
				break;
			case '-k':
			case '--insecure':
				req.insecure = true;
				break;
			case '-L':
			case '--location':
				req.followRedirects = true;
				break;
			case '-T':
			case '--upload-file':
				req.notes.push(`The file ${value} is uploaded as the body; the code sends a placeholder.`);
				data.push(`<contents of ${value}>`);
				if (!req.method) req.method = 'PUT';
				break;
			default:
				if (WITH_VALUE.has(a)) break; // options that don't change the request (-o, -m…)
				if (a.startsWith('-')) {
					// Ignore flags like --compressed, -s, -v, -i; combined short flags like -sSL.
					if (/^-[a-zA-Z]+$/.test(a)) {
						if (a.includes('L')) req.followRedirects = true;
						if (a.includes('k')) req.insecure = true;
						if (a.includes('I')) head = true;
						if (a.includes('G')) get = true;
					}
					break;
				}
				if (!req.url) req.url = a;
				else req.notes.push(`Only the first URL is used; ${a} is ignored.`);
		}
	}
	if (!req.url) throw new Error('The command has no URL.');
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(req.url)) req.url = `http://${req.url}`;

	const hasHeader = (name: string) => req.headers.some(([h]) => h.toLowerCase() === name.toLowerCase());
	if (data.length) {
		const body = data.join('&');
		if (get) {
			req.url += (req.url.includes('?') ? '&' : '?') + body;
		} else {
			req.body = body;
			if (json) {
				if (!hasHeader('content-type')) req.headers.push(['Content-Type', 'application/json']);
				if (!hasHeader('accept')) req.headers.push(['Accept', 'application/json']);
			} else if (!hasHeader('content-type'))
				req.headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
		}
	}
	if (!req.method) req.method = head ? 'HEAD' : req.body !== null || req.form.length ? 'POST' : 'GET';
	return req;
}

function isJson(req: CurlRequest): boolean {
	const ct = req.headers.find(([h]) => h.toLowerCase() === 'content-type')?.[1] ?? '';
	if (!/json/i.test(ct) || req.body === null) return false;
	try {
		JSON.parse(req.body);
		return true;
	} catch {
		return false;
	}
}

const js = (s: string) => JSON.stringify(s);

export function toFetch(req: CurlRequest): string {
	const lines: string[] = [];
	const headers = [...req.headers];
	if (req.auth)
		headers.push(['Authorization', `Basic \${btoa(${js(`${req.auth.user}:${req.auth.password}`)})}`]);
	const opts: string[] = [];
	if (req.method !== 'GET') opts.push(`\tmethod: ${js(req.method)},`);
	const shownHeaders = req.form.length
		? headers.filter(([h]) => h.toLowerCase() !== 'content-type')
		: headers;
	if (shownHeaders.length) {
		opts.push('\theaders: {');
		for (const [k, v] of shownHeaders)
			opts.push(`\t\t${js(k)}: ${k === 'Authorization' && v.startsWith('Basic ${') ? `\`${v}\`` : js(v)},`);
		opts.push('\t},');
	}
	if (req.form.length) {
		lines.push('const form = new FormData();');
		for (const [k, v] of req.form)
			lines.push(
				v.startsWith('@')
					? `form.append(${js(k)}, fileInput.files[0]); // ${v.slice(1)}`
					: `form.append(${js(k)}, ${js(v)});`,
			);
		lines.push('');
		opts.push('\tbody: form,');
	} else if (req.body !== null) {
		if (isJson(req))
			opts.push(
				`\tbody: JSON.stringify(${JSON.stringify(JSON.parse(req.body), null, '\t').replace(/\n/g, '\n\t')}),`,
			);
		else opts.push(`\tbody: ${js(req.body)},`);
	}
	lines.push(
		`const response = await fetch(${js(req.url)}${opts.length ? `, {\n${opts.join('\n')}\n}` : ''});`,
	);
	lines.push(
		req.method === 'HEAD'
			? 'console.log(response.status, [...response.headers]);'
			: 'const data = await response.text();',
	);
	if (req.insecure)
		lines.unshift('// curl -k skipped certificate checks; browsers and fetch always check them.');
	return lines.join('\n');
}

function py(s: string): string {
	return JSON.stringify(s).replace(/\\u([0-9a-f]{4})/g, '\\u$1');
}

function pyValue(v: unknown, indent = ''): string {
	if (v === null) return 'None';
	if (v === true) return 'True';
	if (v === false) return 'False';
	if (typeof v === 'string') return py(v);
	if (typeof v === 'number') return String(v);
	const inner = indent + '    ';
	if (Array.isArray(v))
		return v.length ? `[\n${v.map((x) => inner + pyValue(x, inner)).join(',\n')},\n${indent}]` : '[]';
	const entries = Object.entries(v as Record<string, unknown>);
	return entries.length
		? `{\n${entries.map(([k, x]) => `${inner}${py(k)}: ${pyValue(x, inner)}`).join(',\n')},\n${indent}}`
		: '{}';
}

export function toPython(req: CurlRequest): string {
	const lines = ['import requests', ''];
	const args = [py(req.url)];
	const headers = req.form.length
		? req.headers.filter(([h]) => h.toLowerCase() !== 'content-type')
		: req.headers;
	const json = isJson(req);
	const shown = json ? headers.filter(([h]) => h.toLowerCase() !== 'content-type') : headers;
	if (shown.length) {
		lines.push('headers = {');
		for (const [k, v] of shown) lines.push(`    ${py(k)}: ${py(v)},`);
		lines.push('}', '');
		args.push('headers=headers');
	}
	if (req.form.length) {
		const files = req.form.filter(([, v]) => v.startsWith('@'));
		const fields = req.form.filter(([, v]) => !v.startsWith('@'));
		if (fields.length) {
			lines.push('data = {');
			for (const [k, v] of fields) lines.push(`    ${py(k)}: ${py(v)},`);
			lines.push('}', '');
			args.push('data=data');
		}
		lines.push('files = {');
		for (const [k, v] of files) lines.push(`    ${py(k)}: open(${py(v.slice(1).split(';')[0])}, "rb"),`);
		lines.push('}', '');
		args.push('files=files');
	} else if (req.body !== null) {
		if (json) {
			lines.push(`json_data = ${pyValue(JSON.parse(req.body))}`, '');
			args.push('json=json_data');
		} else {
			lines.push(`data = ${py(req.body)}`, '');
			args.push('data=data');
		}
	}
	if (req.auth) args.push(`auth=(${py(req.auth.user)}, ${py(req.auth.password)})`);
	if (req.insecure) args.push('verify=False');
	if (req.method === 'HEAD' && req.followRedirects) args.push('allow_redirects=True');
	const fn = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(req.method)
		? `requests.${req.method.toLowerCase()}(`
		: `requests.request(${py(req.method)}, `;
	lines.push(`response = ${fn}${args.join(', ')})`);
	lines.push(
		'print(response.status_code)',
		req.method === 'HEAD' ? 'print(response.headers)' : 'print(response.text)',
	);
	return lines.join('\n');
}

function goStr(s: string): string {
	return s.includes('`') || s.includes('\r')
		? JSON.stringify(s)
		: s.includes('\n') || s.includes('"')
			? `\`${s}\``
			: JSON.stringify(s);
}

export function toGo(req: CurlRequest): string {
	const imports = new Set(['fmt', 'io', 'net/http']);
	const pre: string[] = [];
	let body = 'nil';
	if (req.form.length) {
		imports.add('bytes').add('mime/multipart');
		pre.push('\tvar buf bytes.Buffer', '\tw := multipart.NewWriter(&buf)');
		for (const [k, v] of req.form) {
			if (v.startsWith('@')) {
				imports.add('os');
				const path = v.slice(1).split(';')[0];
				pre.push(
					`\tf, err := os.Open(${goStr(path)})`,
					'\tif err != nil {\n\t\tpanic(err)\n\t}',
					'\tdefer f.Close()',
					`\tpart, _ := w.CreateFormFile(${goStr(k)}, ${goStr(path.split('/').pop()!)})`,
					'\tio.Copy(part, f)',
				);
			} else pre.push(`\tw.WriteField(${goStr(k)}, ${goStr(v)})`);
		}
		pre.push('\tw.Close()', '');
		body = '&buf';
	} else if (req.body !== null) {
		imports.add('strings');
		body = `strings.NewReader(${goStr(req.body)})`;
	}
	const lines = [
		'package main',
		'',
		'import (',
		...[...imports].sort().map((i) => `\t"${i}"`),
		')',
		'',
		'func main() {',
		...pre,
	];
	if (req.insecure) {
		lines.splice(lines.indexOf(')'), 0, '\t"crypto/tls"');
		lines.push(
			'\tclient := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}',
		);
	} else lines.push('\tclient := &http.Client{}');
	lines.push(`\treq, err := http.NewRequest(${goStr(req.method)}, ${goStr(req.url)}, ${body})`);
	lines.push('\tif err != nil {\n\t\tpanic(err)\n\t}');
	for (const [k, v] of req.headers) {
		if (req.form.length && k.toLowerCase() === 'content-type') continue;
		lines.push(`\treq.Header.Set(${goStr(k)}, ${goStr(v)})`);
	}
	if (req.form.length) lines.push('\treq.Header.Set("Content-Type", w.FormDataContentType())');
	if (req.auth) lines.push(`\treq.SetBasicAuth(${goStr(req.auth.user)}, ${goStr(req.auth.password)})`);
	lines.push(
		'\tresp, err := client.Do(req)',
		'\tif err != nil {\n\t\tpanic(err)\n\t}',
		'\tdefer resp.Body.Close()',
		'\tdata, _ := io.ReadAll(resp.Body)',
		'\tfmt.Println(resp.Status)',
		'\tfmt.Println(string(data))',
		'}',
	);
	// Sort the tls import into place.
	const start = lines.indexOf('import (') + 1;
	const end = lines.indexOf(')');
	const sorted = lines.slice(start, end).sort();
	lines.splice(start, end - start, ...sorted);
	return lines.join('\n');
}

export const TARGETS = {
	fetch: { label: 'JavaScript (fetch)', render: toFetch, ext: 'js' },
	python: { label: 'Python (requests)', render: toPython, ext: 'py' },
	go: { label: 'Go (net/http)', render: toGo, ext: 'go' },
} as const;
export type Target = keyof typeof TARGETS;
