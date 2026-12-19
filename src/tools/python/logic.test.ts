import { describe, expect, it } from 'vitest';
import { fromIpynb, importedModules, packagesFor, tidyTraceback, toIpynb } from './logic';

describe('importedModules and packagesFor', () => {
	it('finds top-level imports', () => {
		const code =
			'import numpy as np, os\nfrom pandas.api import types\nfrom . import x\n# import scipy\nimport matplotlib.pyplot as plt';
		expect(importedModules(code)).toEqual(['numpy', 'os', 'pandas', 'matplotlib']);
		expect(packagesFor(code)).toEqual(['numpy', 'pandas', 'matplotlib', 'python-calamine']);
	});

	it('maps import names to packages and skips unavailable ones', () => {
		expect(packagesFor('from mpl_toolkits.mplot3d import Axes3D\nimport scipy\nimport openpyxl')).toEqual([
			'matplotlib',
		]);
	});
});

describe('tidyTraceback', () => {
	it('drops Pyodide frames and names the cell', () => {
		const message = [
			'Traceback (most recent call last):',
			'  File "/lib/python3.14/site-packages/_pyodide/_base.py", line 597, in eval_code_async',
			'    await CodeRunner(',
			'    ...<9 lines>...',
			'  File "<exec>", line 2, in <module>',
			'ZeroDivisionError: division by zero',
		].join('\n');
		expect(tidyTraceback(message)).toBe(
			'Traceback (most recent call last):\n  Cell, line 2, in <module>\nZeroDivisionError: division by zero',
		);
	});

	it('drops the notebook runner and zipped stdlib frames', () => {
		const message = [
			'Traceback (most recent call last):',
			'  File "<exec>", line 41, in _tooli_run',
			'  File "/lib/python314.zip/_pyodide/_base.py", line 619, in eval_code_async',
			'    await CodeRunner(',
			'    ...<10 lines>...',
			'    .run_async(globals, locals)',
			'  File "/lib/python314.zip/_pyodide/_base.py", line 420, in run_async',
			'    coroutine = eval(self.code, globals, locals)',
			'  File "<exec>", line 2, in <module>',
			'ZeroDivisionError: division by zero',
		].join('\n');
		expect(tidyTraceback(message)).toBe(
			'Traceback (most recent call last):\n  Cell, line 2, in <module>\nZeroDivisionError: division by zero',
		);
	});
});

describe('ipynb', () => {
	it('round-trips code cells', () => {
		const cells = [{ source: 'x = 1\nprint(x)' }, { source: 'x' }];
		const json = toIpynb(cells);
		expect(JSON.parse(json).cells[0].source).toEqual(['x = 1\n', 'print(x)']);
		expect(fromIpynb(json)).toEqual(cells);
	});

	it('turns Markdown cells into comments', () => {
		const nb = {
			cells: [
				{ cell_type: 'markdown', source: ['# Title\n', 'Text'] },
				{ cell_type: 'code', source: 'pass' },
			],
		};
		expect(fromIpynb(JSON.stringify(nb))).toEqual([{ source: '# # Title\n# Text' }, { source: 'pass' }]);
	});

	it('rejects other files', () => {
		expect(() => fromIpynb('nope')).toThrow(/isn’t a Jupyter notebook/);
		expect(() => fromIpynb('{"cells":[]}')).toThrow(/no cells/);
	});
});
