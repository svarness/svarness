import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parcel_share } from './shipping.ts';

test('splits postage across parcels', () => {
	assert.equal(parcel_share(250, 4), 63);
	assert.equal(parcel_share(251, 4), 63);
	assert.equal(parcel_share(1000, 8), 125);
});

test('splits a postage credit', () => {
	assert.equal(parcel_share(-250, 4), -63);
});
