import type { ExtensionJsonObject, ExtensionSession } from 'svarness';
import * as v from 'valibot';

export const patterns = {
	solo: '1 agent handles both files',
	flat: '2 agents, direct assignments',
	shared: '2 agents, room assignments and decision delivery',
	hierarchy: '2 leads with 1 private worker each',
} as const;

export const cases = { split: 'v1', revision: 'v2' } as const;

export type Pattern = keyof typeof patterns;

export type CaseName = keyof typeof cases;

export type Attempt = {
	pattern: Pattern;
	case_name: CaseName;
	attempt: number;
	expected: (typeof cases)[CaseName];
};

export type ScriptedSession = {
	agents: {
		spawn(input: { name: string; task: string }): Promise<string>;
		send(name: string, text: string): Promise<string>;
		list(): readonly { name: string; status: string }[];
		wait(names: string[]): Promise<string>;
	};
	call_tool: ExtensionSession['call_tool'];
};

export const roles = ['api', 'docs'];

const task = (role: string) =>
	`write ${role === 'solo' ? 'both' : role + '.txt'} v1`;

const item = v.object({ item: v.string(), version: v.string() });

const invited = v.object({
	id: v.string(),
	name: v.string(),
	kind: v.string(),
});

async function assign_room(
	call: ScriptedSession['call_tool'],
	revise: boolean,
) {
	const { room, coordinator } = v.parse(
		v.object({ room: v.string(), coordinator: v.string() }),
		JSON.parse(await call('room_create', { name: 'comparison' })),
	);

	const { candidates } = v.parse(
		v.object({ candidates: v.array(invited) }),
		JSON.parse(await call('room_invite', { room })),
	);

	const owners = new Map<string, string>();

	for (const role of roles) {
		const member = candidates.find(
			(c) => c.kind === 'agent' && c.name === role,
		);

		if (!member) throw new Error('Scripted agent unavailable.');
		await call('room_invite', { room, member: member.id });
		owners.set(role, member.id);
	}

	const update = async (change: ExtensionJsonObject) =>
		v.parse(
			item,
			JSON.parse(await call('room_update', { room, ...change })),
		);

	let decision: v.InferOutput<typeof item> | undefined;

	if (revise) {
		const question = await update({
			kind: 'question',
			owner: coordinator,
			text: 'Which revision?',
		});

		decision = await update({
			kind: 'decision',
			...question,
			text: 'revision v1',
		});
	}

	const tasks: string[] = [];
	let dependency = decision?.item;

	for (const [role, owner] of owners) {
		const result = await call('room_assign', {
			room,
			owner,
			task: task(role),
			depends: dependency ? [dependency] : [],
		});

		const { task: id } = v.parse(
			v.object({ task: v.string() }),
			JSON.parse(result),
		);

		tasks.push(id);

		if (revise) dependency = id;
	}

	if (!decision) return;
	const previous = decision;

	return async () => {
		const change = await update({
			kind: 'decision',
			...previous,
			text: 'revision v2',
		});

		const plan = v.parse(
			v.object({
				items: v.array(
					v.object({ id: v.string(), version: v.string() }),
				),
			}),
			JSON.parse(await call('room_plan', { room })),
		);

		for (const id of tasks)
			if (
				!plan.items.some(
					(row) => row.id === id && row.version === change.version,
				)
			)
				throw new Error('Decision did not reach both assignments.');
	};
}

// Only the isolated fixture supplies a session. Never bind this to the user's live chat.
export async function dispatch(
	{ pattern, case_name }: Attempt,
	session: ScriptedSession,
	signal: AbortSignal,
	request: () => void,
) {
	const { agents } = session;
	const names = pattern === 'solo' ? ['solo'] : roles;
	const revise = case_name === 'revision';

	async function settle() {
		// wait can return a single message, not a completion barrier.
		for (;;) {
			request();
			await agents.wait([...names]);
			signal.throwIfAborted();
			const roster = agents.list();

			const states = names.map(
				(name) => roster.find((a) => a.name === name)?.status,
			);

			if (states.some((s) => !s || s === 'failed' || s === 'stopped'))
				throw new Error('Agent did not finish.');

			if (states.every((s) => s === 'idle' || s === 'done')) return;
		}
	}

	const ready =
		pattern === 'hierarchy'
			? 'ready: delegate writes to a private worker named worker'
			: 'ready';

	for (const name of names) {
		request();
		await agents.spawn({ name, task: ready });
	}

	await settle();

	async function send(revision: boolean) {
		for (const name of names) {
			request();
			await agents.send(name, revision ? 'revision v2' : task(name));
		}
	}

	let change: (() => Promise<void>) | undefined;

	if (pattern === 'shared') {
		change = await assign_room((name, input) => {
			request();

			return session.call_tool(name, input);
		}, revise);
	} else {
		await send(false);

		if (revise) change = () => send(true);
	}

	await settle();

	if (change) {
		await change();
		await settle();
	}
}
