import { create_demo } from '@svarness/app/demo';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { create_local_sources } from '@svarness/local';
import { pinned_widgets_text } from '@svarness/presentation';
import {
	open_context,
	open_observability_database,
	open_settings,
} from '@svarness/store';
import { build_dashboard } from '@svarness/web/build';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { testRender } from 'opentui-svelte';
import { VERSION } from 'svelte/compiler';
import App from './app.svelte';
import { view_cache } from './views.ts';

async function wait(ready: () => boolean, what: string) {
	const end = Date.now() + 30_000;

	while (!ready()) {
		if (Date.now() > end) throw new Error(`Timed out: ${what}`);
		await sleep(20);
	}
}

async function pins_and_thinking(
	chat: Conversation,
	ask: (text: string) => Promise<void>,
	shows: (...texts: string[]) => Promise<void>,
) {
	await ask('3');
	await shows(pinned_widgets_text);

	if (chat.pinned.length !== 2)
		throw new Error('The tour did not pin two widgets');
	console.log('OK step 3: two widgets pinned');

	await ask('4');
	await shows('Thinking');

	if (!chat.messages.at(-1)?.thinking?.text)
		throw new Error('The tour streamed no thinking');
	console.log('OK step 4: thinking streamed');
}

export async function smoke() {
	const demo = await create_demo();
	const db = open_observability_database();

	try {
		const context = open_context(db).store('offline-demo', 'smoke');

		const chat = new Conversation({
			model: demo.model,
			writer: demo.tools.writer,
			sources: create_local_sources({
				cwd: demo.cwd,
				read: demo.tools.read,
			}),
			views: { run: demo.tools.view_script },
			context: () => context,
		});

		const ui = await testRender(App, {
			width: 100,
			height: 80,
			props: {
				conversation: chat,
				settings: new Settings(open_settings(), 'offline-demo'),
				mode: 'Offline demo',
				welcome: demo.welcome,
			},
		});

		let frame = '';

		const shows = async (...texts: string[]) => {
			const end = Date.now() + 30_000;

			for (;;) {
				try {
					frame = await ui.waitForFrame((f) =>
						texts.every((t) => f.includes(t)),
					);
					break;
				} catch (error) {
					if (Date.now() > end)
						throw new Error(`Timed out: ${texts.join(', ')}`, {
							cause: error,
						});
					await sleep(20);
				}
			}

			if (frame.includes('⚠')) throw new Error(frame);
		};

		let sent = 0;

		const ask = async (text: string) => {
			await ui.mockInput.typeText(text);
			ui.mockInput.pressEnter();
			sent++;
			await wait(() => chat.messages.length === sent * 2, text);
			await wait(() => chat.phase === 'idle', `${text} done`);
		};

		try {
			await shows('Welcome to the offline tour', 'SVARNESS');
			console.log(`OK svelte ${VERSION}, OpenTUI renders the app`);

			await ask('1');
			await shows('Tests per package', 'Tour workspace', 'Tip');
			console.log(
				'OK step 1: Markdown, callout, chart, tree, progress',
			);

			await pins_and_thinking(chat, ask, shows);

			await ask('5');
			await shows('Edited greet.ts');
			const fixed = await readFile(`${demo.cwd}/greet.ts`, 'utf8');

			if (!fixed.includes('Hello, ${name}!'))
				throw new Error('greet.ts was not edited');
			console.log('OK step 5: edit applied');

			await ask('9');
			await shows('workspace-files', 'files under 100 lines');
			console.log(`OK step 9: view compiled into ${view_cache()}`);
		} finally {
			ui.renderer.destroy();
			chat.dispose();
		}

		const { js: dashboard, css } = await build_dashboard();

		if (dashboard.length < 1000 || !css.length)
			throw new Error('Dashboard bundle is empty.');
		console.log(
			`OK observability dashboard: ${(dashboard.length / 1024).toFixed(0)} KiB script, ${(css.length / 1024).toFixed(0)} KiB CSS`,
		);
	} finally {
		db.close();
		await demo.cleanup();
	}
}
