import { expect, test } from 'vite-plus/test';
import { chunk_text, fts_query, open_context } from './context.ts';
import { open_observability_database } from './observability/index.ts';

const max = 4096;
const bytes = (s: string) => Buffer.byteLength(s);

function open() {
	const db = open_observability_database(':memory:');

	return {
		db,
		...open_context(db),
		[Symbol.dispose]: () => db.close(),
	};
}

test('chunking splits on markdown headings and titles chunks with them', () => {
	const chunks = chunk_text(
		'intro\n# One\nalpha\n## Two\nbeta\n```\n# not a heading\n```\n',
	);

	expect(chunks.map((c) => c.title)).toEqual([
		'lines 1–1',
		'One',
		'Two',
	]);
	expect(chunks[2].content).toContain('# not a heading');
	expect(chunks.map((c) => c.content).join('')).toBe(
		'intro\n# One\nalpha\n## Two\nbeta\n```\n# not a heading\n```\n',
	);
});

test('chunking falls back to lines, caps size and covers every byte', () => {
	const text = Array.from(
		{ length: 1000 },
		(_, i) => `line ${i}`,
	).join('\n');

	const chunks = chunk_text(text);
	expect(chunks.length).toBeGreaterThan(1);
	expect(chunks[0].title).toMatch(/^lines 1–\d+$/);

	for (const c of chunks)
		expect(bytes(c.content)).toBeLessThanOrEqual(max);
	expect(chunks.map((c) => c.content).join('')).toBe(text);
});

test('chunking splits one huge line and long heading sections within the cap', () => {
	const line = 'é'.repeat(5000);
	const chunks = chunk_text(line);
	expect(chunks.length).toBeGreaterThan(2);

	for (const c of chunks)
		expect(bytes(c.content)).toBeLessThanOrEqual(max);
	expect(chunks.map((c) => c.content).join('')).toBe(line);
	const section = chunk_text(`# Big\n${'row\n'.repeat(3000)}`);
	expect(section[0].title).toBe('Big');
	expect(section[1].title).toMatch(/^Big \(lines \d+–\d+\)$/);

	for (const c of section)
		expect(bytes(c.content)).toBeLessThanOrEqual(max);
	expect(chunk_text('')).toEqual([]);
});

test('capture, search and get roundtrip within a session', () => {
	using s = open();
	const ctx = s.store('w', 'one');

	const text =
		'# Setup\nInstall the widget.\n# Usage\nRun frobnicate --fast.\n' +
		'# Examples\nfrobnicate build\nfrobnicate test\n';

	const receipt = ctx.capture({
		tool: 'read',
		summary: 'read A.md',
		text,
	});

	expect(receipt).toMatchObject({
		bytes: bytes(text),
		lines: 7,
		chunks: 3,
	});
	const hits = ctx.search('frobnicate');
	expect(hits).toMatchObject([
		{ id: receipt.id, ordinal: 2, title: 'Examples' },
		{ id: receipt.id, ordinal: 1, title: 'Usage' },
	]);

	for (const hit of hits)
		expect(hit.snippet).toContain('[frobnicate]');
	expect(ctx.get(receipt.id).map((c) => c.ordinal)).toEqual([
		0, 1, 2,
	]);
	expect(ctx.get(receipt.id, 1, 2).map((c) => c.ordinal)).toEqual([
		1, 2,
	]);
	expect(ctx.get(receipt.id, 1, 1)[0].content).toContain(
		'frobnicate',
	);
	expect(ctx.get(receipt.id, 5)).toEqual([]);
	expect(s.store('w', 'two').search('frobnicate')).toEqual([]);
	expect(s.store('w', 'two').get(receipt.id)).toEqual([]);
	expect(s.store('x', 'one').search('frobnicate')).toEqual([]);
	expect(s.store('x', 'one').get(receipt.id)).toEqual([]);
});

test('query text cannot inject fts syntax', () => {
	using s = open();
	const ctx = s.store('w', 'one');
	ctx.capture({
		tool: 'read',
		summary: 's',
		text: 'near the "quoted" thing (a) b*',
	});

	for (const q of [
		'"unbalanced',
		'a*',
		'NEAR(a b)',
		'(a OR',
		'title:x',
		'AND OR NOT',
		'^ - + : } {',
		'',
		'   ',
	])
		expect(() => ctx.search(q)).not.toThrow();
	expect(ctx.search('NEAR(quoted b)')).toHaveLength(1);
	expect(fts_query('a" OR "b')).toBe('"a" OR "OR" OR "b"');
	expect(ctx.search('nothing-matches-xyz')).toEqual([]);
});

test('deleting a source cascades to its chunks and the index; purge removes only old sources of the workspace', () => {
	using s = open();
	const ctx = s.store('w', 'one');

	const old = ctx.capture({
		tool: 'read',
		summary: 'old',
		text: '# A\nfindme\n',
	});

	const fresh = ctx.capture({
		tool: 'read',
		summary: 'new',
		text: '# B\nkeepme\n',
	});

	const other = s
		.store('o', 'one')
		.capture({ tool: 'read', summary: 'o', text: 'findme\n' });

	s.db
		.prepare(
			'UPDATE context_sources SET created_at = ? WHERE id IN (?, ?)',
		)
		.run(Date.now() - 10 * 86_400_000, old.id, other.id);
	expect(s.purge('w', 7 * 86_400_000)).toBe(1);
	expect(ctx.get(old.id)).toEqual([]);
	expect(ctx.search('findme')).toEqual([]);
	expect(ctx.search('keepme')).toHaveLength(1);
	expect(s.store('o', 'one').get(other.id)).toHaveLength(1);
	s.db
		.prepare('DELETE FROM context_sources WHERE id = ?')
		.run(fresh.id);
	expect(
		s.db
			.prepare(
				'SELECT count(*) FROM context_chunks WHERE source_id = ?',
			)
			.values(fresh.id),
	).toEqual([[0]]);
	expect(ctx.search('keepme')).toEqual([]);
});
