import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readTar } from '~/lib/tar';
import {
	type Commit,
	applyDelta,
	findGitDir,
	GitError,
	parseCommit,
	parsePackedRefs,
	parseTree,
	Repo,
	type GitFiles,
} from './repo';
import { changeSummary, formatWhen, isBinary, shortMessage, unifiedDiff } from './logic';

const archive = new Uint8Array(
	readFileSync(new URL('../../../public/samples/sample-repo.tar', import.meta.url)),
);
const entries = new Map<string, Uint8Array>();
for (const entry of readTar(archive)) if (entry.type === 'file') entries.set(entry.name, entry.data);

function files(prefix: string, source = entries): GitFiles {
	return {
		read: async (path) => source.get(prefix + path),
		slice: async (path, start, end) => source.get(prefix + path)!.subarray(start, end),
		size: async (path) => source.get(prefix + path)!.length,
		list: async (folder) =>
			[...source.keys()]
				.filter((name) => name.startsWith(`${prefix}${folder}/`))
				.map((name) => name.slice(prefix.length)),
	};
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('findGitDir', () => {
	it('finds the .git folder in a project, a bare repository, or nothing', () => {
		expect(findGitDir(entries.keys())).toBe('repo/.git/');
		expect(findGitDir(['HEAD', 'objects/pack/p.idx', 'refs/heads/main'])).toBe('');
		expect(
			findGitDir(['x/a.git/HEAD', 'x/a.git/objects/ab/cd', 'x/sub/.git/HEAD', 'x/sub/.git/objects/ab/cd']),
		).toBe('x/sub/.git/');
		expect(findGitDir(['HEAD', 'README.md'])).toBeUndefined();
		expect(findGitDir(['p/.git/logs/HEAD', 'p/.git/objects/aa/bb'])).toBeUndefined();
	});
});

describe('Repo', async () => {
	const repo = await Repo.open(files('repo/.git/'));

	it('reads HEAD, branches and tags from loose and packed refs', () => {
		expect(repo.headRef).toBe('refs/heads/main');
		expect(repo.head).toMatch(/^1a0f436/);
		expect(repo.refs.map((r) => [r.kind, r.short, r.oid.slice(0, 7)])).toEqual([
			['branch', 'feature/greeting', '32dd14a'],
			['branch', 'main', '1a0f436'],
			['tag', 'v1.0', 'a3f7345'],
			['tag', 'v1.1', '8b7888c'],
		]);
		expect(repo.packCount).toBe(1);
	});

	it('walks history newest first, through loose and packed commits and a merge', async () => {
		const log = [];
		for await (const commit of repo.log(repo.head!)) log.push(commit);
		expect(log.map((c) => shortMessage(c.message))).toEqual([
			'Add some excitement',
			"Merge branch 'feature/greeting'",
			'Remove the guide, mention the licence',
			'Greet the whole world',
			'Fix step 7 and add a guide',
			'Start the project',
		]);
		expect(log[1]!.parents).toHaveLength(2);
		expect(log[3]!.author).toMatchObject({ name: 'Grace Hopper', email: 'grace@example.com', zone: '+0100' });
		expect(log[3]!.committer.name).toBe('Ada Example');
		expect(log[5]!.message).toBe('Start the project\n\nAdds a readme and the first source files.\n');
	});

	it('rebuilds objects stored as deltas', async () => {
		const first = await repo.commit((await repo.resolve('1bbaf99'))!);
		const second = await repo.commit((await repo.resolve('v1.0'))!);
		const before = text(await repo.blob((await repo.entryAt(first.tree, 'src/steps.js'))!.oid));
		const after = text(await repo.blob((await repo.entryAt(second.tree, 'src/steps.js'))!.oid));
		expect(before.split('\n')).toHaveLength(121);
		expect(before).toContain('return x + 7;');
		expect(after).toContain('return x + 700;');
		expect(after.replace('x + 700;', 'x + 7;')).toBe(before);
	});

	it('diffs trees: added, changed and deleted files, and links', async () => {
		const commits: Commit[] = [];
		for await (const commit of repo.log(repo.head!)) commits.push(commit);
		const byMessage = (start: string) => commits.find((c) => c.message.startsWith(start))!;
		const diff = async (start: string) => {
			const commit = byMessage(start);
			const parent = commit.parents[0] ? await repo.commit(commit.parents[0]) : undefined;
			return (await repo.diffTrees(parent?.tree, commit.tree)).map((c) => [c.status, c.path, c.special]);
		};
		expect(await diff('Start')).toEqual([
			['added', 'README.md', undefined],
			['added', 'src/index.js', undefined],
			['added', 'src/steps.js', undefined],
		]);
		expect(await diff('Fix step 7')).toEqual([
			['added', 'docs/guide.md', undefined],
			['modified', 'src/steps.js', undefined],
		]);
		expect(await diff('Remove the guide')).toEqual([
			['modified', 'README.md', undefined],
			['deleted', 'docs/guide.md', undefined],
		]);
		expect(await diff('Greet')).toEqual([
			['added', 'docs/readme-link', 'link'],
			['modified', 'src/index.js', undefined],
		]);
		expect(changeSummary(await repo.diffTrees(undefined, byMessage('Start').tree))).toBe('3 added');
	});

	it('resolves names and short ids, and reports what is missing', async () => {
		expect(await repo.resolve('main')).toBe(repo.head);
		expect(await repo.resolve('feature/greeting')).toMatch(/^32dd14a/);
		expect(await repo.resolve('1a0f')).toBe(repo.head);
		expect(await repo.resolve('zzzz')).toBeUndefined();
		expect(await repo.resolve('ffffffff')).toBeUndefined();
		await expect(repo.object('f'.repeat(40))).rejects.toThrow(GitError);
		expect(await repo.entryAt((await repo.commit(repo.head!)).tree, 'src/nope.js')).toBeUndefined();
	});

	it('treats a shallow history as simply ending', async () => {
		// Drop the pack: only the newest (loose) commit remains readable.
		const loose = new Map([...entries].filter(([name]) => !name.includes('/pack/')));
		const shallow = await Repo.open(files('repo/.git/', loose));
		const log = [];
		for await (const commit of shallow.log(shallow.head!)) log.push(shortMessage(commit.message));
		expect(log).toEqual(['Add some excitement']);
	});

	it('rejects folders that are not repositories and formats it cannot read', async () => {
		await expect(Repo.open(files('nowhere/'))).rejects.toThrow(/isn’t a Git repository/);
		const sha256 = new Map(entries);
		sha256.set('repo/.git/config', new TextEncoder().encode('[extensions]\n\tobjectformat = sha256\n'));
		await expect(Repo.open(files('repo/.git/', sha256))).rejects.toThrow(/SHA-256/);
	});
});

describe('parsers', () => {
	it('parses commits with signatures and odd author lines', () => {
		const raw = [
			'tree ' + 'a'.repeat(40),
			'parent ' + 'b'.repeat(40),
			'author Zoë Q <zoe@example.com> 1700000000 -0500',
			'committer NoEmail 1700000001 +0000',
			'gpgsig -----BEGIN PGP SIGNATURE-----',
			' line two',
			' -----END PGP SIGNATURE-----',
			'',
			'Subject',
			'',
			'Body',
		].join('\n');
		const commit = parseCommit('c'.repeat(40), new TextEncoder().encode(raw));
		expect(commit.author).toEqual({
			name: 'Zoë Q',
			email: 'zoe@example.com',
			time: 1700000000,
			zone: '-0500',
		});
		expect(commit.committer.name).toBe('NoEmail 1700000001 +0000');
		expect(commit.signed).toBe(true);
		expect(commit.message).toBe('Subject\n\nBody');
		expect(commit.parents).toEqual(['b'.repeat(40)]);
	});

	it('parses trees and packed refs', () => {
		const oid = Uint8Array.from({ length: 20 }, (_, i) => i);
		const tree = new Uint8Array([
			...new TextEncoder().encode('100644 a b.txt\0'),
			...oid,
			...new TextEncoder().encode('40000 dir\0'),
			...oid,
		]);
		expect(parseTree(tree)).toEqual([
			{ mode: '100644', name: 'a b.txt', oid: '000102030405060708090a0b0c0d0e0f10111213' },
			{ mode: '40000', name: 'dir', oid: '000102030405060708090a0b0c0d0e0f10111213' },
		]);
		expect(() => parseTree(tree.subarray(0, 20))).toThrow(GitError);
		const refs = parsePackedRefs(
			`# pack-refs with: peeled fully-peeled sorted\n${'a'.repeat(40)} refs/heads/main\n${'b'.repeat(40)} refs/tags/v1\n^${'c'.repeat(40)}\n`,
		);
		expect(refs.get('refs/heads/main')).toEqual({ oid: 'a'.repeat(40) });
		expect(refs.get('refs/tags/v1')).toEqual({ oid: 'b'.repeat(40), peeled: 'c'.repeat(40) });
	});

	it('applies deltas and refuses damaged ones', () => {
		const base = new TextEncoder().encode('hello world');
		// base size 11, result size 9: copy 5 bytes from 6 ("world"), insert " hi!"
		const delta = new Uint8Array([11, 9, 0x91, 6, 5, 4, 0x20, 0x68, 0x69, 0x21]);
		expect(text(applyDelta(base, delta))).toBe('world hi!');
		expect(() => applyDelta(base.subarray(1), delta)).toThrow(GitError);
		expect(() => applyDelta(base, new Uint8Array([11, 9, 0x91, 9, 5]))).toThrow(GitError);
	});
});

describe('display helpers', () => {
	it('summarises messages, changes and dates', () => {
		expect(shortMessage('Subject line\n\nBody')).toBe('Subject line');
		expect(shortMessage('\n\n')).toBe('(no message)');
		expect(
			changeSummary([
				{ path: 'a', status: 'added' },
				{ path: 'b', status: 'modified' },
				{ path: 'c', status: 'modified' },
				{ path: 'd', status: 'deleted' },
			]),
		).toBe('1 added, 2 changed, 1 deleted');
		expect(formatWhen({ name: '', email: '', time: 1767258000, zone: '+0100' })).toBe(
			'2026-01-01 10:00 +0100',
		);
		expect(formatWhen({ name: '', email: '', time: 1767258000, zone: '-0530' })).toBe(
			'2026-01-01 03:30 -0530',
		);
	});

	it('makes a unified diff with line numbers and counts', () => {
		const diff = unifiedDiff('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nD\ne\nf\ng\nh\nnew\n');
		expect(diff.added).toBe(2);
		expect(diff.removed).toBe(1);
		expect(
			diff.lines.filter((l) => l.kind !== 'context').map((l) => [l.kind, l.text, l.before, l.after]),
		).toEqual([
			['hunk', '@@ -1,8 +1,9 @@', undefined, undefined],
			['removed', 'd', 4, undefined],
			['added', 'D', undefined, 4],
			['added', 'new', undefined, 9],
		]);
		expect(unifiedDiff('same\n', 'same\n').lines).toEqual([]);
		expect(isBinary(new Uint8Array([1, 2, 0, 3]))).toBe(true);
		expect(isBinary(new TextEncoder().encode('plain'))).toBe(false);
	});
});
