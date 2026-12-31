import {
	approval_fields,
	type ApprovalKey,
} from '@svarness/app/settings/fields';
import { settings_rows } from '@svarness/app/settings/rows';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { settings_store } from '../test/settings.ts';
import SettingsPanel from './panel.svelte';

async function approvals(
	width: number,
	initial: ApprovalKey = approval_fields[0].key,
) {
	const ui = await testRender(SettingsPanel, {
		width,
		height: 25,
		props: {
			settings: new Settings(),
			theme: themes[0],
			onclose() {},
			initial,
		},
	});

	onTestFinished(async () => ui.dispose());

	return await ui.waitForFrame((s) => s.includes('⌄ Trust'));
}

for (const width of [52, 100])
	test(`F2 Trust and permissions lists every control at ${width} columns`, async () => {
		const frame = await approvals(width);
		expect(frame.match(/Trust and permissions/g)).toHaveLength(1);
		expect(frame).toContain('Hidden env vars');

		for (const field of approval_fields)
			expect(frame).toContain(field.label);
	});

test('a narrow settings panel keeps the selected value beside a clipped label', async () => {
	const frame = await approvals(29, 'project_trust');
	expect(frame).toMatch(/› Project.*….*‹ Ask ›/);
	expect(frame.replace(/[│\s]+/g, ' ')).toContain('Esc close');
});

test('reopening restores approval choices and ignores invalid saved options', () => {
	const store = settings_store();
	const settings = new Settings(store);

	const choices = {
		project_trust: 'never',
	};

	for (const { key } of approval_fields)
		settings.set(key, choices[key]);
	expect(new Settings(store)).toMatchObject(choices);

	store.setSetting('project_trust', 'sometimes');
	expect(new Settings(store)).toMatchObject({
		...choices,
		project_trust: new Settings().project_trust,
	});
});

test('root F2 search finds each nested approval once by label', () => {
	const settings = new Settings();

	for (const field of approval_fields) {
		const found = settings_rows(
			settings,
			undefined,
			field.label.toLowerCase(),
		);

		expect(found.map((row) => row.key)).toEqual([field.key]);
	}
});
