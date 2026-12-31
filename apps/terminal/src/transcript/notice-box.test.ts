import { context_report } from '@svarness/app/agent/commands';
import { storage_notice } from '@svarness/app/commands/storage-command';
import type { ExtensionNotice } from '@svarness/app/services';
import type { StartupNotice } from '@svarness/presentation';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, test } from 'vite-plus/test';
import { frame_with } from '../test/frames.ts';
import NoticeBox from './notice-box.svelte';

async function notice_frame(
	startup_notice: StartupNotice,
	width: number,
	extra: { notice?: string; notices?: ExtensionNotice[] } = {},
) {
	await using ui = await testRender(NoticeBox, {
		width,
		height: 16,
		props: { ...extra, startup_notice, theme: themes[0] },
	});

	await ui.renderOnce();

	return ui
		.captureCharFrame()
		.replace(/[│\s]+/g, ' ')
		.trim();
}

for (const width of [36, 100]) {
	test(`storage aligns counts across sections at ${width} columns`, async () => {
		const notice = storage_notice(
			{
				storage: {
					report: () => ({
						location: { path: '/data/state.db', source: 'saved' },
						bytes: 81 * 1024 * 1024,
						history: [{ label: 'Sessions', value: 3 }],
						activity: [
							{ label: 'Observability events', value: 12345 },
						],
					}),
					compact: () => {
						throw new Error('Unexpected compaction');
					},
				},
			},
			'',
		);

		await using ui = await testRender(NoticeBox, {
			width,
			height: 20,
			props: { notice, theme: themes[0] },
		});

		await ui.renderOnce();
		const frame = ui.captureCharFrame();
		const rows = frame.split('\n').map((line) => line.trimEnd());
		expect(frame).toContain('Storage 81.0 MB on disk');
		expect(frame).toContain('/storage compact');
		const sessions = rows.find((line) => line.includes('Sessions'));

		const activity = rows.find((line) =>
			line.includes('Observability events'),
		);

		expect(sessions).toMatch(/Sessions +3$/);
		expect(activity).toMatch(/events +12,345$/);
		expect(sessions?.length).toBe(activity?.length);
	});
}

test('context shows token shares and opens file details', async () => {
	const notice = context_report(
		{
			agent_info: () => ({
				skills: [],
				warnings: [],
				files: [{ path: '/project/AGENTS.md', bytes: 120 }],
			}),
			context_breakdown: () => ({
				used: 400,
				window: 4000,
				estimated: 380,
				parts: [{ label: 'Replies', tokens: 400 }],
			}),
		},
		true,
	);

	await using ui = await testRender(NoticeBox, {
		width: 60,
		height: 20,
		props: { notice, theme: themes[0] },
	});

	await ui.renderOnce();
	const frame = ui.captureCharFrame();
	expect(frame).toContain('████████████ Replies: 400');
	expect(frame).toContain('10%');
	expect(frame).not.toContain('AGENTS.md');

	const row = frame
		.split('\n')
		.findIndex((line) => line.includes('› Context files'));

	await ui.mockMouse.click(4, row);
	expect(await frame_with(ui, 'AGENTS.md')).toContain('120 bytes');
});

test('extension notices stay separate', async () => {
	const notices = [
		{ id: 'one', text: 'Working' },
		{ id: 'two', text: 'Build results\nAll tests passed' },
	];

	const frame = await notice_frame({ text: '' }, 60, {
		notices,
	});

	expect(frame).toContain('Working');
	expect(frame).toContain('› Build results');
	expect(frame).not.toContain('All tests passed');
	expect(frame).not.toContain('peer message');
});

test('reload callouts keep the outcome and startup warnings visible', async () => {
	const text = 'The credential file is not used.';

	for (const restored of [true, false]) {
		const frame = await notice_frame({ restored, text }, 60);
		expect(frame).toContain(
			restored
				? 'Conversation restored.'
				: 'No saved conversation was found.',
		);
		expect(frame).toContain('settings and extensions.');
		expect(frame).toContain(text);
	}
});

test('ordinary startup notices have no reload callout', async () => {
	expect(
		await notice_frame({ text: 'Credentials unavailable.' }, 60),
	).toBe('Credentials unavailable.');
	expect(await notice_frame({ text: '' }, 60)).toBe('');
});

test('clearing the notice also dismisses the reload callout', async () => {
	expect(
		await notice_frame({ restored: true, text: '' }, 60, {
			notice: '',
		}),
	).toBe('');
});
