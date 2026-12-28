import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
	ExtensionContext,
	ExtensionView,
	ViewCompletions,
	ViewContext,
} from 'svarness';
import { watch_directory, type Directory } from './channel.ts';
import { error_text, send_room } from './delivery.ts';
import { room_sender } from './identity.ts';
import {
	create_room,
	directory,
	invitation_choices,
} from './participants.ts';
import {
	member_query,
	post_body,
	RoomDrafts,
	type Draft,
} from './room/draft.ts';
import { channel_snapshot, type RoomWatch } from './room/feed.ts';
import { room_names } from './room/layout.ts';
import {
	invite_prompt,
	member_detail,
	room_name_prompt,
} from './room/view.ts';
import type {
	DirectMessage,
	RoomHost,
	RoomParticipant,
	RoomRecord,
	Unread,
} from './types.ts';
import { workspace_layout } from './workspace-layout.ts';

const leading_address = /^\s*@(\S*)/;

type Page =
	| { kind: 'channel'; member?: string }
	| { kind: 'direct'; peer: RoomParticipant }
	| { kind: 'overview' | 'plan' };

type Dialog =
	| { kind: 'create' }
	| { kind: 'invite'; room: RoomRecord };

export type Channel = ReturnType<typeof channel_snapshot>;

export class Workspace {
	readonly self: string;
	readonly host: RoomHost;
	readonly composers = new Map<string, RoomDrafts>();
	readonly sending = new Set<string>();
	rooms: RoomRecord[] = [];
	room?: RoomRecord;
	channel?: Channel;
	live?: Directory;
	messages: DirectMessage[] = [];
	page: Page = { kind: 'channel' };
	thread?: string;
	preview?: string;
	navigation = false;
	readonly collapsed = new Set(['direct']);
	unread: Unread = new Map();
	names = new Map<string, string>();
	show_identity = false;
	show_thread = false;
	notice = '';
	view!: ViewContext;
	pending?: Dialog;

	constructor(host: RoomHost) {
		this.host = host;
		this.self = host.self().id;
	}

	get coordinator_alias() {
		const room = this.room;

		return (
			room?.members.find((m) => m.id === room.coordinator)?.alias ??
			this.host.coordinator
		);
	}

	get member() {
		const page = this.page;

		if (page.kind === 'channel' && page.member)
			return this.room?.members.find((m) => m.id === page.member);
	}

	get entry() {
		if (this.thread)
			return this.channel?.entries.find(
				(e) => e.post.id === this.thread,
			);
	}

	get draft_id() {
		if (this.page.kind === 'direct')
			return 'direct:' + this.page.peer.id;

		if (this.thread) return 'reply:' + this.thread;

		return `room:${this.room?.id}:${this.member?.id ?? ''}`;
	}

	get drafts() {
		return this.composers.getOrInsertComputed(
			this.draft_id,
			() => new RoomDrafts(),
		);
	}

	get input_id() {
		return 'compose:' + this.draft_id;
	}

	get timeline_id() {
		if (this.page.kind === 'channel')
			return (
				'channel:' + this.room?.id + ':' + (this.member?.id ?? '')
			);

		return 'timeline:' + this.page.kind + ':' + this.draft_id;
	}

	get narrow() {
		return this.view.width < 68;
	}

	completions(
		text: string,
		caret: number,
	): ViewCompletions | undefined {
		const { room, page, member, thread, host } = this;

		if (!room || page.kind !== 'channel' || member || thread) return;
		const mention = member_query(text, caret);

		if (!mention) return;
		const { start, prefix } = mention;
		const drafts = this.drafts;
		const { recipient } = drafts.current;

		if (recipient && recipient.start !== start) return;
		const head = text.slice(0, start);

		if (this.address({ value: head }).alias) return;
		// Step over an existing space so typing resumes before the suffix.
		const space = text[mention.end] === ' ';
		const end = mention.end + Number(space);
		const suffix = space || mention.end === text.length ? ' ' : '';

		const options: {
			id: string;
			label: string;
			description: string;
		}[] = [];

		function add(alias: string, description: string, name?: string) {
			options.push({
				id: '@' + alias + suffix,
				label:
					'@' + (name && name.length < alias.length ? name : alias),
				description,
			});
		}

		for (const m of room.members) {
			const name = this.names.get(m.id);

			if (
				m.alias.toLowerCase().startsWith(prefix) ||
				name?.toLowerCase().startsWith(prefix)
			)
				add(m.alias, member_detail(m, m.alias), name);
		}

		if (host.everyone.startsWith(prefix))
			add(host.everyone, 'Everyone in #' + room.name);

		if (options.length)
			return {
				title: 'Room members',
				start,
				end,
				options,
				on_complete(id) {
					drafts.edit(head + id + text.slice(end), {
						start,
						alias: id.slice(1).trimEnd(),
					});
				},
			};
	}

	mark_read() {
		if (this.preview || (this.narrow && this.navigation)) return;

		const key =
			this.page.kind === 'direct'
				? 'direct:' + this.page.peer.id
				: this.page.kind === 'channel' && this.room && !this.member
					? 'room:' + this.room.id
					: undefined;

		if (!key) return;
		const pending = this.unread.get(key);

		if (!pending) return;
		this.host.store.mark_read(this.self, key, pending.total);
		this.unread.delete(key);
	}

	browse() {
		this.preview = undefined;
		this.navigation = true;
		const target = this.room ?? this.rooms[0];
		this.view.focus(
			this.collapsed.has('rooms')
				? 'section:rooms'
				: target
					? 'room:' + target.id
					: 'new',
		);
	}

	focus_page() {
		if (this.page.kind === 'channel' && !this.room) {
			const first = this.rooms[0];
			this.view.focus(first ? 'room:' + first.id : 'new');
		} else if (
			this.page.kind === 'overview' ||
			this.page.kind === 'plan'
		) {
			this.view.focus(this.timeline_id);
		} else this.view.focus(this.input_id);
	}

	refresh_names() {
		const room = this.room;

		if (!room) {
			this.names.clear();

			return;
		}

		const coordinator =
			room.coordinator === this.self
				? this.host.self()
				: this.live?.get(room.coordinator);

		this.names = room_names(room, coordinator?.name);
	}

	read() {
		if (this.view.signal.aborted) return;

		if (this.host.self().id !== this.self) return this.view.close();
		const { rooms, current } = this.host.store.selection(this.self);
		const changed = current?.id !== this.room?.id;
		this.unread = this.host.store.unread(this.self);
		this.rooms = rooms;
		this.room = current;
		this.refresh_names();
		this.channel =
			current && channel_snapshot(this.host.store, current);

		if (this.page.kind === 'direct') {
			this.messages = this.host.store.direct_history(
				this.self,
				this.page.peer.id,
			);
		} else if (
			changed ||
			(this.page.kind === 'channel' &&
				this.page.member &&
				!this.member)
		) {
			this.go({ kind: 'channel' });
		}

		if (this.thread && !this.entry) this.thread = undefined;
		this.mark_read();
	}

	go(page: Page, thread?: string) {
		this.navigation = false;
		this.page = page;
		this.preview = undefined;
		this.show_identity = false;
		this.show_thread = false;
		this.thread = thread;
		this.notice = '';

		// A remounted editor starts history from the visible draft.
		const drafts = this.composers.get(this.draft_id);

		if (drafts) drafts.before_recall = undefined;

		if (page.kind === 'direct')
			this.messages = this.host.store.direct_history(
				this.self,
				page.peer.id,
			);
		this.mark_read();
		this.focus_page();
	}

	back() {
		if (this.preview) {
			this.preview = undefined;
			this.mark_read();
			this.focus_page();
		} else if (this.navigation) {
			this.navigation = false;
			this.mark_read();
			this.focus_page();
		} else if (this.thread) this.go(this.page);
		else if (this.page.kind !== 'channel' || this.member)
			this.go({ kind: 'channel' });
		else return false;

		return true;
	}

	select(id: string) {
		try {
			this.host.store.select(this.self, id);
			this.read();
			this.go({ kind: 'channel' });
		} catch (error) {
			this.notice = error_text(error);
		}
	}

	dialog(action: Dialog) {
		const { panel, signal } = this.view;

		if (panel) return this.prompt(action, panel, signal);
		// A top-level panel waits for the view to close on older hosts.
		this.pending = action;
		this.view.close();
	}

	async prompt(
		action: Dialog,
		panel: ExtensionContext['ui']['panel'],
		signal: AbortSignal,
	) {
		const { host, self } = this;
		const current = () => !signal.aborted && host.self().id === self;

		try {
			if (action.kind === 'create') {
				const name = (
					await panel(room_name_prompt(), signal)
				)?.trim();

				if (!name || !current()) return;

				const existing = host.store
					.list(self)
					.find((r) => r.coordinator === self && r.name === name);

				if (existing) host.store.select(self, existing.id);
				else create_room(host, name);
				this.go({ kind: 'channel' });
				this.read();

				return;
			}

			const { room } = action;
			const live = this.live ?? (await directory(host, signal));

			if (!current()) return;
			this.check_room(room);
			const choices = invitation_choices(room, live, host.everyone);
			const id = await panel(invite_prompt(room, choices), signal);

			if (!id || !current()) return;
			this.check_room(room);
			const member = choices.find((m) => m.id === id);

			if (!member) return;
			host.store.invite(room.id, member);
			this.go({ kind: 'channel' });
			this.read();
			this.notice = `Invited @${member.alias}`;
		} catch (error) {
			if (current()) this.notice = error_text(error);
		}
	}

	check_room(room: RoomRecord) {
		if (this.host.store.active(this.self) !== room.id)
			throw new Error('Room changed. Check the destination.');
	}

	address({ value, recipient }: Draft) {
		const post = this.entry?.post;

		if (post) {
			const author = this.room?.members.find(
				(m) => m.id === post.sender,
			);

			return {
				alias: author?.alias,
				body: value.trim(),
				missing: !author,
			};
		}

		if (
			this.room &&
			this.member &&
			this.member.id !== room_sender(this.room, this.self)
		)
			return { alias: this.member.alias, body: value.trim() };

		const missing = (alias: string) =>
			alias !== this.host.everyone &&
			!this.room?.members.some((m) => m.alias === alias);

		const match = leading_address.exec(value);

		if (match) {
			const alias = match[1];
			const unknown = missing(alias);

			// Leading files are message text. A typed address takes precedence.
			const file =
				unknown &&
				alias &&
				(alias.startsWith('"') ||
					existsSync(resolve(this.host.self().workspace, alias)));

			if (!file)
				return {
					alias,
					body: value.slice(match[0].length).trim(),
					missing: unknown,
				};
		}

		if (!recipient) return { body: value.trim() };

		return {
			alias: recipient.alias,
			body: post_body(value, recipient),
			missing: missing(recipient.alias),
		};
	}

	async submit(id: string, value: string) {
		const { host, page, room, view } = this;
		const text = value.trim();

		if (
			!text ||
			this.sending.has(id) ||
			id !== this.draft_id ||
			view.signal.aborted
		)
			return;

		if (host.self().id !== this.self) return view.close();
		const drafts = this.drafts;
		drafts.edit(value);
		drafts.before_recall = undefined;
		const draft = drafts.current;
		this.sending.add(id);
		this.notice = '';

		try {
			let notice = '';

			if (page.kind === 'direct') {
				await host.deliver(page.peer, text, view.signal);

				if (view.signal.aborted) return;

				try {
					host.store.save_direct(this.self, page.peer.id, text);
					notice = 'Sent privately';
				} catch (error) {
					notice =
						'Sent privately, history not saved: ' + error_text(error);
				}
			} else if (room && page.kind === 'channel') {
				this.check_room(room);
				const { alias, body, missing } = this.address(draft);

				if (missing || !body)
					throw new Error(
						'Choose a current member and enter a message.',
					);
				notice = await send_room(
					host,
					room,
					{ alias: alias ?? this.coordinator_alias },
					body,
					view.signal,
					{ reply_to: this.thread },
				);
			} else return;

			drafts.history.push(draft);

			if (drafts.current === draft) drafts.edit('');
			this.read();

			if (id === this.draft_id) this.notice = notice;
		} catch (error) {
			if (id === this.draft_id) this.notice = error_text(error);
		} finally {
			this.sending.delete(id);
		}
	}
}

export async function open_workspace(
	host: RoomHost,
	watch: RoomWatch,
	ctx: ExtensionContext,
) {
	const state = new Workspace(host);
	const signal = AbortSignal.any([ctx.signal, host.lifetime()]);
	const spec = room_workspace(state, watch);

	while (!signal.aborted && ctx.ui.view) {
		await ctx.ui.view(spec, signal);
		const action = state.pending;

		if (!action || signal.aborted) return;
		state.pending = undefined;
		await state.prompt(action, ctx.ui.panel.bind(ctx.ui), signal);
	}
}

export function room_workspace(
	state: Workspace,
	watch: RoomWatch,
): ExtensionView {
	const { host } = state;

	return {
		title: 'Collaboration',
		get tab_title() {
			if (state.page.kind === 'direct')
				return '@' + state.page.peer.name;

			return state.room ? '#' + state.room.name : 'Collaboration';
		},
		frame: false,
		mount(view) {
			state.view = view;

			const stop = watch(() => {
				state.read();
				view.refresh();
			});

			state.focus_page();
			watch_directory(host, view.signal, (live) => {
				state.live = live;
				state.refresh_names();
				view.refresh();
			});

			return stop;
		},
		on_key(key) {
			if (key.kind !== 'press') return;

			if (key.name === 'escape') return state.back();

			if (key.ctrl && key.name === 'g') {
				if (state.navigation) state.back();
				else state.browse();

				return true;
			}
		},
		render: () => workspace_layout(state),
	};
}
