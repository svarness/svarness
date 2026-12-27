import assert from 'node:assert/strict';
import { test } from 'node:test';
import { area, label } from './shapes.ts';

test('area of a square', () => {
	assert.equal(area({ kind: 'square', side: 3 }), 9);
});

test('area of a circle', () => {
	assert.ok(
		Math.abs(area({ kind: 'circle', radius: 1 }) - Math.PI) < 0.005,
	);
});

test('labels a circle', () => {
	assert.equal(label({ kind: 'circle', radius: 2 }), 'circle r=2');
});
