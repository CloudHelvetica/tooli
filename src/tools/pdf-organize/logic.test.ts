import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFNumber,
	PDFRef,
	PDFStream,
	PDFString,
	StandardFonts,
	type PDFObject,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createPdf } from '~/lib/pdf';
import { viewPages, withPdfJs } from '~/lib/testing/pdfjs';
import {
	describeChanges,
	duplicateItems,
	insertBlank,
	isUnchanged,
	itemsFor,
	moveSelected,
	moveTo,
	organizePdf,
	rangeIds,
	removeItems,
	rotateItems,
	type PageItem,
} from './logic';

const N = (s: string) => PDFName.of(s);
const S = (s: string) => PDFString.of(s);

function counter() {
	let id = 0;
	return () => ++id;
}

/** Items for the original document's pages in the given order (0-based). */
const order = (list: number[], rotation = 0): PageItem[] =>
	list.map((page, i) => ({ id: i + 1, source: { file: 0, page }, rotation }));

/**
 * Four pages ("Page 1"…) with every kind of thing that points at pages:
 * bookmarks (nested, explicit, named, action), links, named destinations in
 * both places, an opening view, page labels, form fields (one widget on page
 * 2, one field with widgets on pages 2 and 3), a note with a pop-up, a tagged
 * structure tree and an article thread across pages 1–3.
 */
async function richPdf(): Promise<Uint8Array> {
	const doc = await createPdf();
	doc.setTitle('Organise test');
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const ctx = doc.context;
	const pages = [1, 2, 3, 4].map((n) => {
		const page = doc.addPage([300, 400]);
		page.drawText(`Page ${n}`, { x: 40, y: 340, size: 20, font });
		return page;
	});
	const refs = pages.map((p) => p.ref);
	const fit = (i: number) => ctx.obj([refs[i]!, N('Fit')]);
	const annots: PDFObject[][] = [[], [], [], []];
	const link = (on: number, rect: number[], extra: Record<string, PDFObject>) => {
		const ref = ctx.register(
			ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], P: refs[on] }),
		);
		const dict = ctx.lookup(ref, PDFDict);
		for (const [k, v] of Object.entries(extra)) dict.set(N(k), v);
		annots[on]!.push(ref);
		return ref;
	};
	link(0, [10, 10, 60, 30], { Dest: fit(1) });
	link(0, [70, 10, 120, 30], { A: ctx.obj({ S: 'GoTo', D: fit(3) }) });
	link(0, [130, 10, 180, 30], { Dest: S('two') });
	link(0, [190, 10, 240, 30], { A: ctx.obj({ S: 'GoTo', D: S('four') }) });
	link(0, [250, 10, 290, 30], { A: ctx.obj({ S: 'URI', URI: S('https://example.com/') }) });
	link(1, [10, 10, 60, 30], { Dest: fit(0) });
	link(3, [10, 10, 60, 30], { Dest: fit(2) });

	// Form: "name" (field and widget in one, page 2) and "shared" (widgets on pages 2 and 3).
	const widget = (on: number, rect: number[], extra: Record<string, PDFObject | string>) => {
		const ref = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: rect, P: refs[on], F: 4 }));
		const dict = ctx.lookup(ref, PDFDict);
		for (const [k, v] of Object.entries(extra)) dict.set(N(k), typeof v === 'string' ? S(v) : v);
		annots[on]!.push(ref);
		return ref;
	};
	const nameField = widget(1, [20, 200, 200, 220], { FT: N('Tx'), T: 'name', V: 'Ada' });
	const shared = ctx.register(ctx.obj({ FT: 'Tx', T: S('shared'), V: S('Same') }));
	const sharedKids = [
		widget(1, [20, 150, 200, 170], { Parent: shared }),
		widget(2, [20, 150, 200, 170], { Parent: shared }),
	];
	ctx.lookup(shared, PDFDict).set(N('Kids'), ctx.obj(sharedKids));
	doc.catalog.set(
		N('AcroForm'),
		ctx.obj({ Fields: [nameField, shared], DA: S('/Helv 0 Tf 0 g'), DR: { Font: { Helv: font.ref } } }),
	);

	// A note with a pop-up on page 3.
	const note = ctx.register(
		ctx.obj({
			Type: 'Annot',
			Subtype: 'Text',
			Rect: [200, 300, 220, 320],
			Contents: S('Check this'),
			P: refs[2],
		}),
	);
	const popup = ctx.register(
		ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [200, 200, 290, 290], Parent: note, P: refs[2] }),
	);
	ctx.lookup(note, PDFDict).set(N('Popup'), popup);
	annots[2]!.push(note, popup);
	pages.forEach((page, i) => page.node.set(N('Annots'), ctx.obj(annots[i]!)));

	// Bookmarks: One (p1) > [Two (p2), Two by name], Three (GoTo p3) > [Four (p4)].
	const outlines = ctx.register(ctx.obj({ Type: 'Outlines' }));
	const item = (title: string, extra: Record<string, PDFObject>) => {
		const ref = ctx.register(ctx.obj({ Title: S(title) }));
		const dict = ctx.lookup(ref, PDFDict);
		for (const [k, v] of Object.entries(extra)) dict.set(N(k), v);
		return ref;
	};
	const one = item('One', { Dest: fit(0) });
	const two = item('Two', { Dest: fit(1) });
	const twoNamed = item('Two by name', { Dest: S('two') });
	const three = item('Three', { A: ctx.obj({ S: 'GoTo', D: fit(2) }) });
	const four = item('Four', { Dest: fit(3) });
	const link2 = (parent: PDFRef, kids: PDFRef[]) => {
		kids.forEach((kid, i) => {
			const d = ctx.lookup(kid, PDFDict);
			d.set(N('Parent'), parent);
			if (i) d.set(N('Prev'), kids[i - 1]!);
			if (i < kids.length - 1) d.set(N('Next'), kids[i + 1]!);
		});
		const p = ctx.lookup(parent, PDFDict);
		p.set(N('First'), kids[0]!);
		p.set(N('Last'), kids.at(-1)!);
	};
	link2(outlines, [one, three]);
	link2(one, [two, twoNamed]);
	link2(three, [four]);
	ctx.lookup(one, PDFDict).set(N('Count'), PDFNumber.of(2));
	ctx.lookup(three, PDFDict).set(N('Count'), PDFNumber.of(1));
	ctx.lookup(outlines, PDFDict).set(N('Count'), PDFNumber.of(5));
	doc.catalog.set(N('Outlines'), outlines);

	// Named destinations, in the name tree and the older catalog dictionary.
	doc.catalog.set(N('Names'), ctx.obj({ Dests: { Names: [S('four'), fit(3), S('two'), fit(1)] } }));
	doc.catalog.set(N('Dests'), ctx.obj({ one: fit(0), twoOld: { D: fit(1) } }));
	doc.catalog.set(N('OpenAction'), fit(1));
	doc.catalog.set(N('PageLabels'), ctx.obj({ Nums: [0, { S: 'r' }, 2, { S: 'D' }] }));

	// Structure: Document > P per page, each with its page's content; page 2's P also in the ID tree.
	const root = ctx.register(ctx.obj({ Type: 'StructTreeRoot' }));
	const document = ctx.register(ctx.obj({ Type: 'StructElem', S: 'Document', P: root }));
	const paras = refs.map((ref) =>
		ctx.register(ctx.obj({ Type: 'StructElem', S: 'P', P: document, Pg: ref, K: 0 })),
	);
	ctx.lookup(document, PDFDict).set(N('K'), ctx.obj(paras));
	const rootDict = ctx.lookup(root, PDFDict);
	rootDict.set(N('K'), ctx.obj([document]));
	rootDict.set(N('ParentTree'), ctx.obj({ Nums: paras.flatMap((p, i) => [i, [p]]) }));
	rootDict.set(N('IDTree'), ctx.obj({ Names: [S('p2'), paras[1]!] }));
	pages.forEach((page, i) => page.node.set(N('StructParents'), PDFNumber.of(i)));
	doc.catalog.set(N('StructTreeRoot'), root);
	doc.catalog.set(N('MarkInfo'), ctx.obj({ Marked: true }));

	// An article thread with beads on pages 1, 2 and 3.
	const thread = ctx.register(ctx.obj({ Type: 'Thread', I: { Title: S('Story') } }));
	const beads = [0, 1, 2].map((i) =>
		ctx.register(ctx.obj({ Type: 'Bead', P: refs[i], R: [0, 0, 300, 400] })),
	);
	beads.forEach((bead, i) => {
		const d = ctx.lookup(bead, PDFDict);
		d.set(N('N'), beads[(i + 1) % 3]!);
		d.set(N('V'), beads[(i + 2) % 3]!);
		pages[i]!.node.set(N('B'), ctx.obj([bead]));
	});
	ctx.lookup(beads[0]!, PDFDict).set(N('T'), thread);
	ctx.lookup(thread, PDFDict).set(N('F'), beads[0]!);
	doc.catalog.set(N('Threads'), ctx.obj([thread]));
	return doc.save();
}

/** A plain PDF with a link from its first page to its third and second, a field and a note. */
async function extraPdf(): Promise<Uint8Array> {
	const doc = await createPdf();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const ctx = doc.context;
	const pages = [1, 2, 3].map((n) => {
		const page = doc.addPage([200, 200]);
		page.drawText(`Extra ${n}`, { x: 20, y: 150, size: 16, font });
		return page;
	});
	const refs = pages.map((p) => p.ref);
	const toThird = ctx.register(
		ctx.obj({
			Type: 'Annot',
			Subtype: 'Link',
			Rect: [10, 10, 50, 30],
			Dest: [refs[2]!, N('Fit')],
			P: refs[0],
		}),
	);
	const toSecond = ctx.register(
		ctx.obj({
			Type: 'Annot',
			Subtype: 'Link',
			Rect: [60, 10, 100, 30],
			A: { S: 'GoTo', D: S('second') },
			P: refs[0],
		}),
	);
	const field = ctx.register(
		ctx.obj({
			Type: 'Annot',
			Subtype: 'Widget',
			FT: 'Tx',
			T: S('name'),
			V: S('Bob'),
			Rect: [10, 100, 150, 120],
			P: refs[0],
			F: 4,
		}),
	);
	const note = ctx.register(
		ctx.obj({
			Type: 'Annot',
			Subtype: 'Text',
			Rect: [150, 150, 170, 170],
			Contents: S('Extra note'),
			P: refs[0],
		}),
	);
	const popup = ctx.register(
		ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [100, 100, 190, 190], Parent: note, P: refs[0] }),
	);
	ctx.lookup(note, PDFDict).set(N('Popup'), popup);
	pages[0]!.node.set(N('Annots'), ctx.obj([toThird, toSecond, field, note, popup]));
	doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [field] }));
	doc.catalog.set(N('Names'), ctx.obj({ Dests: { Names: [S('second'), [refs[1]!, N('Fit')]] } }));
	return doc.save();
}

/** Every reference in the file, and the /Type /Page objects that aren't in its page tree. */
async function integrity(bytes: Uint8Array) {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false });
	const ctx = doc.context;
	const inTree = new Set(doc.getPages().map((p) => p.ref.tag));
	const strayPages: string[] = [];
	const missing: string[] = [];
	const visit = (obj: PDFObject | undefined): void => {
		if (obj instanceof PDFRef) {
			if (!ctx.lookup(obj)) missing.push(obj.tag);
		} else if (obj instanceof PDFDict) for (const [, v] of obj.entries()) visit(v);
		else if (obj instanceof PDFArray) obj.asArray().forEach(visit);
		else if (obj instanceof PDFStream) visit(obj.dict);
	};
	for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
		visit(obj);
		const dict = obj instanceof PDFDict ? obj : undefined;
		if (dict?.lookup(N('Type')) === N('Page') && !inTree.has(ref.tag)) strayPages.push(ref.tag);
	}
	return { doc, strayPages, missing };
}

interface OutlineView {
	title: string;
	page: number | null;
	items: OutlineView[];
}

/** What a viewer sees: text per page, bookmarks with target pages, links and fields per page, labels. */
async function viewerView(bytes: Uint8Array) {
	const pages = (await viewPages(bytes)).map((p) => p.text.trim());
	return withPdfJs(bytes, async (doc) => {
		const pageOf = async (dest: unknown): Promise<number | null> => {
			const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : (dest as unknown[] | null);
			if (!explicit) return null;
			const target = explicit[0];
			return typeof target === 'number' ? target : doc.getPageIndex(target as { num: number; gen: number });
		};
		const outline = async (
			items: { title: string; dest: unknown; items: unknown[] }[] | null,
		): Promise<OutlineView[]> =>
			Promise.all(
				(items ?? []).map(async (item) => ({
					title: item.title,
					page: await pageOf(item.dest),
					items: await outline(item.items as never),
				})),
			);
		const links: (number | string | null)[][] = [];
		const widgets: string[][] = [];
		const notes: string[][] = [];
		for (let n = 1; n <= doc.numPages; n++) {
			const annots = await (await doc.getPage(n)).getAnnotations();
			links.push(
				await Promise.all(
					annots
						.filter((a) => a.subtype === 'Link')
						.map(async (a) => (a.url ? (a.url as string) : await pageOf(a.dest))),
				),
			);
			widgets.push(annots.filter((a) => a.subtype === 'Widget').map((a) => `${a.fieldName}=${a.fieldValue}`));
			notes.push(annots.filter((a) => a.subtype === 'Text').map((a) => a.contentsObj?.str ?? ''));
		}
		// pdf.js returns a Map here, whatever its types say.
		const fields = ((await doc.getFieldObjects()) ?? new Map()) as unknown as Map<string, { page: number }[]>;
		return {
			pages,
			outline: await outline((await doc.getOutline()) as never),
			links,
			widgets,
			notes,
			fields: Object.fromEntries(
				[...fields].map(([k, list]) => [
					k,
					list
						.map((f) => f.page)
						// The field itself is listed with page -1, then each widget with its page.
						.filter((page) => page >= 0)
						.sort((a, b) => a - b),
				]),
			),
			labels: await doc.getPageLabels(),
			title: ((await doc.getMetadata()).info as { Title?: string }).Title,
		};
	});
}

describe('page list', () => {
	const items = order([0, 1, 2, 3, 4]);
	const ids = (list: PageItem[]) => list.map((item) => item.id);

	it('moves selected blocks one place, stopping at the edges', () => {
		expect(ids(moveSelected(items, new Set([2, 3]), -1))).toEqual([2, 3, 1, 4, 5]);
		expect(ids(moveSelected(items, new Set([1, 3]), -1))).toEqual([1, 3, 2, 4, 5]);
		expect(ids(moveSelected(items, new Set([1, 5]), 1))).toEqual([2, 1, 3, 4, 5]);
		expect(ids(moveSelected(items, new Set([4, 5]), 1))).toEqual([1, 2, 3, 4, 5]);
	});

	it('drops pages at an insertion point, keeping their order', () => {
		expect(ids(moveTo(items, new Set([1, 4]), 3))).toEqual([2, 3, 1, 4, 5]);
		expect(ids(moveTo(items, new Set([5]), 0))).toEqual([5, 1, 2, 3, 4]);
		expect(ids(moveTo(items, new Set([1]), 5))).toEqual([2, 3, 4, 5, 1]);
		expect(ids(moveTo(items, new Set([2, 3]), 2))).toEqual([1, 2, 3, 4, 5]);
	});

	it('rotates, deletes, duplicates and inserts', () => {
		expect(rotateItems(items, new Set([2]), -90)[1]!.rotation).toBe(270);
		expect(ids(removeItems(items, new Set([1, 2])))).toEqual([3, 4, 5]);
		const next = counter();
		for (let i = 0; i < 5; i++) next();
		const { items: copied, copies } = duplicateItems(items, new Set([2, 4]), next);
		expect(ids(copied)).toEqual([1, 2, 6, 3, 4, 7, 5]);
		expect(copies).toEqual([6, 7]);
		expect(copied[2]!.source).toEqual({ file: 0, page: 1 });
		const blank = insertBlank(items, 2, { width: 100, height: 200 }, 9);
		expect(blank[2]).toEqual({ id: 9, source: { blank: { width: 100, height: 200 } }, rotation: 0 });
	});

	it('selects ranges either way', () => {
		expect(rangeIds(items, 2, 4)).toEqual([2, 3, 4]);
		expect(rangeIds(items, 4, 2)).toEqual([2, 3, 4]);
		expect(rangeIds(items, 99, 3)).toEqual([3]);
	});

	it('describes the changes', () => {
		expect(isUnchanged(items, 5)).toBe(true);
		expect(describeChanges(items, 5)).toBe('5 pages · no changes yet');
		const changed = rotateItems(removeItems(moveTo(items, new Set([5]), 0), new Set([2])), new Set([3]), 90);
		const more = [
			...changed,
			...itemsFor(1, 2, counter()),
			{ id: 50, source: { file: 0, page: 0 }, rotation: 0 },
		];
		expect(isUnchanged(changed, 5)).toBe(false);
		expect(describeChanges(more, 5)).toBe('7 pages · 1 deleted, 3 added, 1 turned, order changed');
	});
});

describe('organizePdf', () => {
	it('reorders pages in place: bookmarks, links, fields, notes, labels and metadata follow their pages', async () => {
		const input = await richPdf();
		const before = await viewerView(input);
		expect(before.pages).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
		expect(before.labels).toEqual(['i', 'ii', '1', '2']);

		const output = await organizePdf([input], order([3, 1, 0, 2]));
		const after = await viewerView(output);
		expect(after.pages).toEqual(['Page 4', 'Page 2', 'Page 1', 'Page 3']);
		// Page n of the input is now at position at[n].
		const at = [2, 1, 3, 0];
		expect(after.outline).toEqual([
			{
				title: 'One',
				page: at[0],
				items: [
					{ title: 'Two', page: at[1], items: [] },
					{ title: 'Two by name', page: at[1], items: [] },
				],
			},
			{ title: 'Three', page: at[2], items: [{ title: 'Four', page: at[3], items: [] }] },
		]);
		expect(after.links[at[0]!]).toEqual([at[1], at[3], at[1], at[3], 'https://example.com/']);
		expect(after.links[at[1]!]).toEqual([at[0]]);
		expect(after.links[at[3]!]).toEqual([at[2]]);
		expect(after.widgets[at[1]!]).toEqual(['name=Ada', 'shared=Same']);
		expect(after.widgets[at[2]!]).toEqual(['shared=Same']);
		expect(after.fields).toEqual({ name: [at[1]], shared: [at[1], at[2]] });
		expect(after.notes[at[2]!]).toEqual(['Check this']);
		expect(after.labels).toEqual(['2', 'ii', 'i', '1']);
		expect(after.title).toBe('Organise test');

		const { doc, strayPages, missing } = await integrity(output);
		expect(strayPages).toEqual([]);
		expect(missing).toEqual([]);
		// The same page objects, now in a flat tree, and the tags and thread kept.
		const input2 = await PDFDocument.load(input);
		expect(doc.getPages().map((p) => p.ref.tag)).toEqual(
			[3, 1, 0, 2].map((i) => input2.getPages()[i]!.ref.tag),
		);
		expect(doc.catalog.lookup(N('StructTreeRoot'))).toBeInstanceOf(PDFDict);
		expect(doc.catalog.lookup(N('Threads'), PDFArray).size()).toBe(1);
	});

	it('removes everything that pointed at a deleted page, and nothing else', async () => {
		const output = await organizePdf([await richPdf()], order([0, 2, 3]));
		const view = await viewerView(output);
		expect(view.pages).toEqual(['Page 1', 'Page 3', 'Page 4']);
		// "Two" and "Two by name" go; "One" stays without sub-bookmarks.
		expect(view.outline).toEqual([
			{ title: 'One', page: 0, items: [] },
			{ title: 'Three', page: 1, items: [{ title: 'Four', page: 2, items: [] }] },
		]);
		// Links to page 2 (explicit and by name) are removed; the others still work.
		expect(view.links).toEqual([[2, 2, 'https://example.com/'], [], [1]]);
		// "name" only lived on page 2; "shared" keeps its page 3 widget.
		expect(view.fields).toEqual({ shared: [1] });
		expect(view.labels).toEqual(['i', '1', '2']);

		const { doc, strayPages, missing } = await integrity(output);
		expect(strayPages).toEqual([]);
		expect(missing).toEqual([]);
		const cat = doc.catalog;
		expect(cat.get(N('OpenAction'))).toBeUndefined();
		const names = cat.lookup(N('Names'), PDFDict).lookup(N('Dests'), PDFDict).lookup(N('Names'), PDFArray);
		expect(
			names
				.asArray()
				.filter((o) => !(o instanceof PDFArray))
				.map((o) => o.toString()),
		).toEqual(['(four)']);
		expect(cat.lookup(N('Dests'), PDFDict).keys().map(String)).toEqual(['/one']);
		const outlineRoot = cat.lookup(N('Outlines'), PDFDict);
		expect(outlineRoot.lookup(N('Count'), PDFNumber).asNumber()).toBe(3);
		expect(cat.lookup(N('AcroForm'), PDFDict).lookup(N('Fields'), PDFArray).size()).toBe(1);

		// Structure: page 2's paragraph is gone from the tree, the parent tree and the ID tree.
		const root = cat.lookup(N('StructTreeRoot'), PDFDict);
		const docElem = root.lookup(N('K'), PDFArray).lookup(0, PDFDict);
		expect(docElem.lookup(N('K'), PDFArray).size()).toBe(3);
		const nums = root.lookup(N('ParentTree'), PDFDict).lookup(N('Nums'), PDFArray).asArray();
		expect(nums.filter((o) => o instanceof PDFNumber).map((o) => (o as PDFNumber).asNumber())).toEqual([
			0, 2, 3,
		]);
		expect(root.lookup(N('IDTree'), PDFDict).lookup(N('Names'), PDFArray).size()).toBe(0);

		// The thread now runs page 1 → page 3 → page 1.
		const thread = cat.lookup(N('Threads'), PDFArray).lookup(0, PDFDict);
		const first = thread.lookup(N('F'), PDFDict);
		const second = first.lookup(N('N'), PDFDict);
		expect(first.get(N('P'))).toBe(doc.getPages()[0]!.ref);
		expect(second.get(N('P'))).toBe(doc.getPages()[1]!.ref);
		expect(second.get(N('N'))).toBe(thread.get(N('F')));
	});

	it('drops bookmarks to every page but keeps their children when all their targets go', async () => {
		const output = await organizePdf([await richPdf()], order([3]));
		const view = await viewerView(output);
		expect(view.outline).toEqual([{ title: 'Four', page: 0, items: [] }]);
		expect(view.fields).toEqual({});
		const { doc, strayPages, missing } = await integrity(output);
		expect(strayPages).toEqual([]);
		expect(missing).toEqual([]);
		expect(doc.catalog.get(N('Threads'))).toBeUndefined();
		expect(doc.catalog.lookup(N('Outlines'), PDFDict).lookup(N('Count'), PDFNumber).asNumber()).toBe(1);
	});

	it('turns pages on top of their own rotation, including rotation inherited from the page tree', async () => {
		const doc = await createPdf();
		for (const size of [
			[300, 400],
			[300, 400],
		])
			doc.addPage(size as [number, number]);
		doc.getPages()[0]!.node.set(N('Rotate'), PDFNumber.of(90));
		// Page 2 inherits 270 from the tree.
		const tree = doc.catalog.lookup(N('Pages'), PDFDict);
		tree.set(N('Rotate'), PDFNumber.of(270));
		const output = await organizePdf(
			[await doc.save()],
			[
				{ id: 1, source: { file: 0, page: 0 }, rotation: 90 },
				{ id: 2, source: { file: 0, page: 1 }, rotation: 90 },
			],
		);
		const out = await PDFDocument.load(output);
		expect(out.getPages().map((p) => p.getRotation().angle)).toEqual([180, 0]);
		const view = await viewPages(output);
		expect(view.map((p) => [p.width, p.height])).toEqual([
			[300, 400],
			[300, 400],
		]);
	});

	it('duplicates a page with its own copies of links, notes and form widgets', async () => {
		const items = order([0, 1, 1, 2]);
		items[2]!.rotation = 90;
		const output = await organizePdf([await richPdf()], items);
		const view = await viewerView(output);
		expect(view.pages).toEqual(['Page 1', 'Page 2', 'Page 2', 'Page 3']);
		// The copy's widgets are second widgets of the same fields: one value, shown twice.
		expect(view.widgets[1]).toEqual(['name=Ada', 'shared=Same']);
		expect(view.widgets[2]).toEqual(['name=Ada', 'shared=Same']);
		expect(view.fields).toEqual({ name: [1, 2], shared: [1, 2, 3] });
		expect(view.links[2]).toEqual([0]);
		// Bookmarks and links to page 2 lead to its first occurrence; page 4's link (to page 3) to position 3.
		expect(view.outline[0]!.items.map((i) => i.page)).toEqual([1, 1]);
		const { doc, strayPages, missing } = await integrity(output);
		expect(strayPages).toEqual([]);
		expect(missing).toEqual([]);
		const [, a, b] = doc.getPages();
		expect(b!.getRotation().angle).toBe(90);
		// Separate annotation objects whose /P is their own page; the content stream is shared.
		const annotsA = a!.node.lookup(N('Annots'), PDFArray).asArray().map(String);
		const annotsB = b!.node.lookup(N('Annots'), PDFArray).asArray().map(String);
		expect(annotsA.filter((r) => annotsB.includes(r))).toEqual([]);
		for (const ref of b!.node.lookup(N('Annots'), PDFArray).asArray())
			expect(doc.context.lookup(ref, PDFDict).get(N('P'))).toBe(b!.ref);
		expect(String(b!.node.get(N('Contents')))).toBe(String(a!.node.get(N('Contents'))));
		expect(b!.node.get(N('StructParents'))).toBeUndefined();
	});

	it('inserts blank pages of the given size', async () => {
		const output = await organizePdf(
			[await richPdf()],
			[...order([0]), { id: 9, source: { blank: { width: 300, height: 400 } }, rotation: 90 }],
		);
		const view = await viewPages(output);
		expect(view.map((p) => [p.width, p.height, p.text.trim()])).toEqual([
			[300, 400, 'Page 1'],
			[400, 300, ''],
		]);
	});

	it('adds pages from other PDFs without bringing other pages along', async () => {
		const extra = await extraPdf();
		const items: PageItem[] = [
			...order([0, 1]),
			{ id: 10, source: { file: 1, page: 2 }, rotation: 0 },
			{ id: 11, source: { file: 1, page: 0 }, rotation: 0 },
			{ id: 12, source: { file: 1, page: 0 }, rotation: 180 },
		];
		const output = await organizePdf([await richPdf(), extra], items);
		const view = await viewerView(output);
		expect(view.pages).toEqual(['Page 1', 'Page 2', 'Extra 3', 'Extra 1', 'Extra 1']);
		// "Extra 1" links to "Extra 3" (copied, now position 2); its link to "Extra 2" (not copied) is gone.
		expect(view.links[3]).toEqual([2]);
		expect(view.links[4]).toEqual([2]);
		// The added form field is renamed so it doesn't merge with this document's "name".
		expect(view.fields).toEqual({ name: [1], shared: [1], name_2: [3, 4] });
		expect(view.widgets[3]).toEqual(['name_2=Bob']);
		expect(view.notes[3]).toEqual(['Extra note']);
		// Labels: the original pages keep theirs; added pages are numbered by position.
		expect(view.labels).toEqual(['i', 'ii', '3', '4', '5']);
		const { doc, strayPages, missing } = await integrity(output);
		expect(strayPages).toEqual([]);
		expect(missing).toEqual([]);
		expect(doc.getPages()[4]!.getRotation().angle).toBe(180);
		// Pop-ups point at their copied note on the right page.
		const page = doc.getPages()[3]!;
		const annots = page.node
			.lookup(N('Annots'), PDFArray)
			.asArray()
			.map((r) => doc.context.lookup(r, PDFDict));
		const popup = annots.find((a) => a.lookup(N('Subtype')) === N('Popup'))!;
		expect(annots).toContain(popup.lookup(N('Parent')));
		for (const annot of annots) expect(annot.get(N('P'))).toBe(page.ref);
	});

	it('adds pages to a PDF that has no form, creating one for the added fields', async () => {
		const plain = await createPdf();
		plain.addPage([100, 100]);
		const output = await organizePdf(
			[await plain.save(), await extraPdf()],
			[...order([0]), { id: 2, source: { file: 1, page: 0 }, rotation: 0 }],
		);
		const view = await viewerView(output);
		expect(view.fields).toEqual({ name: [1] });
		expect(view.links[1]).toEqual([]);
		const { strayPages, missing } = await integrity(output);
		expect(strayPages).toEqual([]);
		expect(missing).toEqual([]);
	});

	it('refuses an empty page list and pages that do not exist', async () => {
		const input = await richPdf();
		await expect(organizePdf([input], [])).rejects.toThrow('Keep at least one page.');
		await expect(organizePdf([input], order([7]))).rejects.toThrow("Page 8 doesn't exist.");
		await expect(organizePdf([new Uint8Array([1, 2, 3])], order([0]))).rejects.toThrow(
			"doesn't look like a valid PDF",
		);
	});
});
