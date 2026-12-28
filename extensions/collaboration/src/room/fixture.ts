import { vi } from 'vite-plus/test';
import type {
	RoomHost,
	RoomPost,
	RoomRecord,
	RoomStore,
} from '../types.ts';

export function room_fixture() {
	const room: RoomRecord = {
		id: 'one',
		name: 'release',
		coordinator: 'lead',
		members: ['lead', 'api', 'client'].map((id) => ({
			id,
			alias: id,
			name: 'Same',
			kind: 'session',
			workspace: '/project',
		})),
	};

	const other = { ...room, id: 'two' };
	const posts: RoomPost[] = [];

	const list = (session: string) =>
		[room, other].filter((r) =>
			r.members.some((m) => m.id === session),
		);

	const post: RoomStore['post'] = (
		id,
		sender,
		target,
		text,
		_recipients,
		options,
	) => {
		const metadata = options?.update?.change;
		const latest = posts.findLast((p) => p.room === id && p.metadata);

		if (metadata && latest?.id !== options?.update?.base)
			throw new Error('Stale edit');

		const saved = {
			id: String(posts.length + 1),
			room: id,
			sender,
			author: sender,
			target,
			text,
			metadata,
			reply_to: options?.reply_to,
			time: posts.length,
		};

		posts.push(saved);

		return saved;
	};

	const active: RoomStore['active'] = vi.fn();

	const selection: RoomStore['selection'] = (id) => ({
		rooms: list(id),
		current: other,
	});

	const store = {
		listen: vi.fn(),
		responsibility: vi.fn(),
		waiting: () => [],
		take_listener: vi.fn(),
		list,
		unread: () => new Map(),
		mark_read: vi.fn(),
		direct_history: () => [],
		save_direct: vi.fn(),
		selection,
		history: (id) => posts.filter((p) => p.room === id),
		lookup: (_, id) => posts.find((p) => p.id === id),
		post: vi.fn(post),
		active,
		select: vi.fn(),
		create: vi.fn(),
		rename: vi.fn(),
		invite: vi.fn(),
		remove: vi.fn(),
		delete: vi.fn(),
		revision: vi.fn(),
		recover: vi.fn(),
		pending: vi.fn(),
		claim: vi.fn(),
		settle: vi.fn(),
		outcomes: vi.fn(),
		room_outcomes: vi.fn(() => new Map()),
	} satisfies RoomStore;

	const life = new AbortController();

	const host: RoomHost = {
		store,
		self: () => room.members[0],
		lifetime: () => life.signal,
		coordinator: 'coordinator',
		everyone: 'all',
		retain: vi.fn(),
		record: vi.fn(),
		notify: vi.fn(),
		peers: async () => room.members,
		agents: () => [],
		deliver: vi.fn(async () => 'Queued'),
	};

	return { room, posts, store, host, life };
}
