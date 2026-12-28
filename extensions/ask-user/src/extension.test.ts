import type { ExtensionTool } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import register_questions from './extension.ts';

const form = { max_options: 5, max_questions: 3 };

function registered(interactive: boolean) {
	const tools: ExtensionTool[] = [];

	register_questions({
		interactive,
		helpers: {
			form: { ...form, parse: vi.fn(), selection: vi.fn() },
		},
		ui: vi.fn(),
		register_tool(tool) {
			tools.push(tool);
		},
	});

	return tools;
}

test('print sessions do not offer questions', () => {
	expect(registered(false)).toEqual([]);
});

test('the advertised limits for single and grouped choices come from the host form', () => {
	const [tool] = registered(true);
	expect(tool.name).toBe('ask_user');
	expect(tool.description).toContain(`2 to ${form.max_questions}`);
	const options = { maxItems: form.max_options };
	expect(tool.parameters).toMatchObject({
		properties: {
			options,
			questions: {
				maxItems: form.max_questions,
				items: { properties: { options } },
			},
		},
	});
});
