import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { colors, icon, svg, wordmark } from './logo-kit.ts';

const out = process.argv[2] ?? 'assets';

mkdirSync(out, { recursive: true });

const files: Record<string, string> = {};

files['icon.svg'] = svg(512, 512, icon(512), 'svarness');

files['favicon.svg'] = svg(32, 32, icon(32, true, false), 'svarness');

const pad = 40;

{
	const fs = 120;
	const w = wordmark(pad, pad + fs * 0.78, fs);
	files['wordmark.svg'] = svg(
		Math.round(w.width + pad * 2),
		Math.round(w.height + pad),
		`<rect width="100%" height="100%" rx="24" fill="${colors.bg}"/>${w.body}`,
		'svarness: svelte + harness',
	);
}

{
	const size = 200;
	const fs = 104;
	const gap = 48;
	const w = wordmark(pad + size + gap, pad + size / 2 + fs * 0.1, fs);
	files['lockup.svg'] = svg(
		Math.round(pad + size + gap + w.width + pad),
		size + pad * 2,
		`<rect width="100%" height="100%" rx="28" fill="${colors.bg}"/><g transform="translate(${pad},${pad})">${icon(size)}</g>${w.body}`,
		'svarness: svelte + harness',
	);
}

for (const [name, text] of Object.entries(files))
	writeFileSync(join(out, name), text);

const pngs: [string, string, number][] = [
	['icon.svg', 'icon-512.png', 512],
	['icon.svg', 'apple-touch-icon.png', 180],
	['favicon.svg', 'favicon-32.png', 32],
	['favicon.svg', 'favicon-16.png', 16],
	['lockup.svg', 'lockup.png', 1200],
	['wordmark.svg', 'wordmark.png', 1200],
];

for (const [from, to, width] of pngs)
	writeFileSync(
		join(out, to),
		new Resvg(files[from], {
			fitTo: { mode: 'width', value: width },
		})
			.render()
			.asPng(),
	);

console.log(
	`wrote ${Object.keys(files).length} SVGs and ${pngs.length} PNGs to ${out}`,
);
