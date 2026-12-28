import type {
	ChildConversation,
	ConversationView,
	ExtensionContext,
	ExtensionFooter,
	ExtensionSlashCommand,
	ExtensionView,
	HarnessApi,
	ViewContext,
} from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { register_agent_ui } from './agent-ui.ts';
import { Agent } from './agent.ts';
import type { Roster } from './navigation.ts';

function setup() {
	const agent = new Agent({
		name: 'fixer',
		status: 'running',
		tool: 'read',
		finished: false,
	} as ChildConversation);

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

	let command!: ExtensionSlashCommand;
	let footer!: () => ExtensionFooter | undefined;
	let start!: (event: { signal: AbortSignal }) => void;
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
	const context_ui = ui as unknown as ExtensionContext['ui'];
	register_agent_ui(
		{
			invalidate() {},
			on: ((_event: string, fn: typeof start) => {
				start = fn;
			}) as HarnessApi['on'],
			register_command: (entry) => {
				command = entry;
			},
			register_footer: (read) => {
				footer = read;
			},
			ui: () => context_ui,
		},
		() => team,
	);
	start({ signal });

	function run(args: string) {
		void command.run(args, {
			ui: context_ui,
			signal,
			after_command(callback) {
				after = callback;
			},
		} as ExtensionContext);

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
	picker().mount?.({ focus } as unknown as ViewContext);
	expect(focus).toHaveBeenCalledWith('live:fixer');
});
