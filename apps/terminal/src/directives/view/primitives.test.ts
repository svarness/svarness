import type { ExtensionJson } from '@svarness/domain/harness-api';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, onTestFinished, test } from 'vite-plus/test';
import Host from '../../test/view/host.svelte';

test('view drawings keep text literal and ignore malformed data', async () => {
	const data: ExtensionJson = {
		type: 'box',
		children: [
			{
				type: 'callout',
				kind: '__proto__',
				title: {},
				text: '*plain* ::view(index=0)',
			},
			{
				type: 'chart',
				rows: [
					null,
					{ label: 'ignored', value: '?' },
					{ label: 'kiwi', value: '2' },
					{ label: 'fig', value: 1 },
				],
			},
			{
				type: 'chart',
				chart_type: 'sparkline',
				rows: [
					{ label: 'kiwi', value: '2' },
					{ label: 'fig', value: 1 },
				],
			},
			{
				type: 'tree',
				paths: [null, 'lib/a.ts'],
			},
		],
	};

	const ui = await testRender(Host, {
		width: 44,
		height: 10,
		props: { theme: themes[0], shown: { data } },
	});

	onTestFinished(async () => ui.dispose());
	await ui.renderOnce();
	expect(ui.captureCharFrame().replace(/ +$/gm, '').trimEnd()).toBe(
		[
			'│ Info',
			'│ *plain* ::view(index=0)',
			'kiwi ████████████████████ 2',
			'fig  ██████████░░░░░░░░░░ 1',
			'█▁ 1–2',
			'└─ lib/',
			'   └─ a.ts',
		].join('\n'),
	);
});
