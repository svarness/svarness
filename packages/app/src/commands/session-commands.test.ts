import { Conversation } from '@svarness/core';
import type { ChatMessage, ChatModel } from '@svarness/domain';
import { notice_text } from '@svarness/presentation';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { open_test_session } from '../test/session.ts';
import {
	compact_command,
	fork_command,
	rewind_to,
	session_command,
} from './session-commands.ts';

test('/fork before the first message leaves the session alone', () => {
	const { chat, session, close } = open_test_session();
	onTestFinished(close);
	const { services } = session;
	const id = services.current_session();
	expect(fork_command('', chat, services).text).toBe(
		'Nothing to fork yet.',
	);
	expect(services.current_session()).toBe(id);
	expect(services.list_sessions()).toEqual([]);
});

test('/session puts the current messaging ID on its own line, even before the first turn', () => {
	const {
		session: { services },
		close,
	} = open_test_session();

	onTestFinished(close);

	const identity = () =>
		notice_text(session_command(services).text).split('\n');

	const id = services.current_session();
	expect(identity()).toContain(id);
	services.rename_session('Review');
	expect(identity()).toEqual([
		'Session: Review',
		'Session ID',
		id,
		'Workspace',
		'/project',
	]);
	services.new_session();
	expect(identity()).not.toContain(id);
	expect(identity()).toContain(services.current_session());
});

const turn = (n: number): ChatMessage[] => [
	{ role: 'user', text: `question ${n}` },
	{ role: 'assistant', text: `answer ${n}` },
];

const model: ChatModel = {
	async reply() {},
	plan_compaction: ({ messages }) => {
		const at = messages.findLastIndex((m) => m.role === 'user');

		const from = Math.max(
			0,
			messages.findLastIndex((m) => m.compaction),
		);

		return at > from
			? { from, at, tokens_before: 4000, tokens_removed: 3000 }
			: undefined;
	},
	summarize: async () => ({ summary: 'Earlier work.', tokens: 10 }),
};

test('/compact says what it did, and that there is nothing when there is nothing', async () => {
	const chat = new Conversation({ model });
	chat.restore([...turn(1), ...turn(2), ...turn(3)]);

	expect((await compact_command('', chat)).text).toBe(
		'Compacted 2 turns: 4.0k → 1.0k tokens. Click the card to read the summary.',
	);
	expect((await compact_command('', chat)).text).to_start_with(
		'Nothing to compact',
	);
});

test('rewinding at or before a compaction says it is undone; after it, says nothing', async () => {
	const chat = new Conversation({ model });
	chat.restore([...turn(1), ...turn(2), ...turn(3)]);
	await chat.compact();
	chat.restore([
		...JSON.parse(JSON.stringify(chat.messages)),
		...turn(4),
	]);

	const after = await rewind_to(chat, undefined, 3, 'conversation');

	expect(after.notice).toBe(
		'Rewound to turn 4. Files left as they are.',
	);

	const at = await rewind_to(chat, undefined, 1, 'conversation');

	expect(at.notice).toBe(
		'Rewound to turn 2. Files left as they are. Compaction undone, so the turns it summarised are sent in full again.',
	);
	expect(chat.messages.some((m) => m.compaction)).toBe(false);
});
