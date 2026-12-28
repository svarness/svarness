import type {
	ChildModels,
	ExtensionTool as ExtraTool,
	ExtensionJsonObject as JsonObject,
	Mail,
} from 'svarness';
import * as v from 'valibot';
import {
	checked_tool,
	string_parameter as string,
} from './checked-tool.ts';
import { peer_id } from './peer/sockets.ts';
import type { ExtensionAgentSupport } from './support.ts';
import type { Team } from './team.ts';

const team_tool_names = {
	spawn: 'agent_spawn',
	send: 'agent_send',
	wait: 'agent_wait',
	stop: 'agent_stop',
	read: 'agent_read',
} as const;

export const peer_tool_names = {
	list: 'session_list',
	send: 'session_send',
	inbox: 'session_inbox',
} as const;

export const tool_names = [
	...Object.values(peer_tool_names),
	...Object.values(team_tool_names),
];

export const bindings = {
	agents: {
		spawn: (input: JsonObject) => ({
			name: team_tool_names.spawn,
			input,
		}),
		send: (to: string, message: string) => ({
			name: team_tool_names.send,
			input: { to, message },
		}),
		wait: (names?: readonly string[], timeout_seconds?: number) => ({
			name: team_tool_names.wait,
			input: {
				...(names !== undefined && { names }),
				...(timeout_seconds !== undefined && { timeout_seconds }),
			},
		}),
		stop: (name: string) => ({
			name: team_tool_names.stop,
			input: { name },
		}),
		read: (id: string) => ({
			name: team_tool_names.read,
			input: { id },
		}),
	},
	peers: {
		list: () => ({ name: peer_tool_names.list, input: {} }),
		send: (to: string, text: string) => ({
			name: peer_tool_names.send,
			input: { to, text },
		}),
		inbox: () => ({ name: peer_tool_names.inbox, input: {} }),
	},
};

const default_wait_seconds = 300;
const max_wait_seconds = 3600;

export const name_schema = v.pipe(
	v.string(),
	v.trim(),
	v.regex(
		/^[A-Za-z0-9][\w-]{0,31}$/u,
		'A name is 1 to 32 letters, digits, - or _.',
	),
);

const text_schema = v.pipe(v.string(), v.trim(), v.minLength(1));

const spawn_schema = (
	agent_tools: ExtensionAgentSupport['agent_tools'],
) =>
	v.object({
		name: name_schema,
		task: text_schema,
		model: v.optional(text_schema),
		thinking: v.optional(text_schema),
		tools: v.optional(v.array(v.picklist(agent_tools))),
		workspace: v.optional(text_schema),
		session_send_to: v.optional(peer_id),
		activity_ref: v.optional(v.string()),
	});

const reply_parameter = string(
	'The message ID to answer, e.g. m3. This routes the reply to its original sender instead of using to.',
);

const send_schema = v.object({
	to: v.optional(name_schema),
	reply_to: v.optional(text_schema),
	message: text_schema,
});

const wait_schema = v.object({
	names: v.optional(v.array(name_schema)),
	timeout_seconds: v.optional(
		v.pipe(v.number(), v.minValue(1), v.maxValue(max_wait_seconds)),
		default_wait_seconds,
	),
});

const stop_schema = v.object({ name: name_schema });
const mailbox_scopes = ['parent', 'workers'] as const;

const read_schema = v.object({
	id: text_schema,
	scope: v.optional(v.picklist(mailbox_scopes)),
});

const post_schema = (
	agent_post_kinds: ExtensionAgentSupport['post_kinds'],
) =>
	v.object({
		reply_to: v.optional(text_schema),
		kind: v.picklist(agent_post_kinds),
		text: text_schema,
		to: v.optional(text_schema),
	});

const roster = (team: Team, names?: readonly string[]) =>
	team.agents
		.filter((agent) => !names?.length || names.includes(agent.name))
		.map(
			(agent) =>
				`${agent.name}: ${agent.status}${agent.latest_status ? ` │ ${agent.latest_status}` : ''}`,
		)
		.join('\n');

const preview_chars = 1500;

export function mail_preview(
	team: Team,
	mail: Mail,
	scope: (typeof mailbox_scopes)[number] | undefined = team.managed
		? 'workers'
		: undefined,
) {
	const { delivered_text } = team.support;

	if (mail.text.length <= preview_chars) return delivered_text(mail);

	const preview = delivered_text({
		...mail,
		text: mail.text.slice(0, preview_chars),
	});

	const { name, input } = bindings.agents.read(mail.id);
	const read = `${name}(${JSON.stringify({ ...input, scope })})`;

	return `${preview}…\n[${preview_chars} of ${mail.text.length} characters. ${read} returns the rest.]`;
}

function full_text(
	mail: Mail,
	{ with_commands }: ExtensionAgentSupport,
) {
	const labels = [
		`${mail.id}: ${mail.kind} from ${mail.from} to ${mail.to}`,
		mail.reply_to && `in reply to ${mail.reply_to}`,
		new Date(mail.time).toISOString(),
	];

	const deliveries = mail.deliveries
		.map(({ recipient, outcome }) => `${recipient}: ${outcome}`)
		.join(' • ');

	return with_commands(
		`${labels.filter(Boolean).join(' • ')}${deliveries ? ` │ ${deliveries}` : ''}\n${mail.text}`,
		mail,
	);
}

const read_tool = (team: Team, name?: string) =>
	checked_tool(
		team_tool_names.read,
		'Read a team message by ID, including saved history. Returns its full text, reply link and delivery outcomes.',
		{
			properties: {
				id: string('The id, e.g. m3.'),
				...(name && {
					scope: {
						type: 'string',
						enum: mailbox_scopes,
						description:
							'Use parent for your coordinator and siblings, workers for your own agents. IDs are local to each team.',
					},
				}),
			},
			required: ['id'],
		},
		read_schema,
		({ id, scope }) => {
			const parent =
				scope !== 'workers' ? team.mailbox.get(id) : undefined;

			const worker =
				name && scope !== 'parent'
					? team.workers(name)?.mailbox.get(id)
					: undefined;

			if (parent && worker)
				throw new Error(
					`Both mailboxes contain ${id}. Choose scope parent or workers.`,
				);
			const mail = parent ?? worker;

			if (!mail) throw new Error(`There is no message ${id}.`);

			return full_text(mail, team.support);
		},
	);

const place_text = (
	agent: { branch?: string; sandbox?: string },
	managed: boolean,
) => {
	if (agent.sandbox) {
		return ` in a ${agent.sandbox} sandbox, for untrusted code or a network policy. Your keys never enter it. Changes come back on branch ${agent.branch} when it is stopped`;
	}

	if (agent.branch)
		return ` in a worktree, on branch ${agent.branch}`;

	return managed
		? ' in your current workspace'
		: ' on this machine, in this checkout';
};

function workspace_parameter(team: Team): JsonObject {
	const sandboxes = team.sandbox_providers;

	const places = [
		'here',
		...(team.worktrees ? ['worktree'] : []),
		...sandboxes,
	];

	if (places.length < 2) return {};

	const described = [
		'here (default): your current workspace.',
		team.worktrees &&
			'worktree: a git worktree with its own branch, so its edits do not touch this checkout; its extension tools are left out.',
		sandboxes.length &&
			`A sandbox provider id: ${team.sandbox_text} Stop it with ${team_tool_names.stop} when its work is done: that brings its changes back and deletes the sandbox.`,
		'When an agent in a worktree or sandbox finishes with commits, svarness opens a pull request for its branch when it can, and otherwise asks the user whether to merge it; you are told which. Do not merge or push the branch yourself.',
	];

	return {
		workspace: {
			type: 'string',
			enum: places,
			description: described.filter(Boolean).join(' '),
		},
	};
}

const spawn_tool = (team: Team, choices: string | undefined) =>
	checked_tool(
		team_tool_names.spawn,
		`Start an agent: a separate conversation that works on a task in the background, with this session's tools. Returns at once. Messages, questions and results arrive automatically, even after you end your turn. Continue independent work. When none remains, end your turn instead of calling ${team_tool_names.wait}. Give it a self-contained task: it does not see this conversation. ${choices ?? 'It uses your model and thinking level.'}`,
		{
			properties: {
				name: string('A short unique name, e.g. tests or docs.'),
				task: string('What it should do and report back.'),
				...(choices && {
					model: string(
						'provider/model or a model id of the current provider. Default: yours.',
					),
					thinking: string('A thinking level. Default: yours.'),
				}),
				tools: {
					type: 'array',
					items: {
						type: 'string',
						enum: [...team.support.agent_tools],
					},
					description:
						'Your tools it keeps beyond reading: write (file edits), shell, views, recall, extensions. Default: all.',
				},
				...(team.activity && {
					activity_ref: string(
						'Opaque activity reference supplied by the task. Shares the first turn’s start and outcome, not the agent name or task text.',
					),
				}),
				...(team.delegate && {
					session_send_to: string(
						`Full live session ID delegated to this agent for direct messages. Gives only this agent ${peer_tool_names.send} for that destination.`,
					),
				}),
				...workspace_parameter(team),
			},
			required: ['name', 'task'],
		},
		spawn_schema(team.support.agent_tools),
		async (
			{ session_send_to, activity_ref, ...spec },
			signal,
			call,
		) => {
			if (!choices && (spec.model || spec.thinking))
				throw new Error(
					'This session cannot choose a model for an agent.',
				);

			if (session_send_to && !team.delegate)
				throw new Error(
					'Session messaging is not available to this team.',
				);

			const send = session_send_to
				? team.delegate?.(spec.name, session_send_to)
				: undefined;

			const activity = activity_ref
				? team.activity?.(activity_ref)
				: undefined;

			const agent = await team.open({ ...spec, call }, signal, {
				send,
				activity,
			});

			return [
				`Agent ${agent.name} is ${agent.status}${place_text(agent, team.managed)}.`,
				...agent.notes,
			].join('\n');
		},
	);

const wait_tool = (team: Team) =>
	checked_tool(
		team_tool_names.wait,
		`Wait for an agent's message, question or result only if you must act on it in the current turn. If you're just waiting for a reply, end your turn. The reply starts a new turn automatically. Returns empty at the timeout or when the selected agents and their workers have no pending work. Messages it returns are not delivered again.`,
		{
			properties: {
				names: {
					type: 'array',
					items: { type: 'string' },
					description: 'The agents to wait for. Default: all.',
				},
				timeout_seconds: {
					type: 'number',
					description: `Default ${default_wait_seconds}, at most ${max_wait_seconds}.`,
				},
			},
		},
		wait_schema,
		async ({ names, timeout_seconds }, signal) => {
			const mail = await team.wait(
				names,
				timeout_seconds * 1000,
				signal,
			);

			const now = roster(team, names);

			return mail.length
				? `${mail.map((m) => team.support.with_commands(mail_preview(team, m), m)).join('\n\n')}\n\nAgents:\n${now}`
				: `No team message${signal.aborted ? '' : ` within ${timeout_seconds} s`}.\n\nAgents:\n${now || 'none'}`;
		},
	);

export function coordinator_tools(
	team: Team,
	models?: ChildModels,
): ExtraTool[] {
	return [
		spawn_tool(
			team,
			models &&
				`model: provider/model of a provider the user is signed in to (${models.providers.join(', ') || 'none found yet'}); default ${models.provider || 'the first signed in'}/${models.model || 'unset'}. thinking: ${models.thinking.join(', ')}; a model clamps it to a level it accepts. Default: yours.`,
		),
		checked_tool(
			team_tool_names.send,
			"Send an agent a message: a running agent gets it after its current tool call, an idle one starts a new turn with it. Use it to answer an agent's question or to steer it.",
			{
				properties: {
					to: string("The agent's name. Omit when using reply_to."),
					reply_to: reply_parameter,
					message: string('The message.'),
				},
				required: ['message'],
			},
			send_schema,
			({ to, message, reply_to }) => {
				const mail = team.send(to, message, reply_to);

				return `Sent to ${mail.to}, which is ${team.agent(mail.to)!.status} (${mail.id}).`;
			},
		),
		wait_tool(team),
		checked_tool(
			team_tool_names.stop,
			'Stop an agent: ends its turn, or takes it out of the queue.',
			{
				properties: { name: string("The agent's name.") },
				required: ['name'],
			},
			stop_schema,
			({ name }) => {
				team.stop(name);

				return `Stopping ${name}.`;
			},
		),
		...(!team.managed ? [read_tool(team)] : []),
	];
}

export function agent_own_tools(
	team: Team,
	name: string,
): ExtraTool[] {
	return [
		checked_tool(
			'post',
			`You are agent ${JSON.stringify(name)}. Your final reply goes to your immediate coordinator unless the current request specifies a different reply destination. Use post with that team, ${team_tool_names.send} with your own workers. Summarise worker findings for your coordinator. Use message for a handoff, message with reply_to to answer a specific question, question to ask for a reply. Both wake the recipient. For quiet progress use status without to. An addressed status is sent as a message.`,
			{
				properties: {
					kind: {
						type: 'string',
						enum: [...team.support.post_kinds],
					},
					text: string('The message.'),
					reply_to: reply_parameter,
					to: string(
						`An agent's name, "${team.support.coordinator}" (default for messages and questions), or "${team.support.everyone}" for the coordinator and all other live agents. Omit for quiet status.`,
					),
				},
				required: ['kind', 'text'],
			},
			post_schema(team.support.post_kinds),
			(post) => {
				const mail = team.post(name, post);

				if (
					mail.deliveries.some(
						({ outcome }) => outcome === 'unconfirmed',
					)
				)
					return `Recorded ${mail.kind} ${mail.id} for ${mail.to}. Delivery to the coordinator is unconfirmed.`;

				return mail.kind === 'status'
					? `Updated status ${mail.id}. Nobody was notified.`
					: `Sent ${mail.kind} ${mail.id} to ${mail.to}.`;
			},
		),
		read_tool(team, name),
	];
}
