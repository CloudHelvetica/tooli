/**
 * Behaviour for `<BatchList id="…">`: a row per file of a batch run with its progress, result or
 * error, a Download button per finished file and "Download all" as a ZIP. Browser only.
 *
 *   const list = new BatchList('batch', 'watermarked-pdfs.zip');
 *   list.show(files.map((f) => ({ name: f.name, size: f.size, detail: '3 pages · 1.2 MB' })));
 *   const outputs = await list.run(async (index) => ({ output: { name, data, type } }), { working: 'Adding watermark…' });
 */
import { describeBatch, runBatch, zipFiles, type NamedBytes } from './batch';
import { $, download } from './dom';
import { formatBytes, sizeChange } from './file-utils';
import { nextFrame, toBlob } from './files';

export interface BatchOutput extends NamedBytes {
	type: string;
}

export interface BatchFile {
	name: string;
	/** Size in bytes, to show the result's size against. */
	size: number;
	/** The line under the name before processing, e.g. "4 pages · 1.2 MB". */
	detail: string;
	/** Why the file can't be processed at all (e.g. it is encrypted). */
	error?: string;
}

export interface BatchResult {
	/** The file made, or null when there is nothing to download (`note` says why). */
	output: BatchOutput | null;
	/** Added to the row, e.g. "3 images made smaller". */
	note?: string;
}

export interface RunOptions {
	/** Row status while a file is being processed, e.g. "Compressing…". */
	working: string;
	/** Checked before each file: true stops the run, e.g. when new files are opened. */
	stopped?(): boolean;
	/** Before each file, with its position among the files being processed. */
	onStart?(index: number, position: number, total: number): void;
	/** Noun for the summary. Default "PDF". */
	noun?: string;
	/** How the summary counts files with no output. Default "unchanged". */
	skipped?: string;
}

interface Row extends BatchFile {
	el: HTMLLIElement;
	output?: BatchOutput;
	failure?: string;
	finished: boolean;
}

const part = <T extends HTMLElement = HTMLElement>(el: HTMLElement, name: string) =>
	el.querySelector<T>(`[data-${name}]`)!;

export class BatchList {
	private rows: Row[] = [];
	private readonly section: HTMLElement;

	/** `zipName` names the "Download all" ZIP, e.g. "compressed-pdfs.zip". */
	constructor(
		private readonly id: string,
		private readonly zipName: string,
	) {
		this.section = $(id);
		part(this.section, 'batch-all').addEventListener('click', () => {
			const outputs = this.outputs();
			if (outputs.length === 1) this.save(outputs[0]!);
			else if (outputs.length) download(this.zipName, toBlob(zipFiles(outputs), 'application/zip'));
		});
	}

	/** Show one row per file, ready to process. */
	show(files: readonly BatchFile[]): void {
		const template = $<HTMLTemplateElement>(`${this.id}-row`);
		this.rows = files.map((file) => {
			const el = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
			const row: Row = { ...file, el, finished: false };
			part(el, 'name').textContent = file.name;
			const button = part(el, 'download');
			button.addEventListener('click', () => row.output && this.save(row.output));
			return row;
		});
		part(this.section, 'batch-rows').replaceChildren(...this.rows.map((row) => row.el));
		this.reset();
		this.section.hidden = false;
	}

	hide(): void {
		this.section.hidden = true;
		this.rows = [];
		part(this.section, 'batch-rows').replaceChildren();
	}

	/** Clear every result: they no longer match the settings. Files that can't be read stay marked. */
	reset(): void {
		for (const row of this.rows) {
			row.output = row.failure = undefined;
			row.finished = false;
			this.render(row, row.detail);
		}
		this.summary('');
		this.update();
	}

	/**
	 * Run `work` on every file that can be read, one after another. A file that fails shows its error
	 * and the rest go on. Returns the outputs made, or undefined if the run was stopped.
	 */
	async run(
		work: (index: number) => Promise<BatchResult>,
		options: RunOptions,
	): Promise<BatchOutput[] | undefined> {
		this.reset();
		const indices = this.rows.flatMap((row, index) => (row.error ? [] : [index]));
		for (const index of indices) this.render(this.rows[index]!, 'Waiting…');
		const rows = this.rows;
		await runBatch(
			indices,
			async (index, position) => {
				options.onStart?.(index, position, indices.length);
				this.render(rows[index]!, options.working);
				await nextFrame();
				return work(index);
			},
			{
				stopped: () => this.rows !== rows || (options.stopped?.() ?? false),
				onDone: (position, outcome) => {
					if (this.rows !== rows) return;
					const row = rows[indices[position]!]!;
					row.finished = true;
					if (outcome.ok) this.finish(row, outcome.value);
					else {
						row.failure = outcome.error;
						this.render(row, row.detail);
					}
					this.update();
				},
			},
		);
		if (this.rows !== rows || options.stopped?.()) return undefined;
		const done = rows.filter((row) => row.output);
		this.summary(
			describeBatch(
				{
					files: rows.length,
					sizes: done.map((row) => ({ before: row.size, after: row.output!.data.length })),
					failed: rows.filter((row) => row.error || row.failure).length,
					skipped: rows.filter((row) => row.finished && !row.output && !row.failure).length,
				},
				options.noun,
				options.skipped,
			),
		);
		return this.outputs();
	}

	summary(text: string): void {
		part(this.section, 'batch-summary').textContent = text;
	}

	/** Every finished file's output, in order. */
	outputs(): BatchOutput[] {
		return this.rows.flatMap((row) => (row.output ? [row.output] : []));
	}

	private finish(row: Row, result: BatchResult): void {
		row.output = result.output ?? undefined;
		const size = result.output
			? `${formatBytes(row.size)} → ${formatBytes(result.output.data.length)}`
			: undefined;
		this.render(row, [size, result.note].filter(Boolean).join(' · ') || 'Done');
		if (!result.output) return;
		const change = part(row.el, 'change');
		change.textContent = sizeChange(row.size, result.output.data.length);
		change.classList.toggle('text-success', result.output.data.length < row.size);
		// "±0%" says nothing the sizes don't.
		change.hidden = !change.textContent || change.textContent === '±0%';
	}

	private save(output: BatchOutput): void {
		download(output.name, toBlob(output.data, output.type));
	}

	private render(row: Row, detail: string): void {
		const error = row.error ?? row.failure;
		part(row.el, 'detail').textContent = detail;
		part(row.el, 'change').hidden = true;
		part(row.el, 'error').hidden = !error;
		part(row.el, 'error-text').textContent = error ?? '';
		const button = part(row.el, 'download');
		button.hidden = !row.output;
		if (row.output) button.setAttribute('aria-label', `Download ${row.output.name}`);
	}

	private update(): void {
		const count = this.outputs().length;
		part(this.section, 'batch-actions').hidden = count === 0;
		part(this.section, 'batch-all-label').textContent =
			count > 1 ? `Download all ${count} (.zip)` : 'Download';
	}
}
