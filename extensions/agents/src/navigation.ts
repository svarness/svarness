import type {
	ExtensionView,
	SavedConversation,
	ViewContext,
	ViewNode,
} from 'svarness';
import type { Agent } from './agent.ts';
import { error_text } from './checked-tool.ts';
import type { Team } from './team.ts';

export type Roster = Pick<Team, 'listed' | 'agent' | 'send' | 'stop'>;

type Saved = Pick<SavedConversation, 'id' | 'name'>;

export function agent_row(
	agent: Pick<
		Agent,
		| 'name'
		| 'tool'
		| 'latest_status'
		| 'hand_back'
		| 'status'
		| 'branch'
		| 'finished'
	>,
) {
	const { hand_back } = agent;
	const landed = 'detail' in hand_back && hand_back.detail;

	return {
		id: `live:${agent.name}`,
		name: agent.name,
		status:
			hand_back.phase === 'asking' ? 'needs input' : agent.status,
		detail: agent.tool || landed || agent.latest_status || '',
		branch: agent.branch,
		finished: agent.finished,
	};
}

export function agent_rows(
	team: Roster | undefined,
	saved: readonly Saved[],
) {
	const live = (team?.listed ?? [])
		.map(agent_row)
		.sort(
			(a, b) =>
				Number(b.status === 'needs input') -
				Number(a.status === 'needs input'),
		);

	const by_name = Map.groupBy(saved, (entry) => entry.name);

	function saved_detail(name: string, id: string) {
		const matches = by_name.get(name)!;

		if (matches.length === 1) return '';
		const short = id.slice(0, 8);

		return matches.some((m) => m.id !== id && m.id.startsWith(short))
			? id
			: short;
	}

	return [
		...live,
		...saved
			.values()
			.filter(({ name }) => !team?.agent(name))
			.map(({ id, name }) => ({
				id: `saved:${id}`,
				saved_id: id,
				name,
				status: 'ended',
				detail: saved_detail(name, id),
				finished: true,
			})),
	];
}

type Row = ReturnType<typeof agent_rows>[number];

export function agents_status_text(rows: readonly Row[]) {
	const counts = new Map<string, number>();

	for (const row of rows)
		counts.set(row.status, (counts.get(row.status) ?? 0) + 1);

	const totals = Array.from(
		counts,
		([status, count]) => count + ' ' + status,
	);

	return 'Agents: ' + totals.join('  ');
}

function hint(row?: Row) {
	if (!row) return 'Enter return to parent   Esc cancel';

	if ('saved_id' in row)
		return '↑↓ choose   Enter resume   h hide   Esc cancel';

	return `↑↓ choose   Enter open   ${row.finished ? '' : 'x stop   '}Esc cancel`;
}

export function picker(options: {
	rows(): Row[];
	open(name: string): void;
	resume(id: string): void;
	stop(name: string): void;
	hide(id: string): void;
	parent?: () => void;
	retrace?: string;
	mount(context: ViewContext): () => void;
}): ExtensionView {
	let index = 0;
	let failure = '';

	const items = () => {
		const rows = options.rows().map((row) => ({
			id: row.id,
			label: [
				`${row.name}: ${row.status}`,
				row.detail,
				'branch' in row && row.branch && `⎇ ${row.branch}`,
			]
				.filter(Boolean)
				.join(' │ '),
			row,
			choose: () =>
				'saved_id' in row
					? options.resume(row.saved_id)
					: options.open(row.name),
		}));

		return options.parent
			? [
					{
						id: 'parent',
						label: 'Back to parent session',
						row: undefined,
						choose: options.parent,
					},
					...rows,
				]
			: rows;
	};

	function attempt(action: () => void) {
		failure = '';

		try {
			action();
		} catch (error) {
			failure = error_text(error);
		}
	}

	return {
		title: 'Agents',
		mount(ctx) {
			if (options.retrace) ctx.focus(`live:${options.retrace}`);

			return options.mount(ctx);
		},
		on_key(key, ctx) {
			if (key.kind === 'release' || key.ctrl || key.meta || key.shift)
				return;
			const list = items();
			const row = list.find((item) => item.id === ctx.focused)?.row;

			if (key.name === 'up' || key.name === 'down') {
				const next = list[index + (key.name === 'up' ? -1 : 1)];

				if (next) ctx.focus(next.id);
			} else if (key.name === 'x' && row && !row.finished) {
				attempt(() => options.stop(row.name));
			} else if (key.name === 'h' && row && 'saved_id' in row) {
				attempt(() => options.hide(row.saved_id));
			} else return;

			return true;
		},
		render(ctx) {
			const list = items();

			if (!list.length)
				return {
					type: 'text',
					tone: 'muted',
					content: 'No agents yet.',
				};
			const found = list.findIndex((item) => item.id === ctx.focused);
			index = found < 0 ? Math.min(index, list.length - 1) : found;
			ctx.focus(list[index].id);

			const buttons: ViewNode[] = list.map(
				({ id, label, choose }) => ({
					type: 'button',
					id,
					label,
					on_press: () =>
						attempt(() => {
							choose();
							ctx.close();
						}),
				}),
			);

			const children: ViewNode[] = [
				{ type: 'scroll', grow: 1, children: buttons },
				{
					type: 'text',
					tone: 'muted',
					content: hint(list[index].row),
				},
			];

			if (failure)
				children.push({
					type: 'text',
					tone: 'danger',
					content: failure,
				});

			return { type: 'column', height: '100%', children };
		},
	};
}
