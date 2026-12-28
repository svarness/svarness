import type { ViewAction, ViewNode } from 'svarness';
import { room_activity, type MemberActivity } from './activity.ts';
import { conversation } from './room/conversation.ts';
import {
	button,
	display_name,
	fit,
	heading,
	text,
	type Tone,
} from './room/layout.ts';
import { compact_id } from './room/view.ts';
import type { RoomParticipant } from './types.ts';
import type { Workspace } from './workspace.ts';

function peer_name(state: Workspace, peer: RoomParticipant) {
	const member = state.room?.members.find((m) => m.id === peer.id);

	return peer.name === 'Untitled' && member
		? '@' + member.alias
		: peer.name;
}

function navigation(
	state: Workspace,
	width: number,
	members: MemberActivity[],
): ViewNode {
	const { rooms, room, page, self, live, collapsed } = state;
	const items: ViewNode[] = [heading('  Collaboration')];
	let room_unread = 0;
	let direct_unread = 0;

	for (const [id, badge] of state.unread) {
		if (id.startsWith('room:')) room_unread += badge.count;

		if (id.startsWith('direct:')) direct_unread += badge.count;
	}

	// Leave space for the scrollbar and the host's focus and disclosure markers.
	const label_width = width - 5;

	function section(
		id: string,
		title: string,
		summary: string,
		unread = 0,
	) {
		const open = !collapsed.has(id);
		const children: ViewNode[] = [];
		const hint = title + ': ' + summary;
		let label = open || hint.length > label_width ? title : hint;

		if (unread) {
			const badge = ': ' + unread + ' new';
			label = fit(title, label_width - badge.length) + badge;
		}

		items.push(text(''), {
			type: 'section',
			id: 'section:' + id,
			label,
			open,
			on_toggle(next) {
				if (next) collapsed.delete(id);
				else collapsed.add(id);
			},
			children,
		});

		return children;
	}

	function choice(
		id: string,
		name: string,
		press: ViewAction,
		detail?: string,
		suffix = '',
	): ViewNode {
		const unseen = state.unread.get(id)?.count;
		const badge = unseen ? ' (' + unseen + ')' : '';
		const indent = 4;
		const space = width - indent - 3;
		const available = space - badge.length;

		const stacked =
			name.length + suffix.length > available &&
			suffix.startsWith(' • ');

		const value = stacked
			? name
			: fit(name, available - suffix.length) + suffix;

		const label = fit(value, available) + badge;
		const lines = [button(id, label, press, !!detail)];

		if (stacked)
			lines.push(
				text('    ' + fit(suffix.slice(3), space - 2), 'muted'),
			);

		if (detail)
			lines.push(text('    ' + fit(detail, space - 2), 'muted'));

		return {
			type: 'row',
			id: 'row:' + id,
			children: [
				{
					...text(
						detail ? lines.map(() => '  │').join('\n') : '',
						'accent',
					),
					width: indent,
				},
				{ type: 'column', grow: 1, width: 0, children: lines },
			],
		};
	}

	const channels = section(
		'rooms',
		'Rooms',
		'Shared posts',
		room_unread,
	);

	const room_names = Map.groupBy(rooms, (r) => r.name);

	for (const item of rooms) {
		const duplicate = room_names.get(item.name)!.length > 1;

		const selected =
			item.id === room?.id && page.kind !== 'direct' && !state.member;

		const count = item.members.length;
		channels.push(
			choice(
				'room:' + item.id,
				'# ' + item.name,
				() => state.select(item.id),
				selected
					? count + (count === 1 ? ' member' : ' members')
					: undefined,
				duplicate ? ' • ' + compact_id(item.id) : '',
			),
		);
	}

	channels.push(
		choice('new', '+ New room', () =>
			state.dialog({ kind: 'create' }),
		),
	);

	if (room) {
		const roster = section('members', 'Members', 'Filter posts');

		const ordered = members.toSorted(
			(a, b) =>
				Number(b.kind === 'human') - Number(a.kind === 'human'),
		);

		for (const {
			id,
			alias,
			kind,
			presence,
			agent_status,
		} of ordered) {
			const dot =
				presence === 'online'
					? '●'
					: presence === 'unknown'
						? '·'
						: '○';

			const role =
				id === room.coordinator ? 'coordinator' : agent_status;

			const suffix =
				kind === 'human' ? ' (you)' : role ? ' • ' + role : '';

			roster.push(
				choice(
					'member:' + id,
					dot + ' ' + (state.names.get(id) ?? alias),
					() => state.go({ kind: 'channel', member: id }),
					state.member?.id === id
						? 'Posts in #' + room.name
						: undefined,
					suffix,
				),
			);
		}

		roster.push(
			choice('invite', '+ Invite', () =>
				state.dialog({ kind: 'invite', room }),
			),
		);
	}

	const peers = [...(live?.values() ?? [])].filter(
		(peer) => peer.id !== self,
	);

	const direct = section(
		'direct',
		'Direct messages',
		live ? peers.length + ' live' : 'Finding…',
		direct_unread,
	);

	const name_of = (peer: RoomParticipant) =>
		state.names.get(peer.id) ?? display_name(peer_name(state, peer));

	const names = Map.groupBy(peers, name_of);

	for (const peer of peers) {
		const name = name_of(peer);
		const duplicate = names.get(name)!.length > 1;
		direct.push(
			choice(
				'direct:' + peer.id,
				'● ' + name,
				() => state.go({ kind: 'direct', peer }),
				page.kind === 'direct' && page.peer.id === peer.id
					? 'Private: ' + peer.kind
					: undefined,
				duplicate ? ' • ' + compact_id(peer.id) : '',
			),
		);
	}

	if (!peers.length)
		direct.push(
			text(
				live ? '      No live peers' : '      Finding peers…',
				'muted',
			),
		);

	return {
		type: 'scroll',
		id: 'rooms',
		width,
		height: '100%',
		children: items,
	};
}

function destination(state: Workspace) {
	if (state.page.kind === 'direct')
		return 'Private: ' + peer_name(state, state.page.peer);
	const { alias, missing } = state.address(state.drafts.current);

	if (missing) return 'Shared: choose a room member';

	if (!alias)
		return (
			'Ask @' + state.coordinator_alias + ' • #' + state.room?.name
		);
	const target = state.room?.members.find((m) => m.alias === alias);
	const short = target && state.names.get(target.id);
	const name = short && short.length < alias.length ? short : alias;

	return `Shared: ${state.thread ? 'reply to' : 'notify'} @${name}`;
}

function composer(state: Workspace, width: number): ViewNode[] {
	const { page, room, draft_id: id } = state;

	if (page.kind !== 'direct' && !(page.kind === 'channel' && room))
		return [];
	const { drafts } = state;
	const direct = page.kind === 'direct';
	const tone: Tone = direct ? 'warning' : 'accent';

	const field = {
		id: state.input_id,
		value: drafts.current.value,
		title: fit(destination(state), width - 8),
		tone,
		placeholder: direct
			? 'Send a private message'
			: state.thread
				? 'Write a reply'
				: width < 48
					? 'Message: @name or @all'
					: 'Message the room: @name or @all to notify • @ file',
		on_input: (next: string) => {
			drafts.edit(next);
			state.notice = '';
		},
		on_submit: (next: string) => state.submit(id, next),
	};

	if (!('composer' in state.view))
		return [{ type: 'input', multiline: true, ...field }];

	return [
		{
			type: 'composer',
			...field,
			files: true,
			extension_keys: true,
			history: drafts.history.map((draft) => draft.value),
			on_recall: (index) => drafts.recall(index),
			get_completions: (text, caret) =>
				state.completions(text, caret),
		},
	];
}

function header(
	state: Workspace,
	width: number,
	members: MemberActivity[],
): ViewNode {
	const { room, page, member, narrow, channel } = state;

	const title =
		page.kind === 'direct'
			? 'Private: ' + peer_name(state, page.peer)
			: !room
				? 'Choose a room'
				: '#' + room.name + (room.listening ? ' • listening' : '');

	const result: ViewNode[] = [];

	if (page.kind !== 'channel' || member) {
		const page_title = member
			? '@' + member.alias
			: page.kind === 'plan'
				? 'Shared plan'
				: page.kind === 'overview'
					? 'Overview'
					: title;

		result.push(
			button('back', fit('← Back │ ' + page_title, width - 3), () => {
				state.back();
			}),
		);
	} else {
		const online = members.filter(
			(m) => m.presence === 'online',
		).length;

		const questions = channel?.questions ?? 0;

		const summary =
			'● ' +
			online +
			' online' +
			(questions
				? '  ' +
					questions +
					(questions === 1 ? ' question' : ' questions')
				: '');

		const room_width = Math.max(1, width - summary.length - 3);

		const label = narrow
			? button('browse', fit('☰ ' + title, room_width - 2), () =>
					state.browse(),
				)
			: heading(fit(title, room_width));

		const children: ViewNode[] = [{ ...label, grow: 1 }];

		if (channel)
			children.push(
				button('overview', summary, () =>
					state.go({ kind: 'overview' }),
				),
			);
		result.push({ type: 'row', children });
	}

	const participant = page.kind === 'direct' ? page.peer : member;

	if (participant) {
		const details = [
			member && '@' + member.alias,
			participant.name,
			participant.kind,
			member?.responsibility,
			participant.id,
			participant.workspace,
		]
			.filter(Boolean)
			.join(' • ');

		result.push({
			type: 'section',
			id: 'identity',
			label: 'Details',
			open: state.show_identity,
			on_toggle(open) {
				state.show_identity = open;
			},
			children: [text(details, 'muted')],
		});
	} else if (channel?.plan.items.size && page.kind === 'channel') {
		const tasks = Map.groupBy(
			channel.tasks.values(),
			(task) => task.status,
		);

		const verified = tasks.get('verified')?.length ?? 0;
		const blocked = tasks.get('blocked')?.length;
		const review = tasks.get('review')?.length;

		const stats = [
			channel.tasks.size &&
				verified + '/' + channel.tasks.size + ' verified',
			blocked && blocked + ' blocked',
			review && review + ' in review',
		]
			.filter(Boolean)
			.join('  ');

		const summary = '› Shared plan' + (stats ? ' │ ' + stats : '');
		result.push(
			button('shared-plan', summary, () =>
				state.go({ kind: 'plan' }),
			),
		);
	}

	result.push({ type: 'divider' });

	return { type: 'column', width, children: result };
}

function shortcuts(width: number, writing: boolean): ViewNode {
	const hints =
		width < 60
			? [
					['Tab', 'move'],
					['^G', 'rooms'],
					['Esc', 'back'],
				]
			: [
					...(writing
						? [
								['Enter', 'send'],
								['Shift+Enter', 'newline'],
							]
						: [
								['Tab', 'move'],
								['Enter', 'select'],
							]),
					['^G', 'rooms'],
					['Esc', 'back'],
				];

	const line = hints.map((pair) => pair.join(' ')).join('   ');

	if (line.length > width) return text(line, 'muted');

	return {
		type: 'row',
		gap: 3,
		children: hints.map(([key, action]) => ({
			type: 'row',
			gap: 1,
			children: [text(key, 'text', true), text(action, 'muted')],
		})),
	};
}

export function workspace_layout(state: Workspace): ViewNode {
	const { room, page, view, narrow } = state;

	const preview =
		state.preview &&
		state.channel?.entries.find(
			(entry) => entry.post.id === state.preview,
		)?.post.parts;

	if (preview)
		return {
			type: 'column',
			id: 'full-screen',
			height: '100%',
			children: [
				button('back', '← Back   Esc', () => {
					state.back();
				}),
				{
					type: 'scroll',
					id: 'preview',
					grow: 1,
					height: 0,
					children: preview,
				},
			],
		};

	const sidebar = narrow
		? view.width
		: Math.min(32, Math.floor(view.width / 3));

	const members = room
		? room_activity(room, state.self, state.live)
		: [];

	const home = !room && page.kind === 'channel';

	if (narrow && (state.navigation || home))
		return navigation(state, sidebar, members);
	const width = narrow ? view.width : view.width - sidebar - 2;

	const status = state.sending.has(state.draft_id)
		? 'Sending…'
		: state.notice;

	const writing =
		page.kind === 'direct' || (page.kind === 'channel' && !!room);

	const children: ViewNode[] = [
		header(state, width, members),
		{
			type: 'scroll',
			id: state.timeline_id,
			grow: 1,
			height: 0,
			follow: writing,
			children: conversation(state, width),
		},
	];

	if (page.kind === 'channel') {
		const working = members
			.filter((m) => m.agent_status === 'running')
			.map((m) => state.names.get(m.id) ?? m.alias);

		if (working.length)
			children.push(
				text(
					fit(
						'● ' +
							working.join(', ') +
							(working.length === 1 ? ' is' : ' are') +
							' working…',
						width,
					),
					'muted',
				),
			);
	}

	if (status)
		children.push(
			text(fit(status.replaceAll('\n', ' • '), width), 'muted'),
		);
	children.push(...composer(state, width), shortcuts(width, writing));

	const content: ViewNode = {
		type: 'column',
		id: 'conversation',
		width,
		height: '100%',
		children,
	};

	return narrow
		? content
		: {
				type: 'row',
				width: '100%',
				height: '100%',
				gap: 2,
				children: [
					{
						type: 'column',
						width: sidebar,
						height: '100%',
						border: view.panel ? ['right'] : false,
						children: [navigation(state, sidebar - 1, members)],
					},
					content,
				],
			};
}
