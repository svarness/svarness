import { expect, test } from 'vite-plus/test';
import { extension_build } from './build.ts';

test('the inventory rebuilds all packed extension entries with the original options', () => {
	expect(extension_build('vp pack --no-config src/index.ts')).toEqual(
		{
			entry: ['src/index.ts'],
		},
	);
	expect(
		extension_build(
			'vp pack --no-config --minify --dts src/registration.ts src/client.ts',
		),
	).toEqual({
		entry: ['src/registration.ts', 'src/client.ts'],
		minify: true,
		dts: true,
	});
});

test('the inventory refuses a build it cannot reproduce', () => {
	expect(() =>
		extension_build('vp pack --no-config --minify'),
	).toThrow();
	expect(() =>
		extension_build('vp pack --no-config --unknown src/index.ts'),
	).toThrow();
	expect(() => extension_build('node build.js')).toThrow();
});
