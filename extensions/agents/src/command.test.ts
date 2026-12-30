import type {
	ConversationView,
	ExtensionEvents,
	ExtensionFooter,
	ExtensionView,
} from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { register_agent_ui, type PickerCommand } from './agent-ui.ts';
import { Agent } from './agent.ts';
import type { Roster } from './navigation.ts';

function setup() {
	const agent = new Agent({
		name: 'fixer',
		status: 'running',
		tool: 'read',
		finished: false,
		task: 'fix',
		active: true,
		accepts_messages: true,
		transcript: [],
		report: { text: '' },
		closed: Promise.resolve(),
		deliver: vi.fn(),
		run: vi.fn(),
		stop: vi.fn(),
		finish: vi.fn(),
		dispose: vi.fn(),
	});

	const listed = [agent];

	const team: Roster = {
		listed,
		agent: (name) => listed.find((a) => a.name === name),
		stop: vi.fn(),
		send: vi.fn(),
	};

	let saved = [
		{
			name: 'Docs',
			id: 'a1',
			hide: () => {
				saved = [];

				return true;
			},
		},
	];

	let command!: PickerCommand;
	let footer!: () => ExtensionFooter | undefined;
	const events: Partial<ExtensionEvents> = {};
	let spec!: ExtensionView;
	let view: ConversationView | undefined;
	let after!: () => void;

	const ui = {
		saved_conversations: () => saved,
		parent_conversation: () => undefined,
		resume_conversation: vi.fn(),
		view_conversation: (target?: ConversationView) => {
			view = target;
		},
		view: async (picker: ExtensionView) => {
			spec = picker;
		},
	};

	const signal = new AbortController().signal;
	register_agent_ui(
		{
			invalidate() {},
			on(event, handler) {
				events[event] = handler;
			},
			register_command: (entry) => {
				command = entry;
			},
			register_footer: (read) => {
				footer = read;
			},
			ui: () => ui,
		},
		() => team,
	);
	void events.session_start!({
		id: 'owner',
		workspace: '/project',
		reason: 'new',
		signal,
	});

	function run(args: string) {
		command.run(args, {
			ui,
			after_command(callback) {
				after = callback;
			},
		});

		return after;
	}

	return {
		team,
		listed,
		agent,
		ui,
		run,
		footer,
		view: () => view,
		picker: () => spec,
		complete: (prefix: string) =>
			command.get_argument_completions!(prefix, ui),
	};
}

test('/agents lists the current team before saved conversations, with live names taking precedence', () => {
	const { complete, listed, ui } = setup();
	expect(complete('')).toEqual([
		{ id: 'fixer', label: 'fixer', description: 'running: read' },
		{ id: 'Docs', label: 'Docs', description: 'ended' },
	]);
	expect(complete('Fi')).toMatchObject([{ id: 'fixer' }]);
	expect(complete('ixe')).toEqual([]);
	expect(complete('fixer')).toEqual([]);
	ui.saved_conversations()[0].name = 'fixer';
	expect(complete('')).toHaveLength(1);
	listed.pop();
	expect(complete('')).toMatchObject([
		{ id: 'fixer', description: 'ended' },
	]);
	ui.saved_conversations()[0].hide();
	expect(complete('')).toEqual([]);
});

test('/agents resumes the saved ID after the command finishes', () => {
	const { run, ui } = setup();
	const finish = run('Docs');
	expect(ui.resume_conversation).not.toHaveBeenCalled();
	finish();
	expect(ui.resume_conversation).toHaveBeenCalledWith('a1');
	expect(run('nobody')).toThrow('no agent named nobody');
});

test('/agents opens the picker for ambiguous saved names unless a live agent matches', () => {
	const { run, ui, view, picker, agent } = setup();
	const saved = ui.saved_conversations();
	saved.push({ ...saved[0], id: 'a2' });
	run('Docs')();
	expect(ui.resume_conversation).not.toHaveBeenCalled();
	expect(picker().title).toBe('Agents');

	for (const entry of saved) entry.name = 'fixer';
	run('fixer')();
	expect(view()?.child).toBe(agent.child);
});

test('the footer opens the picker, and Escape from a live view retraces to the agent above the saved rows', () => {
	const { run, agent, view, team, picker, footer } = setup();
	expect(footer()?.text).toBe('Agents: 1 running  1 ended');
	footer()?.click();
	expect(picker().title).toBe('Agents');
	run('fixer')();
	expect(view()?.child).toBe(agent.child);
	view()?.send('again');
	expect(team.send).toHaveBeenCalledWith('fixer', 'again');
	view()?.back();
	const focus = vi.fn();
	picker().mount?.({
		focus,
		focused: undefined,
		width: 80,
		height: 24,
		signal: new AbortController().signal,
		refresh: vi.fn(),
		close: vi.fn(),
	});
	expect(focus).toHaveBeenCalledWith('live:fixer');
});
