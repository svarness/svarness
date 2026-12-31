import type { ExtensionJsonObject } from 'svarness';
import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import { exposure_fields, tool_exposure } from './exposure.ts';

const parse = (entry: ExtensionJsonObject) =>
	v.parse(exposure_fields, entry);

test('an entry without exposure is codemode', () => {
	expect(parse({})).toEqual({
		exposure: 'codemode',
		tool_exposure: {},
	});
});

test('invalid exposure values are refused', () => {
	for (const value of ['deferred', 'codemode-deferred', 'all'])
		expect(
			v.safeParse(exposure_fields, { exposure: value }).success,
		).toBe(false);
	expect(
		v.safeParse(exposure_fields, { toolExposure: { a: 'on' } })
			.success,
	).toBe(false);
});

test('an exact tool name wins over patterns, and the first pattern wins', () => {
	const exposures = parse({
		exposure: 'hidden',
		toolExposure: {
			'get_*': 'codemode',
			'*': 'direct',
			get_issue: 'hidden',
		},
	});

	expect(tool_exposure(exposures, 'get_issue')).toBe('hidden');
	expect(tool_exposure(exposures, 'get_repo')).toBe('codemode');
	expect(tool_exposure(exposures, 'list')).toBe('direct');
	expect(tool_exposure(parse({ exposure: 'hidden' }), 'x')).toBe(
		'hidden',
	);
});

test('a pattern matches its other characters literally', () => {
	const exposures = parse({ toolExposure: { 'a.b*': 'hidden' } });

	expect(tool_exposure(exposures, 'a.bc')).toBe('hidden');
	expect(tool_exposure(exposures, 'axbc')).toBe('codemode');
});
