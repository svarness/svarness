import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from './slug.ts';

test('lower-cases the title', () => {
	assert.equal(slugify('Hello World'), 'hello-world');
});

test('collapses runs of spaces into one dash', () => {
	assert.equal(slugify('a   b'), 'a-b');
});

test('drops punctuation', () => {
	assert.equal(slugify('Hi, there!'), 'hi-there');
});
