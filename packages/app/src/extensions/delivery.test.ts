import { run_call } from '@svarness/model';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { session_prompts } from '../composer/prompt-history.ts';
import { Settings } from '../settings/settings.svelte.ts';
import { open_test_session } from '../test/session.ts';
import { extension_session } from './session.ts';

function setup() {
	const {
		chat,
		session: { services },
		close,
	} = open_test_session();

	onTestFinished(close);
	const record_delivery = vi.fn();

	const client = extension_session(
		{
			chat,
			services: { ...services, record_delivery },
			session: () => services.current_session(),
			settings: new Settings(),
			access: {
				configured: async () => [],
				models: () => [],
				classify: async () => undefined,
			},
			run_call,
		},
		services.session_signal!(),
	);

	return { chat, services, record_delivery, client };
}

test('delivery follows queue consumption and records the original session', async () => {
	const { chat, services, record_delivery, client } = setup();
	const post = { id: 'm', sender: 'author' };
	const recipient = services.current_session();
	client.enqueue('notice', (outcome) =>
		client.record_delivery('news', post, recipient, outcome),
	);
	await chat.queue.send_next(chat);
	expect(chat.messages[0].text).toBe('notice');
	expect(session_prompts(chat.messages)).toEqual([]);
	expect(
		record_delivery.mock.calls.map(([row]) => row.outcome),
	).toEqual(['queued', 'steer']);
	expect(record_delivery).toHaveBeenLastCalledWith(
		expect.objectContaining({
			channel: 'news',
			session_id: recipient,
			recipient,
			sender: 'author',
			message_id: 'm',
		}),
	);
});

test('switching ends access to the old title and queue', () => {
	const { chat, services, client } = setup();
	const receipt = vi.fn();
	client.rename('project');
	expect(client.title()).toBe('project');
	client.enqueue('pending instructions', receipt, {
		sender: 'Build',
		body: 'Ready',
	});
	services.new_session();
	expect(receipt.mock.calls).toEqual([['queued'], ['unconfirmed']]);
	expect(chat.queue.items).toHaveLength(0);
	expect(() => client.rename('old')).toThrow();
	expect(() => client.enqueue('old')).toThrow();
	expect(services.session_title()).toBeUndefined();
});
