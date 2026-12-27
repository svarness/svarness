import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probe_model } from '../src/fixtures.ts';
import { effort_difference } from './effort.ts';

const model = probe_model({
	reasoning: true,
	thinkingLevelMap: { off: 'none', minimal: null, medium: null },
});

void test('off, none and an explicit reasoning toggle describe the same capability', () => {
	for (const source of [
		{ effort: ['none', 'low', 'high'] },
		{ effort: ['high', 'low'], toggle: true },
		{ toggle: true },
		{},
	]) {
		assert.equal(
			effort_difference(model, {
				reasoning: true,
				effort: undefined,
				toggle: undefined,
				...source,
			}),
			undefined,
		);
	}
});

void test('keep genuine effort changes, including an unavailable off level', () => {
	const always = {
		...model,
		thinkingLevelMap: { ...model.thinkingLevelMap, off: null },
	};

	assert.deepEqual(
		effort_difference(always, {
			reasoning: true,
			effort: ['high', 'default'],
			toggle: true,
		}),
		{
			before: ['high', 'low'],
			after: ['default', 'high', 'none'],
		},
	);
});
