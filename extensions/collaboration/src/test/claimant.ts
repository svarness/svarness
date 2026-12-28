import { open_store } from '../store/index.ts';

const [dir, room, session, post] = process.argv.slice(2);

const store = open_store(
	dir,
	String,
	() => ({
		format: 1,
		source: 'first',
		rooms: [],
		selections: [],
		posts: [],
		deliveries: [],
	}),
	{ id: 'human:local', name: 'alex', kind: 'human', workspace: '' },
);

if (!store.claim('agent', post)) throw new Error('Claim failed.');

store.post(room, session, 'all', 'session note', [session], {
	online: new Set([session]),
});

// Stay alive until the parent interrupts both deliveries without receipts.
process.channel!.ref();

process.send!('ready');
