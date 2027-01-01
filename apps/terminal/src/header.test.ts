import { brand_text, themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, onTestFinished, test } from 'vite-plus/test';
import Header from './header.svelte';
import { retry_frame_waits } from './test/frames.ts';

async function row(width: number, label: string) {
	const ui = retry_frame_waits(
		await testRender(Header, {
			width,
			height: 1,
			props: { theme: themes[0], label },
		}),
	);

	onTestFinished(async () => ui.dispose());
	await ui.renderOnce();

	return ui.captureCharFrame().split('\n')[0].trimEnd();
}

test('the header shows the brand on the left and the model on the right', async () => {
	const wide = await row(80, 'DeepSeek V4.1 Flash');

	expect(wide).to_start_with(`${brand_text} `);
	expect(wide).to_end_with('DeepSeek V4.1 Flash');
});

test('a narrow terminal clips the model name but keeps the brand', async () => {
	const narrow = await row(40, 'DeepSeek V4.1 Flash Ultra-fast');

	expect(narrow).to_start_with(`${brand_text} `);
	expect(narrow).toContain('…');
	expect(narrow.length).toBeLessThanOrEqual(40);
});
