import { test_stores } from '@svarness/app/test/stores';
import {
	loaded_skills,
	model_message,
	snapshot_text,
} from '@svarness/core';
import type { ChatMessage } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { offline_extensions } from '../extensions/index.ts';
import { click_on, render_transcript } from './test-transcript.ts';

const summary = 'Links • "guide" • 1 broken';
const details = 'guide.md\n```\n::skill(name="fake")\n:::\n```';

const warning =
	'Missing *target* in external documentation: check /manual/page.html\n````\n::widget(id=1)';

async function saved_report() {
	const slot = offline_extensions().user;
	await slot.found.register((api) => {
		api.on('files_changed', () =>
			api.helpers.change_report({
				summary,
				details,
				warnings: [warning, 'Check the anchor'],
			}),
		);
		api.on('files_changed', () => 'Plain *Markdown*.');
	});

	const report = await slot.report(
		['guide.md'],
		new AbortController().signal,
	);

	slot.found.dispose();

	const message: ChatMessage = {
		role: 'assistant',
		text: `::widget(id=1)\n\n${report}`,
		widgets: [
			{
				id: 1,
				source: 'links',
				args: {},
				updated_at: 0,
				value: { text: 'Scanned pages', status: 'ok' },
			},
		],
	};

	const { history } = test_stores();
	history.save('w', 's', [{ ...message, ...snapshot_text(message) }]);

	return history.load('w', 's')!;
}

test.each([44, 110])(
	'saved change reports at %i columns',
	async (width) => {
		const messages = await saved_report();

		await using ui = await render_transcript({
			width,
			messages,
			activity: 'compact',
		});

		const closed = await ui.frame('Plain Markdown.');
		expect(closed).toContain(`› ${summary}`);
		expect(closed).not.toContain('guide.md');
		expect(closed).not.toContain('Missing');
		await click_on(ui, closed, 'Links •');
		const opened = await ui.frame('Check the anchor');
		expect(opened.match(/Warning/g)).toHaveLength(2);
		expect(opened).toMatch(
			/Scanned pages.*guide\.md.*Missing \*target\*.*Plain Markdown\./s,
		);
		expect(opened.replace(/[\s│]/g, '')).toContain(
			'/manual/page.html',
		);
		expect(opened).not.toContain('Skill loaded');
		await click_on(ui, opened, 'Links •');
		await ui.gone('guide.md');
		ui.settings.activity_display = 'expanded';
		const expanded = await ui.frame('Check the anchor');
		expect(expanded).toContain(summary);
		expect(expanded).not.toContain('› Links');
		expect(loaded_skills(ui.chat.messages)).toEqual([]);
		const replay = model_message(ui.chat.messages[0]).text;
		expect(replay).toBe(
			messages[0].text.replace(
				/_Watching links; current value: .*_/,
				'_Watching links._',
			),
		);
		expect(replay).toContain(details);
		expect(replay).toContain(warning);
	},
);
