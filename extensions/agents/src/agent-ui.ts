import type {
	ExtensionContext,
	ExtensionSlashCommand,
	HarnessApi,
	ViewContext,
} from 'svarness';
import {
	agent_rows,
	agents_status_text,
	picker,
	type Roster,
} from './navigation.ts';

export type AgentUi = Pick<
	ExtensionContext['ui'],
	| 'view'
	| 'saved_conversations'
	| 'resume_conversation'
	| 'view_conversation'
	| 'parent_conversation'
>;

export type PickerCommand = Pick<
	ExtensionSlashCommand,
	'description' | 'get_argument_completions'
> & {
	name: 'agents';
	run(
		args: string,
		ctx: Pick<ExtensionContext, 'after_command'> & { ui: AgentUi },
	): void;
};

export function agent_argument(args: string) {
	const name = args.trim();

	if (/\s/.test(name)) throw new Error('Usage: /agents [name]');

	return name || undefined;
}

export type AgentUiApi = Pick<
	HarnessApi,
	'on' | 'invalidate' | 'register_footer'
> & {
	ui(signal: AbortSignal): AgentUi;
	register_command(command: PickerCommand): void;
};

export function register_agent_ui(
	api: AgentUiApi,
	current: () => Roster | undefined,
) {
	let session: AbortSignal | undefined;
	let viewing: string | undefined;
	let mounted: ViewContext | undefined;

	api.on('session_start', ({ signal }) => {
		session = signal;
		viewing = undefined;
		api.invalidate();
	});

	function open(ui: AgentUi, name: string) {
		const team = current();
		const agent = team?.agent(name);

		if (!agent || !team) {
			const matches = ui
				.saved_conversations()
				.filter((entry) => entry.name === name);

			if (!matches.length)
				throw new Error(`There is no agent named ${name}.`);

			if (matches.length > 1) return browse(ui);
			ui.resume_conversation(matches[0].id);

			return;
		}

		ui.view_conversation({
			child: agent.child,
			branch: agent.branch,
			hint: 'Enter sends to agent   Esc agents',
			send(text) {
				if (agent.finished)
					throw new Error(
						`Agent ${name} is ${agent.status}; it cannot be messaged.`,
					);
				team.send(name, text);
			},
			back() {
				viewing = undefined;
				browse(ui, name);
			},
		});
		viewing = name;
	}

	function browse(ui: AgentUi, retrace?: string) {
		const live = viewing || retrace;
		const parent = live ? undefined : ui.parent_conversation();
		void ui.view?.(
			picker({
				rows: () => agent_rows(current(), ui.saved_conversations()),
				open: (name) => open(ui, name),
				resume: (id) => ui.resume_conversation(id),
				stop: (name) => current()?.stop(name),
				hide: (id) =>
					ui
						.saved_conversations()
						.find((entry) => entry.id === id)
						?.hide(),
				retrace,
				parent: live
					? () => {
							viewing = undefined;
							ui.view_conversation();
						}
					: parent
						? () => {
								if (ui.parent_conversation() === parent)
									ui.resume_conversation(parent);
							}
						: undefined,
				mount(ctx) {
					mounted = ctx;

					return () => {
						if (mounted === ctx) mounted = undefined;
					};
				},
			}),
		);
	}

	api.register_footer(() => {
		if (!session || session.aborted) return;
		const ui = api.ui(session);
		const rows = agent_rows(current(), ui.saved_conversations());

		if (rows.length)
			return {
				text: agents_status_text(rows),
				click: () => browse(ui),
			};
	});

	api.register_command({
		name: 'agents',
		description: 'Browse agents, or open one by name',
		get_argument_completions(prefix, context) {
			const query = prefix.toLowerCase();

			return agent_rows(
				current(),
				context?.saved_conversations() ?? [],
			)
				.filter(
					({ name }) =>
						name !== prefix && name.toLowerCase().startsWith(query),
				)
				.map(({ name, status, detail }) => ({
					id: name,
					label: name,
					description: detail ? `${status}: ${detail}` : status,
				}));
		},
		run(args, ctx) {
			const name = agent_argument(args);
			ctx.after_command(() =>
				name ? open(ctx.ui, name) : browse(ctx.ui),
			);
		},
	});

	return () => mounted?.refresh();
}
