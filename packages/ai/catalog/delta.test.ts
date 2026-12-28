import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, render_summary } from './delta.ts';
import type { ReviewRow } from './review.ts';

function row(before = 1, after = 2): ReviewRow {
	return {
		id: 'fireworks',
		upstream: 'fireworks-ai',
		covered: true,
		matched: 1,
		total: 1,
		added: [],
		missing: [],
		flagged: [],
		changed: [
			{
				id: 'known',
				applicable: true,
				fields: [{ field: 'cost.input', before, after }],
			},
		],
	};
}

void test('repeated reviews distinguish backlog, changed values and resolved items', () => {
	const first = row();
	first.missing.push('gone');
	const { items } = compare([first]);
	const previous = JSON.stringify({ findings: items });
	assert.equal(compare([first], previous).counts.recurring, 2);

	const next = row(1, 3);
	next.changed[0].fields.push({
		field: 'maxTokens',
		before: 1024,
		after: 2048,
	});
	const result = compare([next], previous);
	assert.deepEqual(result.counts, {
		new: 1,
		changed: 1,
		resolved: 1,
		recurring: 0,
		accepted: 0,
		stale: 0,
	});
	assert.deepEqual(
		result.items.map((item) => item.topic),
		['price', 'limit'],
	);
	assert.match(result.resolved[0].key, /gone/);
});

void test('accepted findings reappear if the bundled or upstream value changes', () => {
	const { items } = compare([row()]);
	const previous = JSON.stringify({ findings: items });

	const accepted = JSON.stringify({
		accepted: [{ ...items[0], reason: 'reviewed rate' }],
	});

	assert.equal(
		compare([row()], previous, accepted).counts.accepted,
		1,
	);

	for (const changed of [row(1, 3), row(4, 2)]) {
		const delta = compare([changed], previous, accepted);
		assert.equal(delta.counts.accepted, 0);
		assert.equal(delta.counts.changed, 1);
		assert.equal(delta.counts.stale, 1);
	}
});

void test('the daily summary omits recurring keys and does not render feed markup', () => {
	const { items } = compare([row()]);
	const next = row();
	next.missing.push('bad`\n[link](https://example.invalid)');
	const delta = compare([next], JSON.stringify({ findings: items }));
	const summary = render_summary([next], delta, 'abc');
	assert.match(summary, /1 recurring/);
	assert.doesNotMatch(
		summary,
		/known|\[link\]|https:\/\/example.invalid/,
	);
	assert.throws(() =>
		compare([next], undefined, '{"accepted":[{}]}'),
	);
});
