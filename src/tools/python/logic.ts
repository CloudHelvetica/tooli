/**
 * The Python notebook's pure helpers: notebooks as .ipynb, which imports need a package, and
 * tidying Python's tracebacks. No DOM, no WebAssembly.
 */

export interface Cell {
	source: string;
}

/** Packages the notebook can load (with their dependencies); see src/integrations/pyodide.ts. */
export const AVAILABLE = ['numpy', 'pandas', 'matplotlib', 'python-calamine'];

/** Import names that come from a package with another name. */
const PACKAGE_OF: Record<string, string> = {
	mpl_toolkits: 'matplotlib',
	pylab: 'matplotlib',
	python_calamine: 'python-calamine',
};

/** The top-level modules a piece of code imports (a quick scan, not a parser). */
export function importedModules(code: string): string[] {
	const found = new Set<string>();
	for (const line of code.split('\n')) {
		const text = line.replace(/#.*$/, '').trim();
		let match = text.match(/^import\s+(.+)$/);
		if (match) {
			for (const part of match[1].split(',')) {
				const name = part.trim().split(/\s+/)[0]?.split('.')[0];
				if (name) found.add(name);
			}
			continue;
		}
		match = text.match(/^from\s+([\w.]+)\s+import\b/);
		if (match && !match[1].startsWith('.')) found.add(match[1].split('.')[0]);
	}
	return [...found];
}

/** The packages to load before running `code`. */
export function packagesFor(code: string): string[] {
	const wanted = new Set<string>();
	for (const name of importedModules(code)) {
		const pkg = PACKAGE_OF[name] ?? name;
		if (AVAILABLE.includes(pkg)) wanted.add(pkg);
	}
	// pandas reads Excel files with calamine here (openpyxl isn't built for Pyodide).
	if (wanted.has('pandas')) wanted.add('python-calamine');
	return [...wanted];
}

/** A Python traceback without Pyodide's own frames. */
export function tidyTraceback(message: string): string {
	const lines = message.replace(/\r/g, '').split('\n');
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		// Frames inside Pyodide's runner: the "File" line and the source line under it.
		if (
			/^\s+File "\/lib\/python[\d.]+(\.zip)?\/(site-packages\/)?(_pyodide|pyodide)\//.test(line) ||
			/^\s+(File "<exec>"|Cell), line \d+, in _tooli_/.test(line)
		) {
			while (i + 1 < lines.length && /^\s{4,}/.test(lines[i + 1]) && !/^\s+File "/.test(lines[i + 1])) i++;
			continue;
		}
		out.push(line.replace(/File "<exec>"/g, 'Cell'));
	}
	return out.join('\n').trim();
}

/** A notebook as Jupyter's .ipynb (nbformat 4). */
export function toIpynb(cells: Cell[]): string {
	return JSON.stringify(
		{
			nbformat: 4,
			nbformat_minor: 5,
			metadata: {
				kernelspec: { name: 'python3', display_name: 'Python 3 (Pyodide)', language: 'python' },
				language_info: { name: 'python' },
			},
			cells: cells.map((cell, i) => ({
				id: `cell-${i + 1}`,
				cell_type: 'code',
				metadata: {},
				execution_count: null,
				outputs: [],
				source: cell.source.split(/(?<=\n)/),
			})),
		},
		null,
		1,
	);
}

/** The code cells of a .ipynb file (Markdown cells become comments). */
export function fromIpynb(text: string): Cell[] {
	let notebook: { cells?: { cell_type?: string; source?: string | string[] }[] };
	try {
		notebook = JSON.parse(text);
	} catch {
		throw new Error('This isn’t a Jupyter notebook (.ipynb).');
	}
	if (!Array.isArray(notebook.cells)) throw new Error('This notebook has no cells.');
	const cells: Cell[] = [];
	for (const cell of notebook.cells) {
		const source = Array.isArray(cell.source) ? cell.source.join('') : (cell.source ?? '');
		if (cell.cell_type === 'code') cells.push({ source });
		else if (cell.cell_type === 'markdown' && source.trim())
			cells.push({
				source: source
					.split('\n')
					.map((line) => `# ${line}`.trimEnd())
					.join('\n'),
			});
	}
	if (!cells.length) throw new Error('This notebook has no cells.');
	return cells;
}

export const STARTER = `import pandas as pd
import matplotlib.pyplot as plt

df = pd.DataFrame({
    "month": ["Jan", "Feb", "Mar", "Apr", "May", "Jun"],
    "sales": [120, 135, 150, 145, 170, 190],
})
df.plot(x="month", y="sales", kind="bar", legend=False, title="Sales by month")
df.describe()`;
