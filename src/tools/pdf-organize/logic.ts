/**
 * Organise PDF pages: reorder, rotate, delete, duplicate, insert blank pages
 * and add pages from other PDFs. The original document is edited in place —
 * its page tree is rebuilt and pages are turned with /Rotate — so links,
 * comments, form fields, bookmarks, tags and metadata survive. Whatever
 * pointed at a deleted page (bookmarks, links, named destinations, form
 * widgets, structure tags, article beads) is removed with it. Pure: works on
 * bytes, no DOM.
 */
import {
	PDFArray,
	PDFDict,
	PDFHexString,
	PDFName,
	PDFNull,
	PDFNumber,
	PDFObjectCopier,
	PDFRef,
	PDFStream,
	PDFString,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
} from 'pdf-lib';
import { loadPdf, pages, pruneUnreachable } from '~/lib/pdf';

const name = (value: string) => PDFName.of(value);

// ----- The page list (what the page shows) -----

export interface PageSize {
	/** Points, as displayed. */
	width: number;
	height: number;
}

export type PageSource = { file: number; page: number } | { blank: PageSize };

export interface PageItem {
	/** Stable id, for selection and the page's thumbnail. */
	id: number;
	/** A page of one of the files (0 is the document being edited), or a new blank page. */
	source: PageSource;
	/** Clockwise turn added to the page's own rotation: 0, 90, 180 or 270. */
	rotation: number;
}

export const quarter = (angle: number) => (((Math.round(angle / 90) * 90) % 360) + 360) % 360;

/** One item per page of a file. */
export function itemsFor(file: number, count: number, nextId: () => number): PageItem[] {
	return Array.from({ length: count }, (_, page) => ({ id: nextId(), source: { file, page }, rotation: 0 }));
}

/**
 * Move the selected pages one place earlier (-1) or later (+1). Each run of
 * selected pages moves as a block; a block already at the edge stays put.
 */
export function moveSelected(items: PageItem[], selected: Set<number>, direction: -1 | 1): PageItem[] {
	const out = [...items];
	const order = direction < 0 ? out.keys() : [...out.keys()].reverse();
	for (const i of order) {
		const j = i - direction;
		if (j < 0 || j >= out.length) continue;
		// Swap a selected page with an unselected neighbour on the side it moves to.
		if (selected.has(out[j]!.id) && !selected.has(out[i]!.id)) [out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

/**
 * Move the pages with the given ids so they start at `index` (an insertion
 * point in the current list, 0 to items.length), keeping their order.
 */
export function moveTo(items: PageItem[], ids: Set<number>, index: number): PageItem[] {
	const moving = items.filter((item) => ids.has(item.id));
	if (!moving.length) return items;
	const before = items.slice(0, index).filter((item) => !ids.has(item.id));
	const after = items.slice(index).filter((item) => !ids.has(item.id));
	return [...before, ...moving, ...after];
}

export function rotateItems(items: PageItem[], ids: Set<number>, by: number): PageItem[] {
	return items.map((item) => (ids.has(item.id) ? { ...item, rotation: quarter(item.rotation + by) } : item));
}

export function removeItems(items: PageItem[], ids: Set<number>): PageItem[] {
	return items.filter((item) => !ids.has(item.id));
}

/** Copy each selected page, putting the copy right after the original. Returns the copies' ids too. */
export function duplicateItems(
	items: PageItem[],
	ids: Set<number>,
	nextId: () => number,
): { items: PageItem[]; copies: number[] } {
	const out: PageItem[] = [];
	const copies: number[] = [];
	for (const item of items) {
		out.push(item);
		if (!ids.has(item.id)) continue;
		const copy = { ...item, id: nextId() };
		out.push(copy);
		copies.push(copy.id);
	}
	return { items: out, copies };
}

/** Insert a blank page at `index`. */
export function insertBlank(items: PageItem[], index: number, size: PageSize, id: number): PageItem[] {
	const out = [...items];
	out.splice(Math.max(0, Math.min(index, out.length)), 0, { id, source: { blank: size }, rotation: 0 });
	return out;
}

/** The ids from `anchor` to `id` inclusive, in list order (for Shift-click). */
export function rangeIds(items: PageItem[], anchor: number, id: number): number[] {
	const a = items.findIndex((item) => item.id === anchor);
	const b = items.findIndex((item) => item.id === id);
	if (a < 0 || b < 0) return [id];
	const [from, to] = a <= b ? [a, b] : [b, a];
	return items.slice(from, to + 1).map((item) => item.id);
}

/** Whether the list leaves the original document exactly as it was. */
export function isUnchanged(items: PageItem[], originalCount: number): boolean {
	return (
		items.length === originalCount &&
		items.every(
			(item, i) =>
				'file' in item.source && item.source.file === 0 && item.source.page === i && !item.rotation,
		)
	);
}

/** e.g. "9 pages · 2 deleted, 1 added, 3 turned, order changed". */
export function describeChanges(items: PageItem[], originalCount: number): string {
	const kept = new Set<number>();
	let added = 0;
	let turned = 0;
	let moved = false;
	let last = -1;
	for (const item of items) {
		if (item.rotation) turned++;
		if ('blank' in item.source || item.source.file !== 0 || kept.has(item.source.page)) {
			added++;
			continue;
		}
		kept.add(item.source.page);
		if (item.source.page < last) moved = true;
		last = item.source.page;
	}
	const deleted = originalCount - kept.size;
	const parts: string[] = [];
	if (deleted) parts.push(`${deleted} deleted`);
	if (added) parts.push(`${added} added`);
	if (turned) parts.push(`${turned} turned`);
	if (moved) parts.push('order changed');
	const total = pages(items.length);
	return parts.length ? `${total} · ${parts.join(', ')}` : `${total} · no changes yet`;
}

// ----- Saving -----

const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;

/** Copy attributes a page inherits from the page tree onto the page itself. */
function pushDownInherited(page: PDFDict): void {
	for (const key of INHERITABLE) {
		if (page.has(name(key))) continue;
		let node = page.lookup(name('Parent'));
		const seen = new Set<PDFObject>();
		while (node instanceof PDFDict && !seen.has(node)) {
			seen.add(node);
			const value = node.get(name(key));
			if (value !== undefined) {
				page.set(name(key), value);
				break;
			}
			node = node.lookup(name('Parent'));
		}
	}
}

function lookup(context: PDFContext, obj: PDFObject | undefined): PDFObject | undefined {
	return obj instanceof PDFRef ? context.lookup(obj) : obj;
}

function arrayOf(context: PDFContext, obj: PDFObject | undefined): PDFObject[] {
	const value = lookup(context, obj);
	return value instanceof PDFArray ? value.asArray() : value === undefined ? [] : [obj!];
}

function rotationOf(context: PDFContext, page: PDFDict): number {
	const value = lookup(context, page.get(name('Rotate')));
	return value instanceof PDFNumber ? quarter(value.asNumber()) : 0;
}

function setRotation(page: PDFDict, angle: number): void {
	const turned = quarter(angle);
	if (turned) page.set(name('Rotate'), PDFNumber.of(turned));
	else page.delete(name('Rotate'));
}

/** Text of a name, string or hex string (named destinations use all three). */
function textOf(obj: PDFObject | undefined): string | undefined {
	if (obj instanceof PDFName) return obj.decodeText();
	if (obj instanceof PDFString || obj instanceof PDFHexString) return obj.decodeText();
	return undefined;
}

// ----- Name and number trees -----

/** Visit every leaf array of a name or number tree (/Names or /Nums), letting `edit` replace it. */
function editTree(
	context: PDFContext,
	root: PDFObject | undefined,
	key: 'Names' | 'Nums',
	edit: (pairs: PDFObject[]) => PDFObject[],
	depth = 0,
): void {
	const node = lookup(context, root);
	if (!(node instanceof PDFDict) || depth > 32) return;
	const leaf = node.lookup(name(key));
	if (leaf instanceof PDFArray) node.set(name(key), context.obj(edit(leaf.asArray())));
	for (const kid of arrayOf(context, node.get(name('Kids')))) editTree(context, kid, key, edit, depth + 1);
}

/** Every key → value pair of a name or number tree. */
function treeEntries(
	context: PDFContext,
	root: PDFObject | undefined,
	key: 'Names' | 'Nums',
): [PDFObject, PDFObject][] {
	const out: [PDFObject, PDFObject][] = [];
	editTree(context, root, key, (pairs) => {
		for (let i = 0; i + 1 < pairs.length; i += 2) out.push([pairs[i]!, pairs[i + 1]!]);
		return pairs;
	});
	return out;
}

// ----- Destinations -----

/** The page a destination points at (explicit arrays, or dictionaries with /D). */
function destinationPage(context: PDFContext, dest: PDFObject | undefined, depth = 0): PDFObject | undefined {
	const value = lookup(context, dest);
	if (value instanceof PDFArray) return value.get(0);
	if (value instanceof PDFDict && depth < 4) return destinationPage(context, value.get(name('D')), depth + 1);
	return undefined;
}

interface DeadEnds {
	/** Page refs (tags) that are gone. */
	pages: Set<string>;
	/** Named destinations that pointed at them. */
	names: Set<string>;
}

function pointsAtDeleted(context: PDFContext, dest: PDFObject | undefined, dead: DeadEnds): boolean {
	const value = lookup(context, dest);
	const named = textOf(value);
	if (named !== undefined) return dead.names.has(named);
	const page = destinationPage(context, value);
	return page instanceof PDFRef && dead.pages.has(page.tag);
}

/** A go-to action (or a chain of them) that leads to a deleted page. */
function actionToDeleted(context: PDFContext, action: PDFObject | undefined, dead: DeadEnds): boolean {
	const value = lookup(context, action);
	if (!(value instanceof PDFDict)) return false;
	return value.lookup(name('S')) === name('GoTo') && pointsAtDeleted(context, value.get(name('D')), dead);
}

/** Remove named destinations that point at deleted pages, noting their names. */
function pruneNamedDestinations(doc: PDFDocument, dead: DeadEnds): void {
	const { context, catalog } = doc;
	const dests = catalog.lookup(name('Dests'));
	if (dests instanceof PDFDict)
		for (const [key, value] of dests.entries())
			if (pointsAtDeleted(context, value, dead)) {
				dead.names.add(key.decodeText());
				dests.delete(key);
			}
	const names = catalog.lookup(name('Names'));
	if (!(names instanceof PDFDict)) return;
	editTree(context, names.get(name('Dests')), 'Names', (pairs) => {
		const kept: PDFObject[] = [];
		for (let i = 0; i + 1 < pairs.length; i += 2) {
			if (pointsAtDeleted(context, pairs[i + 1], dead)) dead.names.add(textOf(pairs[i]) ?? '');
			else kept.push(pairs[i]!, pairs[i + 1]!);
		}
		return kept;
	});
}

// ----- Bookmarks -----

interface OutlineNode {
	ref: PDFRef;
	dict: PDFDict;
	children: OutlineNode[];
}

function readOutline(context: PDFContext, first: PDFObject | undefined, seen: Set<string>): OutlineNode[] {
	const out: OutlineNode[] = [];
	let ref = first;
	while (ref instanceof PDFRef && !seen.has(ref.tag)) {
		seen.add(ref.tag);
		const dict = context.lookup(ref);
		if (!(dict instanceof PDFDict)) break;
		out.push({ ref, dict, children: readOutline(context, dict.get(name('First')), seen) });
		ref = dict.get(name('Next'));
	}
	return out;
}

const isOpen = (node: OutlineNode) => {
	const count = node.dict.lookup(name('Count'));
	return count instanceof PDFNumber && count.asNumber() > 0;
};

/** Items shown under a node when it is open. */
function visibleBelow(nodes: OutlineNode[]): number {
	return nodes.reduce((sum, node) => sum + 1 + (isOpen(node) ? visibleBelow(node.children) : 0), 0);
}

/** Link `nodes` under `parent`, setting /First, /Last, /Prev, /Next, /Parent and /Count. */
function writeOutline(parentRef: PDFRef, parent: PDFDict, nodes: OutlineNode[], isRoot: boolean): void {
	nodes.forEach((node, i) => {
		const { dict } = node;
		dict.set(name('Parent'), parentRef);
		if (i > 0) dict.set(name('Prev'), nodes[i - 1]!.ref);
		else dict.delete(name('Prev'));
		if (i < nodes.length - 1) dict.set(name('Next'), nodes[i + 1]!.ref);
		else dict.delete(name('Next'));
		const open = isOpen(node);
		writeOutline(node.ref, dict, node.children, false);
		if (!node.children.length) dict.delete(name('Count'));
		else dict.set(name('Count'), PDFNumber.of((open ? 1 : -1) * visibleBelow(node.children)));
	});
	if (nodes.length) {
		parent.set(name('First'), nodes[0]!.ref);
		parent.set(name('Last'), nodes.at(-1)!.ref);
	} else {
		parent.delete(name('First'));
		parent.delete(name('Last'));
	}
	if (isRoot) parent.set(name('Count'), PDFNumber.of(visibleBelow(nodes)));
}

/** Drop bookmarks that lead to deleted pages; their sub-bookmarks take their place. Returns how many went. */
function pruneOutlines(doc: PDFDocument, dead: DeadEnds): number {
	const { context, catalog } = doc;
	const rootRef = catalog.get(name('Outlines'));
	const root = lookup(context, rootRef);
	if (!(rootRef instanceof PDFRef) || !(root instanceof PDFDict)) return 0;
	let dropped = 0;
	const filter = (nodes: OutlineNode[]): OutlineNode[] =>
		nodes.flatMap((node) => {
			node.children = filter(node.children);
			const { dict } = node;
			if (
				pointsAtDeleted(context, dict.get(name('Dest')), dead) ||
				actionToDeleted(context, dict.get(name('A')), dead)
			) {
				dropped++;
				return node.children;
			}
			return [node];
		});
	const nodes = filter(readOutline(context, root.get(name('First')), new Set()));
	if (!dropped) return 0;
	if (nodes.length) writeOutline(rootRef, root, nodes, true);
	else catalog.delete(name('Outlines'));
	return dropped;
}

// ----- Form fields -----

/** Remove widgets that were on deleted pages, and fields left with none. */
function pruneFields(doc: PDFDocument, deadAnnots: Set<string>): void {
	const { context, catalog } = doc;
	const form = catalog.lookup(name('AcroForm'));
	if (!(form instanceof PDFDict)) return;
	const removed = new Set<string>();
	const prune = (list: PDFObject[], depth: number): PDFObject[] =>
		list.filter((item) => {
			if (!(item instanceof PDFRef)) return true;
			if (deadAnnots.has(item.tag)) {
				removed.add(item.tag);
				return false;
			}
			const field = context.lookup(item);
			if (!(field instanceof PDFDict) || depth > 32) return true;
			const kids = field.lookup(name('Kids'));
			if (!(kids instanceof PDFArray) || !kids.size()) return true;
			const left = prune(kids.asArray(), depth + 1);
			if (!left.length) {
				removed.add(item.tag);
				return false;
			}
			field.set(name('Kids'), context.obj(left));
			return true;
		});
	const fields = form.lookup(name('Fields'));
	if (fields instanceof PDFArray) form.set(name('Fields'), context.obj(prune(fields.asArray(), 0)));
	const order = form.lookup(name('CO'));
	if (order instanceof PDFArray)
		form.set(
			name('CO'),
			context.obj(order.asArray().filter((r) => !(r instanceof PDFRef && removed.has(r.tag)))),
		);
}

// ----- Structure tags -----

/** Remove tagged content that was on deleted pages from the structure tree. */
function pruneStructure(
	doc: PDFDocument,
	dead: DeadEnds,
	deadAnnots: Set<string>,
	parentKeys: Set<number>,
): void {
	const { context, catalog } = doc;
	const root = catalog.lookup(name('StructTreeRoot'));
	if (!(root instanceof PDFDict)) return;
	const isDead = (page: PDFObject | undefined) => page instanceof PDFRef && dead.pages.has(page.tag);
	const removedElements = new Set<string>();
	const seen = new Set<PDFObject>();

	/** Whether a kid still has content, rewriting element kids as it goes. */
	const keepKid = (kid: PDFObject, page: PDFObject | undefined, depth: number): boolean => {
		if (kid instanceof PDFNumber) return !isDead(page);
		const value = lookup(context, kid);
		if (!(value instanceof PDFDict) || depth > 256) return true;
		const type = value.lookup(name('Type'));
		if (type === name('MCR')) return !isDead(value.get(name('Pg')) ?? page);
		if (type === name('OBJR')) {
			const obj = value.get(name('Obj'));
			if (obj instanceof PDFRef && (deadAnnots.has(obj.tag) || dead.pages.has(obj.tag))) return false;
			return !isDead(value.get(name('Pg')) ?? page);
		}
		if (seen.has(value)) return true;
		seen.add(value);
		const ownPage = value.get(name('Pg'));
		const pageHere = ownPage ?? page;
		const raw = value.get(name('K'));
		if (raw === undefined) return true;
		const kids =
			lookup(context, raw) instanceof PDFArray ? (lookup(context, raw) as PDFArray).asArray() : [raw];
		const left = kids.filter((k) => keepKid(k, pageHere, depth + 1));
		if (left.length === kids.length) return true;
		if (!left.length) {
			if (kid instanceof PDFRef) removedElements.add(kid.tag);
			return false;
		}
		value.set(name('K'), context.obj(left));
		if (isDead(ownPage)) value.delete(name('Pg'));
		return true;
	};

	const raw = root.get(name('K'));
	if (raw !== undefined) {
		const kids =
			lookup(context, raw) instanceof PDFArray ? (lookup(context, raw) as PDFArray).asArray() : [raw];
		const left = kids.filter((k) => keepKid(k, undefined, 0));
		if (left.length !== kids.length) root.set(name('K'), context.obj(left));
	}
	editTree(context, root.get(name('ParentTree')), 'Nums', (pairs) => {
		const kept: PDFObject[] = [];
		for (let i = 0; i + 1 < pairs.length; i += 2) {
			const key = pairs[i];
			if (key instanceof PDFNumber && parentKeys.has(key.asNumber())) continue;
			kept.push(pairs[i]!, pairs[i + 1]!);
		}
		return kept;
	});
	editTree(context, root.get(name('IDTree')), 'Names', (pairs) => {
		const kept: PDFObject[] = [];
		for (let i = 0; i + 1 < pairs.length; i += 2) {
			const value = pairs[i + 1];
			if (value instanceof PDFRef && removedElements.has(value.tag)) continue;
			kept.push(pairs[i]!, pairs[i + 1]!);
		}
		return kept;
	});
}

// ----- Article threads -----

function pruneThreads(doc: PDFDocument, dead: DeadEnds): void {
	const { context, catalog } = doc;
	const threads = catalog.lookup(name('Threads'));
	if (!(threads instanceof PDFArray)) return;
	const keptThreads = threads.asArray().filter((threadRef) => {
		const thread = lookup(context, threadRef);
		if (!(thread instanceof PDFDict)) return false;
		const beads: [PDFRef, PDFDict][] = [];
		let ref = thread.get(name('F'));
		const seen = new Set<string>();
		while (ref instanceof PDFRef && !seen.has(ref.tag)) {
			seen.add(ref.tag);
			const bead = context.lookup(ref);
			if (!(bead instanceof PDFDict)) break;
			beads.push([ref, bead]);
			ref = bead.get(name('N'));
		}
		const left = beads.filter(([, bead]) => {
			const page = bead.get(name('P'));
			return !(page instanceof PDFRef && dead.pages.has(page.tag));
		});
		if (left.length === beads.length) return true;
		if (!left.length) return false;
		left.forEach(([, bead], i) => {
			bead.set(name('N'), left[(i + 1) % left.length]![0]);
			bead.set(name('V'), left[(i - 1 + left.length) % left.length]![0]);
			bead.delete(name('T'));
		});
		left[0]![1].set(name('T'), threadRef as PDFRef);
		thread.set(name('F'), left[0]![0]);
		return true;
	});
	if (keptThreads.length) catalog.set(name('Threads'), context.obj(keptThreads));
	else catalog.delete(name('Threads'));
}

// ----- Anything left -----

/**
 * Remove every remaining reference to a deleted page reachable from `roots`
 * (dictionary entries go; array items become null), so nothing keeps a
 * deleted page alive in the file.
 */
function dropReferences(context: PDFContext, deleted: Set<string>, roots: PDFObject[]): void {
	const seen = new Set<PDFObject>();
	const stack = [...roots];
	const isDeleted = (obj: PDFObject | undefined) => obj instanceof PDFRef && deleted.has(obj.tag);
	while (stack.length) {
		let obj = stack.pop()!;
		if (obj instanceof PDFRef) {
			if (deleted.has(obj.tag)) continue;
			obj = context.lookup(obj) as PDFObject;
		}
		if (!obj || seen.has(obj)) continue;
		seen.add(obj);
		if (obj instanceof PDFStream) obj = obj.dict;
		if (obj instanceof PDFDict) {
			for (const [key, value] of obj.entries()) {
				if (isDeleted(value)) obj.delete(key);
				else stack.push(value);
			}
		} else if (obj instanceof PDFArray) {
			for (let i = 0; i < obj.size(); i++) {
				const value = obj.get(i);
				if (isDeleted(value)) obj.set(i, PDFNull);
				else stack.push(value);
			}
		}
	}
}

/** The annotations of the given pages. */
function annotationsOf(context: PDFContext, pageRefs: PDFRef[]): PDFRef[] {
	return pageRefs.flatMap((ref) => {
		const page = context.lookup(ref);
		if (!(page instanceof PDFDict)) return [];
		return arrayOf(context, page.get(name('Annots'))).filter(
			(annot): annot is PDFRef => annot instanceof PDFRef,
		);
	});
}

/** StructParents / StructParent keys of deleted pages and their annotations. */
function parentTreeKeys(
	context: PDFContext,
	refs: PDFRef[],
	key: 'StructParents' | 'StructParent',
): number[] {
	return refs.flatMap((ref) => {
		const dict = context.lookup(ref);
		const value = dict instanceof PDFDict ? lookup(context, dict.get(name(key))) : undefined;
		return value instanceof PDFNumber ? [value.asNumber()] : [];
	});
}

/**
 * Make sure nothing in `doc` leads to the pages in `deleted` (refs no longer in
 * its page tree): bookmarks, links, named destinations, the opening view, form
 * widgets, structure tags, article beads — and, as a last resort, any other
 * reference reachable from `roots`.
 */
export function detachPages(
	doc: PDFDocument,
	deletedRefs: PDFRef[],
	keptRefs: PDFRef[],
	roots: PDFObject[],
): void {
	if (!deletedRefs.length) return;
	const { context, catalog } = doc;
	const dead: DeadEnds = { pages: new Set(deletedRefs.map((r) => r.tag)), names: new Set() };
	const annots = annotationsOf(context, deletedRefs);
	const deadAnnots = new Set(annots.map((r) => r.tag));
	const keys = new Set([
		...parentTreeKeys(context, deletedRefs, 'StructParents'),
		...parentTreeKeys(context, annots, 'StructParent'),
	]);

	pruneNamedDestinations(doc, dead);
	pruneOutlines(doc, dead);
	const open = catalog.get(name('OpenAction'));
	if (pointsAtDeleted(context, open, dead) || actionToDeleted(context, open, dead))
		catalog.delete(name('OpenAction'));

	// Links that lead to deleted pages go; other annotations lose actions and replies that do.
	for (const pageRef of keptRefs) {
		const page = context.lookup(pageRef);
		if (!(page instanceof PDFDict)) continue;
		const annots = arrayOf(context, page.get(name('Annots')));
		if (!annots.length) continue;
		const left = annots.filter((item) => {
			const annot = lookup(context, item);
			if (!(annot instanceof PDFDict)) return true;
			const toDeleted =
				pointsAtDeleted(context, annot.get(name('Dest')), dead) ||
				actionToDeleted(context, annot.get(name('A')), dead);
			if (toDeleted && annot.lookup(name('Subtype')) === name('Link')) return false;
			if (toDeleted) {
				annot.delete(name('Dest'));
				annot.delete(name('A'));
			}
			for (const key of ['IRT', 'Popup']) {
				const target = annot.get(name(key));
				if (target instanceof PDFRef && deadAnnots.has(target.tag)) annot.delete(name(key));
			}
			return true;
		});
		if (left.length !== annots.length) page.set(name('Annots'), context.obj(left));
	}

	pruneFields(doc, deadAnnots);
	pruneStructure(doc, dead, deadAnnots, keys);
	pruneThreads(doc, dead);
	dropReferences(context, dead.pages, roots);
}

// ----- Building the new document -----

const FIELD_KEYS = [
	'FT',
	'T',
	'TU',
	'TM',
	'Ff',
	'V',
	'DV',
	'Opt',
	'TI',
	'I',
	'MaxLen',
	'Lock',
	'SV',
	'DA',
	'Q',
	'DS',
	'RV',
	'AA',
];
/** Keys that belong only to the field once it is split from its widget. */
const FIELD_ONLY = ['FT', 'T', 'TU', 'TM', 'Ff', 'V', 'DV', 'Opt', 'TI', 'I', 'MaxLen', 'Lock', 'SV'];

/** Replace `from` with `to` in an array of refs. */
function replaceIn(context: PDFContext, holder: PDFDict, key: string, from: PDFRef, to: PDFRef): void {
	const list = holder.lookup(name(key));
	if (!(list instanceof PDFArray)) return;
	holder.set(
		name(key),
		context.obj(list.asArray().map((item) => (item instanceof PDFRef && item.tag === from.tag ? to : item))),
	);
}

/** Make a copied widget a second widget of the same form field, so both show and edit one value. */
function shareField(
	doc: PDFDocument,
	widgetRef: PDFRef,
	widget: PDFDict,
	copyRef: PDFRef,
	copy: PDFDict,
): void {
	const { context, catalog } = doc;
	if (!widget.has(name('T'))) {
		// A separate widget: its field just gets another kid.
		const parent = widget.lookup(name('Parent'));
		if (parent instanceof PDFDict) {
			const kids = parent.lookup(name('Kids'));
			parent.set(name('Kids'), context.obj([...(kids instanceof PDFArray ? kids.asArray() : []), copyRef]));
		}
		return;
	}
	// The field and its widget are one dictionary: split it into a field with two widgets.
	const field = context.obj({}) as PDFDict;
	for (const key of FIELD_KEYS) {
		const value = widget.get(name(key));
		if (value !== undefined) field.set(name(key), value);
	}
	const parentRef = widget.get(name('Parent'));
	const fieldRef = context.register(field);
	if (parentRef instanceof PDFRef) {
		field.set(name('Parent'), parentRef);
		const parent = context.lookup(parentRef);
		if (parent instanceof PDFDict) replaceIn(context, parent, 'Kids', widgetRef, fieldRef);
	} else {
		const form = catalog.lookup(name('AcroForm'));
		if (form instanceof PDFDict) replaceIn(context, form, 'Fields', widgetRef, fieldRef);
	}
	const form = catalog.lookup(name('AcroForm'));
	if (form instanceof PDFDict) replaceIn(context, form, 'CO', widgetRef, fieldRef);
	field.set(name('Kids'), context.obj([widgetRef, copyRef]));
	for (const dict of [widget, copy]) {
		for (const key of FIELD_ONLY) dict.delete(name(key));
		dict.set(name('Parent'), fieldRef);
	}
}

/** A new page object showing the same content as `baseRef`, with its own copies of the annotations. */
function duplicatePage(doc: PDFDocument, baseRef: PDFRef): PDFRef {
	const { context } = doc;
	const base = context.lookup(baseRef, PDFDict);
	const copy = base.clone(context);
	// Tags, article beads and thumbnails belong to the original page.
	for (const key of ['StructParents', 'B', 'Thumb']) copy.delete(name(key));
	const copyRef = context.register(copy);
	const annots = arrayOf(context, base.get(name('Annots')));
	if (annots.length) {
		const map = new Map<string, PDFRef>();
		const made: [PDFRef, PDFDict, PDFDict][] = [];
		const list = annots.map((item) => {
			const annot = lookup(context, item);
			if (!(annot instanceof PDFDict)) return item;
			const clone = annot.clone(context);
			clone.set(name('P'), copyRef);
			clone.delete(name('StructParent'));
			const ref = context.register(clone);
			if (item instanceof PDFRef) {
				map.set(item.tag, ref);
				made.push([item, annot, clone]);
			}
			return ref;
		});
		for (const [originalRef, annot, clone] of made) {
			const widget = annot.lookup(name('Subtype')) === name('Widget');
			// Pop-ups and replies point at annotations on the same page: point them at the copies.
			for (const key of widget ? ['Popup', 'IRT'] : ['Popup', 'IRT', 'Parent']) {
				const target = clone.get(name(key));
				const mapped = target instanceof PDFRef ? map.get(target.tag) : undefined;
				if (mapped) clone.set(name(key), mapped);
			}
			if (widget) shareField(doc, originalRef, annot, map.get(originalRef.tag)!, clone);
		}
		copy.set(name('Annots'), context.obj(list));
	}
	return copyRef;
}

function blankPage(doc: PDFDocument, size: PageSize): PDFRef {
	const { context } = doc;
	const width = Math.round(size.width * 100) / 100;
	const height = Math.round(size.height * 100) / 100;
	if (!(width > 0 && height > 0)) throw new Error('A blank page needs a size.');
	return context.register(context.obj({ Type: 'Page', MediaBox: [0, 0, width, height], Resources: {} }));
}

/** Resolve named destinations on the given pages' links to explicit ones (names don't travel between files). */
function resolveNamedLinks(doc: PDFDocument, pageRefs: PDFRef[]): void {
	const { context, catalog } = doc;
	const named = new Map<string, PDFObject>();
	const dests = catalog.lookup(name('Dests'));
	if (dests instanceof PDFDict)
		for (const [key, value] of dests.entries()) named.set(key.decodeText(), value);
	const names = catalog.lookup(name('Names'));
	if (names instanceof PDFDict)
		for (const [key, value] of treeEntries(context, names.get(name('Dests')), 'Names')) {
			const text = textOf(key);
			if (text !== undefined) named.set(text, value);
		}
	const explicit = (dest: PDFObject | undefined): PDFObject | undefined => {
		const text = textOf(lookup(context, dest));
		if (text === undefined) return undefined;
		const target = lookup(context, named.get(text));
		if (target instanceof PDFArray) return target;
		if (target instanceof PDFDict) return target.get(name('D'));
		return PDFNull;
	};
	for (const pageRef of pageRefs) {
		const page = context.lookup(pageRef);
		if (!(page instanceof PDFDict)) continue;
		for (const item of arrayOf(context, page.get(name('Annots')))) {
			const annot = lookup(context, item);
			if (!(annot instanceof PDFDict)) continue;
			const dest = explicit(annot.get(name('Dest')));
			if (dest) annot.set(name('Dest'), dest);
			const action = annot.lookup(name('A'));
			if (action instanceof PDFDict && action.lookup(name('S')) === name('GoTo')) {
				const d = explicit(action.get(name('D')));
				if (d) action.set(name('D'), d);
			}
		}
	}
}

/** Unique names for form fields copied in, so they don't merge with fields that are already there. */
function registerFields(
	doc: PDFDocument,
	source: PDFDocument,
	copier: PDFObjectCopier,
	pageRefs: PDFRef[],
): void {
	const { context, catalog } = doc;
	const roots: PDFRef[] = [];
	const seen = new Set<string>();
	for (const pageRef of pageRefs) {
		const page = context.lookup(pageRef);
		if (!(page instanceof PDFDict)) continue;
		for (const item of arrayOf(context, page.get(name('Annots')))) {
			const annot = lookup(context, item);
			if (!(annot instanceof PDFDict) || annot.lookup(name('Subtype')) !== name('Widget')) continue;
			let ref: PDFObject | undefined = item;
			let node: PDFObject | undefined = annot;
			for (let depth = 0; depth < 32; depth++) {
				const parent: PDFObject | undefined = node instanceof PDFDict ? node.get(name('Parent')) : undefined;
				if (!(parent instanceof PDFRef)) break;
				ref = parent;
				node = context.lookup(parent);
			}
			// Widgets with no field at all stay plain annotations.
			if (
				ref instanceof PDFRef &&
				node instanceof PDFDict &&
				(node.has(name('T')) || node.has(name('FT'))) &&
				!seen.has(ref.tag)
			) {
				seen.add(ref.tag);
				roots.push(ref);
			}
		}
	}
	if (!roots.length) return;
	const sourceForm = source.catalog.lookup(name('AcroForm'));
	let form = catalog.lookup(name('AcroForm'));
	if (!(form instanceof PDFDict)) {
		form = context.obj({ Fields: [] }) as PDFDict;
		if (sourceForm instanceof PDFDict)
			for (const key of ['DA', 'DR', 'Q', 'NeedAppearances']) {
				const value = sourceForm.get(name(key));
				if (value !== undefined) (form as PDFDict).set(name(key), copier.copy(value));
			}
		catalog.set(name('AcroForm'), context.register(form));
	} else if (sourceForm instanceof PDFDict) {
		// Fonts the copied fields name in their text settings.
		const fonts = (sourceForm.lookup(name('DR')) as PDFDict | undefined)?.lookup(name('Font'));
		if (fonts instanceof PDFDict) {
			let resources = form.lookup(name('DR'));
			if (!(resources instanceof PDFDict)) form.set(name('DR'), (resources = context.obj({}) as PDFDict));
			let own = (resources as PDFDict).lookup(name('Font'));
			if (!(own instanceof PDFDict))
				(resources as PDFDict).set(name('Font'), (own = context.obj({}) as PDFDict));
			for (const [key, value] of fonts.entries())
				if (!(own as PDFDict).has(key)) (own as PDFDict).set(key, copier.copy(value));
		}
	}
	const fields = (form as PDFDict).lookup(name('Fields'));
	const existing = fields instanceof PDFArray ? fields.asArray() : [];
	const taken = new Set(
		existing
			.map((r) => textOf(lookup(context, (lookup(context, r) as PDFDict | undefined)?.get(name('T')))))
			.filter(Boolean),
	);
	for (const ref of roots) {
		const field = context.lookup(ref, PDFDict);
		const title = textOf(lookup(context, field.get(name('T'))));
		if (title !== undefined && taken.has(title)) {
			let n = 2;
			while (taken.has(`${title}_${n}`)) n++;
			field.set(name('T'), PDFHexString.fromText(`${title}_${n}`));
			taken.add(`${title}_${n}`);
		} else if (title !== undefined) taken.add(title);
	}
	(form as PDFDict).set(name('Fields'), context.obj([...existing, ...roots]));
}

/**
 * Copy pages from another PDF into `doc`, pages listed once each. Links to
 * pages that aren't copied are removed first, so no other page comes along.
 * Returns the new page refs, in the order asked.
 */
async function importPages(doc: PDFDocument, bytes: Uint8Array, indices: number[]): Promise<PDFRef[]> {
	const source = await loadPdf(bytes);
	const { context } = source;
	const pageList = source.getPages();
	for (const page of pageList) pushDownInherited(page.node);
	const wanted = indices.map((i) => pageList[i]!.ref);
	const wantedTags = new Set(wanted.map((r) => r.tag));
	resolveNamedLinks(source, wanted);
	for (const ref of wanted) {
		const page = context.lookup(ref, PDFDict);
		// Tags, beads and thumbnails don't make sense in another document.
		for (const key of ['StructParents', 'B', 'Thumb']) page.delete(name(key));
		for (const item of arrayOf(context, page.get(name('Annots')))) {
			const annot = lookup(context, item);
			if (annot instanceof PDFDict) annot.delete(name('StructParent'));
		}
	}
	const others = pageList.map((p) => p.ref).filter((r) => !wantedTags.has(r.tag));
	detachPages(source, others, wanted, wanted);
	const copier = PDFObjectCopier.for(context, doc.context);
	const copied = wanted.map((ref) => copier.copy(ref) as PDFRef);
	registerFields(doc, source, copier, copied);
	return copied;
}

// ----- Page labels -----

interface Label {
	style?: PDFObject;
	prefix?: PDFObject;
	value: number;
}

/** Each page's label, if the document has page labels. */
function readLabels(doc: PDFDocument, count: number): Label[] | undefined {
	const { context, catalog } = doc;
	const tree = catalog.get(name('PageLabels'));
	if (!tree) return undefined;
	const ranges = treeEntries(context, tree, 'Nums')
		.map(([key, value]) => [key instanceof PDFNumber ? key.asNumber() : NaN, lookup(context, value)] as const)
		.filter(([start, dict]) => Number.isInteger(start) && dict instanceof PDFDict)
		.sort((a, b) => a[0] - b[0]) as [number, PDFDict][];
	if (!ranges.length) return undefined;
	const out: Label[] = [];
	let r = -1;
	for (let i = 0; i < count; i++) {
		while (r + 1 < ranges.length && ranges[r + 1]![0] <= i) r++;
		if (r < 0) {
			out.push({ style: name('D'), value: i + 1 });
			continue;
		}
		const [start, dict] = ranges[r]!;
		const first = lookup(context, dict.get(name('St')));
		out.push({
			style: dict.get(name('S')),
			prefix: dict.get(name('P')),
			value: (first instanceof PDFNumber ? first.asNumber() : 1) + i - start,
		});
	}
	return out;
}

/** Write page labels for the new order: pages keep their labels, new pages are numbered by position. */
function writeLabels(doc: PDFDocument, labels: Label[]): void {
	const { context, catalog } = doc;
	const nums: PDFObject[] = [];
	let previous: Label | undefined;
	labels.forEach((label, i) => {
		const same =
			previous &&
			previous.style?.toString() === label.style?.toString() &&
			previous.prefix?.toString() === label.prefix?.toString() &&
			(!label.style || label.value === previous.value + 1);
		previous = label;
		if (same) return;
		const dict = context.obj({}) as PDFDict;
		if (label.style) dict.set(name('S'), label.style);
		if (label.prefix) dict.set(name('P'), label.prefix);
		if (label.style && label.value !== 1) dict.set(name('St'), PDFNumber.of(label.value));
		nums.push(PDFNumber.of(i), dict);
	});
	catalog.set(name('PageLabels'), context.obj({ Nums: nums }));
}

/** Point the document's page tree at `refs`, in order, as one flat list. */
function setPageTree(doc: PDFDocument, refs: PDFRef[]): void {
	const { context, catalog } = doc;
	const rootRef = catalog.get(name('Pages'));
	const root = lookup(context, rootRef);
	if (!(rootRef instanceof PDFRef) || !(root instanceof PDFDict))
		throw new Error("This PDF's page list can't be read.");
	root.set(name('Kids'), context.obj(refs));
	root.set(name('Count'), PDFNumber.of(refs.length));
	root.delete(name('Parent'));
	for (const key of INHERITABLE) root.delete(name(key));
	for (const ref of refs) context.lookup(ref, PDFDict).set(name('Parent'), rootRef);
}

/**
 * Save the page list. `files[0]` is edited in place; pages of the other files
 * are copied in. Each page object is used once: further copies of a page are
 * new page objects sharing its content.
 */
export async function organizePdf(files: Uint8Array[], items: PageItem[]): Promise<Uint8Array> {
	if (!items.length) throw new Error('Keep at least one page.');
	const doc = await loadPdf(files[0]!);
	const { context } = doc;
	const originals = doc.getPages();
	const originalCount = originals.length;
	const labels = readLabels(doc, originalCount);
	for (const page of originals) pushDownInherited(page.node);

	// Pages from other files, each copied once.
	const imported = new Map<number, Map<number, PDFRef>>();
	const wantedFrom = new Map<number, number[]>();
	for (const item of items) {
		if (!('file' in item.source) || item.source.file === 0) continue;
		const { file, page } = item.source;
		if (!files[file]) throw new Error('A page comes from a file that is no longer open.');
		const list = wantedFrom.get(file) ?? [];
		if (!list.includes(page)) list.push(page);
		wantedFrom.set(file, list);
	}
	for (const [file, indices] of wantedFrom) {
		let refs: PDFRef[];
		try {
			refs = await importPages(doc, files[file]!, indices);
		} catch (err) {
			throw new Error(`Added file ${file}: ${(err as Error).message}`);
		}
		imported.set(file, new Map(indices.map((page, i) => [page, refs[i]!])));
	}

	const baseOf = (source: { file: number; page: number }): PDFRef => {
		const ref = source.file === 0 ? originals[source.page]?.ref : imported.get(source.file)?.get(source.page);
		if (!ref) throw new Error(`Page ${source.page + 1} doesn't exist.`);
		return ref;
	};
	const ownRotation = new Map<string, number>();
	for (const item of items)
		if ('file' in item.source) {
			const ref = baseOf(item.source);
			ownRotation.set(ref.tag, rotationOf(context, context.lookup(ref, PDFDict)));
		}

	const used = new Set<string>();
	const refs = items.map((item) => {
		if ('blank' in item.source) {
			const ref = blankPage(doc, item.source.blank);
			setRotation(context.lookup(ref, PDFDict), item.rotation);
			return ref;
		}
		const base = baseOf(item.source);
		const ref = used.has(base.tag) ? duplicatePage(doc, base) : base;
		used.add(base.tag);
		setRotation(context.lookup(ref, PDFDict), (ownRotation.get(base.tag) ?? 0) + item.rotation);
		return ref;
	});

	setPageTree(doc, refs);
	const deleted = originals.map((p) => p.ref).filter((ref) => !used.has(ref.tag));
	const { Root, Info } = context.trailerInfo;
	detachPages(
		doc,
		deleted,
		refs,
		[Root, Info].filter((o): o is PDFObject => o !== undefined),
	);

	if (labels && !isUnchanged(items, originalCount))
		writeLabels(
			doc,
			items.map((item, i) =>
				'file' in item.source && item.source.file === 0
					? labels[item.source.page]!
					: { style: name('D'), value: i + 1 },
			),
		);
	pruneUnreachable(context);
	return doc.save({ addDefaultPage: false, updateFieldAppearances: false });
}
