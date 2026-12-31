import type { ExtensionContext } from 'svarness';
import { publish_plan } from '../delivery.ts';
import { member_label, message_option } from '../room/view.ts';
import type {
	PlanChange,
	RoomHost,
	RoomPost,
	RoomRecord,
	RoomWatch,
} from '../types.ts';
import {
	can_decide,
	decision_change,
	goal_change,
	question_change,
} from './change.ts';
import {
	affected_tasks,
	plan_rows,
	room_plan,
	type PlanItem,
} from './index.ts';

type PlanUI = ExtensionContext['ui'];

const plan_actions = [
	{ id: 'goal', label: 'Set goal' },
	{ id: 'task', label: 'Assign task' },
	{ id: 'question', label: 'Open question' },
	{ id: 'decide', label: 'Resolve or change a decision' },
	{ id: 'revise', label: 'Review or revise a task' },
];

const plan_option = (item: PlanItem) => ({
	id: item.id,
	label: item.latest.text,
	description: item.kind,
});

async function task_dependencies(
	ui: PlanUI,
	items: Map<string, PlanItem>,
	task?: PlanItem,
) {
	const downstream = task
		? affected_tasks(items, { ...task, item: task.id })
		: new Set<string>();

	const choices = [...items.values()].filter(
		(item) =>
			item.kind !== 'goal' &&
			item.id !== task?.id &&
			!downstream.has(item.id),
	);

	const selected = new Set(task?.depends);

	while (choices.length) {
		const key = await ui.panel({
			kind: 'pick',
			title: 'Dependencies: select then Done',
			options: [
				{ id: 'done', label: 'Done' },
				...choices.map((item) => ({
					...plan_option(item),
					label:
						(selected.has(item.id) ? '✓ ' : '') + item.latest.text,
				})),
			],
		});

		if (!key) return;

		if (key === 'done') break;

		if (!selected.delete(key)) selected.add(key);
	}

	return [...selected];
}

async function plan_source(
	ui: PlanUI,
	posts: RoomPost[],
	previous?: PlanItem,
) {
	const versions = new Set(previous?.versions.map((post) => post.id));

	const choices = posts.filter((post) => {
		if (post.metadata) return false;

		if (!previous) return true;

		if (!post.reply_to || !versions.has(post.reply_to)) return false;
		versions.add(post.id);

		return true;
	});

	if (!choices.length) return 'write';

	return ui.panel({
		kind: 'pick',
		title: previous
			? 'Use a reply or write a change'
			: 'Use a room post or write a proposal',
		options: [
			...choices.reverse().map(message_option),
			{ id: 'write', label: 'Write new text' },
		],
	});
}

async function plan_change(
	ui: PlanUI,
	room: RoomRecord,
	items: Map<string, PlanItem>,
	action: string,
): Promise<PlanChange | undefined> {
	if (action === 'goal') return goal_change(items);
	let previous: PlanItem | undefined;

	if (action === 'decide' || action === 'revise') {
		const deciding = action === 'decide';

		const options = items
			.values()
			.filter((item) =>
				deciding ? can_decide(item) : item.kind === 'task',
			)
			.map(plan_option)
			.toArray();

		if (!options.length)
			throw new Error(
				deciding
					? 'Open a plan question first.'
					: 'Assign a task first.',
			);

		const id = await ui.panel({
			kind: 'pick',
			title: deciding ? 'Choose question or decision' : 'Choose task',
			options,
		});

		if (!id) return;
		previous = items.get(id)!;

		if (deciding) return decision_change(previous);
	}

	const owner = await ui.panel({
		kind: 'pick',
		title: 'Choose owner',
		options: room.members.map((member) => ({
			id: member.id,
			label: member_label(member),
		})),
	});

	if (!owner) return;

	if (action === 'question') return question_change(owner);
	const depends = await task_dependencies(ui, items, previous);

	if (depends)
		return { kind: 'task', item: previous?.id, owner, depends };
}

export async function plan_command(
	host: RoomHost,
	room: RoomRecord,
	args: string,
	ctx: ExtensionContext,
	watch: RoomWatch,
) {
	const { ui, signal } = ctx;
	const history = () => host.store.history(room.id);

	if (!args) {
		await ui.panel({
			kind: 'feed',
			title: 'Shared plan › ' + room.name,
			empty: 'Start with /room plan edit',
			subscribe: (publish) =>
				watch((current) =>
					publish(
						current?.id === room.id
							? plan_rows(current, history())
							: undefined,
					),
				),
		});

		return;
	}

	const [verb] = args.split(/\s+/, 1);

	const action =
		verb === 'edit'
			? await ui.panel({
					kind: 'pick',
					title: 'Update plan',
					options: plan_actions,
				})
			: verb;

	if (!action) return;
	const option = plan_actions.find((row) => row.id === action);

	if (!option) return 'Use /room plan edit to choose a change.';
	const posts = history();
	const plan = room_plan(posts);
	const { items } = plan;
	const change = await plan_change(ui, room, items, action);

	if (!change || signal.aborted) return;
	const previous = change.item ? items.get(change.item) : undefined;
	let text = args.slice(verb.length).trim();
	let reply_to = previous?.latest.id;

	if (!text) {
		const source = await plan_source(ui, posts, previous);

		if (!source) return;

		if (source === 'write') {
			text =
				(
					await ui.panel({
						kind: 'input',
						title: option.label,
						value:
							previous?.kind === change.kind
								? previous.latest.text
								: undefined,
					})
				)?.trim() ?? '';
		} else {
			reply_to = source;
			text = posts.find((post) => post.id === source)!.text;
		}
	}

	if (!text || signal.aborted) return;

	const { delivery } = await publish_plan(
		host,
		room,
		plan,
		{ change, text, reply_to },
		signal,
	);

	return ['Plan updated: ' + change.kind, delivery]
		.filter(Boolean)
		.join('\n');
}
