import type { JsonValue } from '@svarness/domain';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ScriptedReply } from '../capture.ts';
import { frame_with } from '../src/test/frames.ts';
import { pond, satellite, sunset } from './pixels.ts';

export async function ci_timings({
	input,
	stream,
	hold,
	ui,
	cwd,
}: ScriptedReply) {
	const runs = [
		{ Catalog: 12, Cart: 20, Checkout: 28 },
		{ Catalog: 12, Cart: 20, Checkout: 88 },
	];

	await writeFile(join(cwd, 'ci.json'), JSON.stringify(runs));
	await stream('I compared each test suite in `ci.json`.\n\n');
	await hold(15);
	assert.ok(input.views);

	const result = await input.views.create(
		'CI comparison',
		`const [prev, next] = JSON.parse(await tools.workspace.read({ path: 'ci.json' }));
const total = run => Object.values(run).reduce((a, b) => a + b, 0);
const rows = Object.entries(next).map(([label, value]) => ({label, value, before: prev[label]}));
return {
	type: 'box', gap: 1, children: [
		{ type: 'text', bold: true, text: 'All suites: ' + total(prev) + 's → ' + total(next) + 's' },
		{ type: 'chart', title: 'Latest run (seconds)', chart_type: 'bar', rows },
		...rows.filter(s => s.value > s.before).map(s => ({
			type: 'callout', kind: 'warning', title: s.label,
			text: s.before + 's → ' + s.value + 's (+' + (s.value - s.before) + 's)',
		})),
	],
};`,
	);

	assert.ok(!result.is_error, result.text);
	await frame_with(ui, '28s → 88s');
	await hold(58);
	await stream('*Checkout* accounts for all 60 extra seconds. ');
	await hold(21);
	await stream('Catalog and Cart were unchanged.');
}

export async function suite_breakdown({
	input,
	ui,
	hold,
	stream,
	cwd,
}: ScriptedReply) {
	const samples = [
		{ label: 'Cart total', before: 11, value: 11 },
		{ label: 'Delivery', before: 9, value: 9 },
		{ label: 'Payment retry', before: 8, value: 68 },
	];

	await writeFile(
		join(cwd, 'checkout.json'),
		JSON.stringify(samples),
	);
	await stream('Here are the three checkout tests.\n\n');
	assert.ok(input.views);

	const result = await input.views.create(
		'Checkout timings',
		`const next = JSON.parse(await tools.workspace.read({ path: 'checkout.json' }));
return {
	type: 'box', gap: 1, children: [
		{ type: 'chart', title: 'Previous (seconds)', chart_type: 'bar', rows: next.map(({label, before}) => ({label, value: before})) },
		{ type: 'chart', title: 'Latest (seconds)', chart_type: 'bar', rows: next },
	],
};`,
	);

	assert.ok(!result.is_error, result.text);
	await frame_with(ui, 'Payment retry');
	await hold(54);
}

async function draw(
	{ input, ui }: ScriptedReply,
	name: string,
	tree: JsonValue,
) {
	assert.ok(input.views);

	const result = await input.views.create(
		name,
		'return ' + JSON.stringify(tree),
	);

	assert.ok(!result.is_error, result.text);
	await frame_with(ui, name);
}

async function landscape(
	reply: ScriptedReply,
	picture: typeof sunset,
) {
	await draw(reply, picture.name, {
		type: 'box',
		gap: 0,
		children: picture.rows.map((row) => ({
			type: 'text',
			children: row.map((pixel) => ({
				type: 'span',
				fg: pixel.fg,
				bg: pixel.bg,
				text: '▀',
			})),
		})),
	});
}

export async function pixel_art(reply: ScriptedReply) {
	await landscape(reply, sunset);
	await reply.hold(82);
	const trains = [
		['21:04', 'Aurora Express', '04', 'Boarding', '#73faca'],
		['21:12', 'Lantern Bay', '02', 'On time', '#85cfff'],
		['21:28', 'Copper Falls', '07', '+8 min', '#ffd080'],
		['21:45', 'Juniper Hill', '01', 'On time', '#85cfff'],
		['22:02', 'East Harbour', '05', 'Cancelled', '#ff7171'],
		['22:19', 'Starlight Ltd', '03', 'On time', '#85cfff'],
	];

	await draw(reply, 'Night Train', {
		type: 'box',
		gap: 0,
		children: [
			{
				type: 'text',
				bold: true,
				pre: true,
				text: 'TIME   DESTINATION     PL  STATUS',
			},
			...trains.map((t) => ({
				type: 'text',
				pre: true,
				children: [
					`${t[0]}  ${t[1].padEnd(16)}${t[2]}  `,
					{ type: 'span', fg: t[4], text: t[3] },
				],
			})),
			{ type: 'text', bold: true, text: '04  Aurora Express' },
			{
				type: 'progress',
				value: 42,
				max: 48,
				label: 'Seats booked',
			},
		],
	});
	await reply.hold(94);

	const levels = [
		3, 5, 7, 8, 6, 4, 5, 3, 6, 7, 5, 4, 3, 2, 4, 5, 3, 2, 1,
	];

	const bands = [
		'#ff7a99',
		'#ffab94',
		'#ffe483',
		'#ffd790',
		'#8affcc',
		'#62e2d9',
		'#70bafa',
		'#b69cff',
	];

	await draw(reply, 'Radio Aurora', {
		type: 'box',
		gap: 0,
		children: [
			{
				type: 'text',
				bold: true,
				text: '98.6 FM  │  Night Drive · Stereo',
			},
			...bands.map((color, i) => ({
				type: 'text',
				pre: true,
				fg: color,
				text: levels
					.map((level) => (level >= bands.length - i ? '█' : ' '))
					.join(' '),
			})),
			{
				type: 'text',
				pre: true,
				text: '32    125    500    1k    4k    16k Hz',
			},
			{
				type: 'progress',
				value: 137,
				max: 224,
				label: '02:17 / 03:44',
			},
		],
	});
	await reply.hold(88);
	await draw(reply, 'Working Tree', {
		type: 'box',
		gap: 1,
		children: [
			{
				type: 'text',
				bold: true,
				children: [
					'main  │  31 files  ',
					{ type: 'span', fg: '#7cfcca', text: '+546' },
					' ',
					{ type: 'span', fg: '#ff7676', text: '−337' },
				],
			},
			{
				type: 'chart',
				title: 'Lines changed',
				chart_type: 'bar',
				rows: [
					{ label: 'packages/ui', value: 671 },
					{ label: 'apps/terminal', value: 183 },
					{ label: 'packages/domain', value: 25 },
					{ label: 'root', value: 4 },
				],
			},
			{
				type: 'chart',
				title: 'Commits (Mon to Sun)',
				chart_type: 'sparkline',
				rows: [
					{ label: 'Mon', value: 0 },
					{ label: 'Tue', value: 0 },
					{ label: 'Wed', value: 0 },
					{ label: 'Thu', value: 0 },
					{ label: 'Fri', value: 41 },
					{ label: 'Sat', value: 109 },
					{ label: 'Sun', value: 0 },
				],
			},
		],
	});
	await reply.hold(54);
}

export async function koi(reply: ScriptedReply) {
	await landscape(reply, pond);
	await reply.hold(52);
}

export async function orbit(reply: ScriptedReply) {
	await landscape(reply, satellite);
	await reply.stream('ALT 408 km  SPEED 7.67 km/s  │  T+00:17');
}
