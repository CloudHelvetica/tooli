/// <reference lib="webworker" />
/**
 * Python (Pyodide: CPython 3.14 in WebAssembly, MPL-2.0) off the main thread. Pyodide's own files
 * are served unmodified from this site under vendor/pyodide and loaded at run time; packages
 * load from there too, on the first import that needs them. Nothing is fetched from elsewhere:
 * micropip and other network installs aren't offered.
 */
import type { PyodideAPI } from 'pyodide';
import { packagesFor, tidyTraceback } from './logic';

export type Request =
	| { id: number; type: 'init'; base: string }
	| { id: number; type: 'run'; code: string }
	| { id: number; type: 'write'; name: string; data: Uint8Array }
	| { id: number; type: 'read'; name: string }
	| { id: number; type: 'files' };

export interface RunResult {
	/** The value of the cell's last expression: HTML (sanitized by the page) or text. */
	value?: { html?: string; text?: string };
	/** Matplotlib figures drawn by the cell, as PNG (base64). */
	figures: string[];
	error?: string;
}

export interface FileInfo {
	name: string;
	size: number;
}

export type Message =
	| { id: number; ok: true; result: unknown }
	| { id: number; ok: false; error: string }
	| { id: number; stream: 'stdout' | 'stderr'; text: string }
	| { id: number; status: string };

const HELPERS = `
import base64 as _b64, io as _io, os as _os, sys as _sys, warnings as _warnings
from pyodide.code import eval_code_async as _eval_code_async

_os.environ["MPLBACKEND"] = "AGG"

def _tooli_display(value):
    if value is None:
        return None
    to_html = getattr(value, "_repr_html_", None)
    if callable(to_html) and not isinstance(value, type):
        try:
            html = to_html()
            if html:
                return {"html": html}
        except Exception:
            pass
    return {"text": repr(value)}

def _tooli_figures():
    if "matplotlib.pyplot" not in _sys.modules:
        return []
    import matplotlib.pyplot as plt
    out = []
    for number in plt.get_fignums():
        buffer = _io.BytesIO()
        with _warnings.catch_warnings():
            # Pyodide's Agg build warns about float text positions on every draw.
            _warnings.simplefilter("ignore", DeprecationWarning)
            plt.figure(number).savefig(buffer, format="png", dpi=100, bbox_inches="tight")
        out.append(_b64.b64encode(buffer.getvalue()).decode())
    plt.close("all")
    return out

def _tooli_after_load():
    try:
        import pandas as pd
        pd.set_option("io.excel.xlsx.reader", "calamine")
        pd.set_option("io.excel.xls.reader", "calamine")
    except Exception:
        pass

async def _tooli_run(code):
    value = await _eval_code_async(code, globals(), filename="<exec>")
    return _tooli_display(value)
`;

let pyodide: PyodideAPI | undefined;
let current = 0;

async function init(id: number, base: string) {
	if (pyodide) return;
	self.postMessage({ id, status: 'Downloading Python (first time only)…' } satisfies Message);
	const { loadPyodide } = (await import(
		/* @vite-ignore */ `${base}/pyodide.mjs`
	)) as typeof import('pyodide');
	pyodide = await loadPyodide({
		indexURL: `${base}/`,
		stdout: (text) => self.postMessage({ id: current, stream: 'stdout', text } satisfies Message),
		stderr: (text) => self.postMessage({ id: current, stream: 'stderr', text } satisfies Message),
		checkAPIVersion: true,
	});
	pyodide.setStdin({ error: true });
	await pyodide.runPythonAsync(HELPERS);
	pyodide.FS.mkdirTree('/home/pyodide');
	pyodide.FS.chdir('/home/pyodide');
}

async function run(id: number, code: string): Promise<RunResult> {
	const py = pyodide!;
	const packages = packagesFor(code);
	if (packages.length) {
		self.postMessage({ id, status: `Loading ${packages.join(', ')}…` } satisfies Message);
		await py.loadPackage(packages, { messageCallback: () => {}, errorCallback: () => {} });
		if (packages.includes('pandas')) await py.runPythonAsync('_tooli_after_load()');
		self.postMessage({ id, status: 'Running…' } satisfies Message);
	}
	const runner = py.globals.get('_tooli_run');
	const figuresOf = py.globals.get('_tooli_figures');
	const result: RunResult = { figures: [] };
	try {
		const value = await runner(code);
		if (value) {
			result.value = value.toJs({ dict_converter: Object.fromEntries });
			value.destroy?.();
		}
	} catch (error) {
		result.error = tidyTraceback(error instanceof Error ? error.message : String(error));
		if (/ModuleNotFoundError/.test(result.error))
			result.error += '\n\nThis notebook offers the standard library plus numpy, pandas and matplotlib.';
	} finally {
		try {
			const figures = figuresOf();
			result.figures = figures.toJs();
			figures.destroy?.();
		} catch {
			// No figures if matplotlib itself failed.
		}
		runner.destroy();
		figuresOf.destroy();
	}
	return result;
}

function files(): FileInfo[] {
	const fs = pyodide!.FS;
	const out: FileInfo[] = [];
	const walk = (dir: string, prefix: string) => {
		for (const name of fs.readdir(dir) as string[]) {
			if (name === '.' || name === '..' || name.startsWith('.')) continue;
			const path = `${dir}/${name}`;
			const stat = fs.stat(path);
			if (fs.isDir(stat.mode)) walk(path, `${prefix}${name}/`);
			else out.push({ name: `${prefix}${name}`, size: stat.size });
		}
	};
	walk('/home/pyodide', '');
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function handle(request: Request): Promise<unknown> {
	switch (request.type) {
		case 'init':
			return init(request.id, request.base);
		case 'run':
			return run(request.id, request.code);
		case 'write': {
			const name = request.name.replace(/^.*[\\/]/, '');
			pyodide!.FS.writeFile(`/home/pyodide/${name}`, request.data);
			return name;
		}
		case 'read':
			return pyodide!.FS.readFile(`/home/pyodide/${request.name.replace(/\.\.+/g, '.')}`);
		case 'files':
			return files();
	}
}

self.addEventListener('message', async (event: MessageEvent<Request>) => {
	const request = event.data;
	current = request.id;
	try {
		const result = await handle(request);
		self.postMessage({ id: request.id, ok: true, result } satisfies Message);
	} catch (error) {
		self.postMessage({
			id: request.id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		} satisfies Message);
	}
});
