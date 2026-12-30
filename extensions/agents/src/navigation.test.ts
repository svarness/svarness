import type { ViewContext, ViewNode } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { agent_row, agent_rows, picker } from './navigation.ts';

const source = {
	name: 'fixer',
	tool: undefined,
	status: 'running',
	finished: false,
	hand_back: { phase: 'working' },
} as const;

test('the current tool takes precedence over a landing notice and recent status', () => {
	const progress = { ...source, latest_status: 'half way' };

	const landed = {
		...progress,
		hand_back: {
			phase: 'merged',
			detail: 'merged',
			result: { kept: true, branch: 'b', commits: 1, diffstat: '' },
		},
	} as const;

	expect(agent_row(source).detail).toBe('');
	expect(agent_row(progress).detail).toBe('half way');
	expect(agent_row(landed).detail).toBe('merged');
	expect(agent_row({ ...landed, tool: 'read' }).detail).toBe('read');
});

function menu(
	rows: ReturnType<typeof agent_rows>,
	parent?: () => void,
) {
	const handlers = {
		parent,
		open: vi.fn(),
		stop: vi.fn(),
		resume: vi.fn(),
		hide: vi.fn(),
	};

	const spec = picker({
		...handlers,
		rows: () => rows,
		mount: () => () => {},
	});

	let focused: string | undefined;

	const ctx: ViewContext = {
		width: 40,
		height: 24,
		signal: new AbortController().signal,
		get focused() {
			return focused;
		},
		focus(id) {
			focused = id;
		},
		close: vi.fn(),
		refresh() {},
	};

	function render() {
		const nodes: ViewNode[] = [];

		function visit(node: ViewNode) {
			nodes.push(node);

			if ('children' in node) node.children.forEach(visit);
		}

		visit(spec.render(ctx));

		return nodes;
	}

	function key(name: string) {
		const selected = render().find((node) => node.id === focused);

		if (name === 'return' && selected?.type === 'button')
			void selected.on_press();
		else
			spec.on_key?.(
				{
					name,
					ctrl: false,
					meta: false,
					shift: false,
					kind: 'press',
				},
				ctx,
			);

		return render();
	}

	return { ...handlers, key, render, ctx };
}

test('focus follows a reordered live agent and clamps when the selection disappears', () => {
	const first = agent_row(source);
	const rows = [first, agent_row({ ...source, name: 'audit' })];
	const view = menu(rows);
	view.render();
	rows.unshift(
		agent_row({
			...source,
			name: 'urgent',
			hand_back: {
				phase: 'asking',
				result: { kept: true, branch: 'b', commits: 1, diffstat: '' },
			},
		}),
	);
	expect(view.render()).toContainEqual(
		expect.objectContaining({ label: 'urgent: needs input' }),
	);
	view.key('x');
	expect(view.stop).toHaveBeenCalledWith('fixer');
	view.key('down');
	expect(view.ctx.focused).toBe('live:audit');
	rows.pop();
	view.render();
	view.key('return');
	expect(view.open).toHaveBeenCalledWith('fixer');
});

test('saved conversations can be hidden or resumed by ID, not stopped; errors leave the picker open', () => {
	const rows = agent_rows(undefined, [{ name: 'Docs', id: 'a1' }]);
	const view = menu(rows);
	expect(view.key('x')).toContainEqual(
		expect.objectContaining({
			content: expect.stringContaining('Enter resume   h hide'),
		}),
	);
	expect(view.stop).not.toHaveBeenCalled();
	view.key('h');
	expect(view.hide).toHaveBeenCalledWith('a1');
	view.resume.mockImplementationOnce(() => {
		throw new Error('Still running');
	});
	expect(view.key('return')).toContainEqual(
		expect.objectContaining({ content: 'Still running' }),
	);
	expect(view.ctx.close).not.toHaveBeenCalled();
	view.key('return');
	expect(view.resume).toHaveBeenCalledWith('a1');
	expect(view.ctx.close).toHaveBeenCalledOnce();
});

test('the picker distinguishes repeated names and resumes the selected full ID', () => {
	const rows = agent_rows(undefined, [
		{ name: 'Docs', id: '12345678-a' },
		{ name: 'Docs', id: '12345678-b' },
		{ name: 'Docs', id: '87654321-c' },
		{ name: 'API', id: '87654321-d' },
	]);

	const view = menu(rows);
	expect(
		view
			.render()
			.flatMap((node) =>
				node.type === 'button' ? [node.label] : [],
			),
	).toEqual([
		'Docs: ended │ 12345678-a',
		'Docs: ended │ 12345678-b',
		'Docs: ended │ 87654321',
		'API: ended',
	]);
	view.key('down');
	view.key('down');
	view.key('return');
	expect(view.resume).toHaveBeenCalledWith('87654321-c');
});

test('the parent is reachable without any children and cannot be hidden or stopped', () => {
	const parent = vi.fn();
	const view = menu([], parent);

	for (const key of ['up', 'down', 'x', 'h', 'return']) view.key(key);
	expect(parent).toHaveBeenCalledOnce();
	expect(view.hide).not.toHaveBeenCalled();
	expect(view.stop).not.toHaveBeenCalled();
});
