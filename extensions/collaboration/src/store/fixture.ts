import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vite-plus/test';
import type { RoomMember } from '../types.ts';
import { coordinator } from './db.ts';
import { open_store } from './index.ts';

export function store_fixture(mask = (text: string) => text) {
	const dir = mkdtempDisposableSync(join(tmpdir(), 'collaboration-'));
	onTestFinished(() => dir.remove());

	const human = {
		id: 'human:local',
		name: 'alex',
		kind: 'human' as const,
		workspace: '',
	};

	function open() {
		const store = open_store(
			dir.path,
			mask,
			() => ({
				format: 1,
				source: 'fresh',
				rooms: [],
				selections: [],
				posts: [],
				deliveries: [],
			}),
			human,
		);

		onTestFinished(() => store.close());

		return store;
	}

	const lead: RoomMember = {
		id: 'session-lead',
		kind: 'session',
		name: 'Same',
		workspace: '/project',
		alias: coordinator,
	};

	const peer = { ...lead, id: 'session-peer', alias: 'peer' };

	const agent: RoomMember = {
		...lead,
		id: 'agent-api',
		kind: 'agent',
		alias: 'api',
		owner: lead.id,
	};

	const first = open();
	const room = first.create('release', lead);

	return {
		open,
		first,
		room,
		lead,
		peer,
		agent,
		human: room.members[1],
	};
}
