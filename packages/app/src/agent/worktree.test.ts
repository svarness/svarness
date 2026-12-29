import { memory_writer } from '@svarness/core/testing';
import { expect, test } from 'vite-plus/test';
import { child_options } from './ports.ts';

const model = { async reply() {} };

function workspace() {
	return {
		place: { repo: '/repo', root: '/remote', user_folder: '/home' },
		writer: memory_writer().writer,
		shell: {
			cwd: '/remote',
			async run() {
				throw new Error('Unexpected command');
			},
		},
		tools: {
			read: async () => '',
			list: async () => '',
			codemode: async () => '',
		},
		views: { run: async () => null },
	};
}

test('an isolated workspace replaces every permitted port without granting missing ones', () => {
	const own = workspace();
	const asked: unknown[] = [];

	const parent = {
		model,
		writer: memory_writer().writer,
		shell: workspace().shell,
	};

	const options = child_options(
		parent,
		{ name: 'a' },
		({ tools, place }) => {
			asked.push({ tools, place });

			return parent.model;
		},
		own,
	);

	expect(options.writer).toBe(own.writer);
	expect(options.shell).toBe(own.shell);
	expect(options.views).toBeUndefined();
	expect(asked).toEqual([{ tools: own.tools, place: own.place }]);
	expect(options.extra_tools?.()).toEqual([]);
});

test('children inherit shareable tools only in the parent checkout', () => {
	const tool = {
		name: 'x',
		description: '',
		parameters: {},
		run: async () => ({ text: '' }),
	};

	const parent = {
		model,
		extra_tools: () => [
			tool,
			{ ...tool, name: 'local', inherit: false },
		],
	};

	expect(child_options(parent, { name: 'a' }).extra_tools!()).toEqual(
		[tool],
	);
	expect(
		child_options(parent, {
			name: 'a',
			inherit_tool: (name) => name !== 'x',
		}).extra_tools!(),
	).toEqual([]);
	expect(
		child_options(parent, { name: 'a' }, undefined, workspace())
			.extra_tools!(),
	).toEqual([]);
});
