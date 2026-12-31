import { memory_writer } from '@svarness/core/testing';
import type { ChatModel } from '@svarness/domain';
import type {
	ConversationScope,
	ExtensionTool,
	Mail,
} from '@svarness/domain/harness-api';
import { temp_folder, until } from '@svarness/domain/testing';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { SessionModel } from '../settings/session-model.svelte.ts';
import { test_stores } from '../test/stores.ts';
import { conversation_scope } from './host.svelte.ts';
import { ConversationScopes } from './slot.ts';

const model: ChatModel = {
	async reply({ on_event }) {
		on_event({ type: 'text', delta: 'done' });
	},
};

const tool = (name: string): ExtensionTool => ({
	name,
	description: name,
	parameters: {},
	run: async () => ({ text: name }),
});

const reviewer = { name: 'reviewer', task: 'check', call: 'spawn-2' };

function bind_lead(host: ConversationScope, name: string) {
	let children!: ConversationScope;

	const lead = host.create(
		{
			name,
			task: 'review',
			call: 'spawn-' + name,
			model: 'large',
			thinking: 'high',
		},
		[tool('post')],
		undefined,
		(child) => {
			children = child;

			return { tools: [tool('spawn')], dispose: async () => {} };
		},
	);

	return { lead, children };
}

function start_scopes(session: () => string | undefined) {
	const scopes = new ConversationScopes();
	const stores = test_stores();
	const workspace = '/project';
	const places: unknown[] = [];
	const session_model = new SessionModel();
	session_model.select({
		provider: 'fake',
		model: 'small',
		thinking: 'low',
	});
	scopes.start(
		{ stores, workspace, session },
		{
			open: (_selection, _suggesting, _tools, _session, place) => {
				places.push(place);

				return model;
			},
			parent: { model },
			coordinator: undefined,
			settings: { session_model, hidden_env: [] },
			access: {
				configured: async () => [
					{ provider: 'fake', source: 'stored', type: 'api_key' },
				],
				model: (provider, id) => ({
					provider,
					id,
					name: id,
					thinking: [],
				}),
			},
		},
	);

	return { scopes, stores, workspace, places };
}

test('extensions retain their own children across switches and release them on unload', async () => {
	let current = 'first';
	const session = () => current;
	const { scopes } = start_scopes(session);
	const other = start_scopes(session).scopes;
	const first = scopes.scope!;
	const child = first.create(reviewer);
	await child.run();
	expect(child.transcript).toEqual([
		{ role: 'user', text: reviewer.task },
		{ role: 'assistant', text: 'done' },
	]);
	expect(other.scope!.children).toEqual([]);
	const sibling = other.scope!.create(reviewer);
	current = 'second';
	expect(first.current()).toBe(false);
	expect(scopes.scope!.children).toEqual([]);
	const second = scopes.scope!.create(reviewer);
	current = 'first';
	expect(scopes.scope).toBe(first);
	expect(scopes.scope!.children).toEqual([child]);
	await scopes.dispose();
	expect(child.status).toBe('stopped');
	expect(second.status).toBe('stopped');
	expect(sibling.status).toBe('queued');
	await other.dispose();
});

test('each lead records same-named children under its own session even if they finish first', async () => {
	const { scopes, stores, workspace } = start_scopes(() => 'root');
	const host = scopes.scope!;
	const saves = scopes.saves!;
	await until(() => host.models!().providers.includes('fake'));

	for (const name of ['api', 'client']) {
		const { lead, children } = bind_lead(host, name);
		expect(children.models?.()).toMatchObject({
			provider: 'fake',
			model: 'large',
		});

		const worker = children.create(
			name === 'api' ? reviewer : { ...reviewer, thinking: 'low' },
			[],
		);

		await worker.run();
		await lead.run();
	}

	stores.history.save(workspace, 'root', [
		{ role: 'user', text: 'delegate' },
		{ role: 'assistant', text: 'ok' },
	]);
	saves.saved_coordinator();
	const ids = new Set<string>();

	for (const name of ['api', 'client']) {
		const [worker] = stores.history.agents(
			workspace,
			host.session_of(name)!,
		);

		expect(worker).toMatchObject({
			name: reviewer.name,
			call: reviewer.call,
		});
		expect(saves.saved_status(worker.id, worker.name)).toBe('idle');
		expect(
			stores.history.selection.load(workspace, worker.id),
		).toEqual({
			provider: 'fake',
			model: 'large',
			thinking: name === 'api' ? 'high' : 'low',
		});
		ids.add(worker.id);
	}

	expect(ids.size).toBe(2);
});

test('only pending child mail wakes its lead, independently of the active root', async () => {
	const turns: string[][] = [];

	const host = conversation_scope({
		excluded: ['spawn'],
		parent: { model, extra_tools: () => [tool('spawn')] },
		current: () => false,
		model_for: () => ({
			async reply(input) {
				turns.push(input.extra_tools!.map((t) => t.name));
				await model.reply(input);
			},
		}),
	});

	const { lead, children } = bind_lead(host, 'api');
	await lead.run();
	expect(host.current()).toBe(false);
	expect(children.current()).toBe(true);
	const receipt = vi.fn();

	const mail: Mail = {
		id: 'm1',
		from: 'reviewer',
		to: 'coordinator',
		kind: 'result',
		text: 'done',
		time: 1,
		deliveries: [],
	};

	children.queue.deliver(mail, mail.text, mail, receipt);
	expect(lead.status).toBe('queued');
	expect(children.queue.take()).toEqual([mail]);
	expect(lead.status).toBe('idle');
	children.queue.deliver(
		{ ...mail, id: 'm2' },
		'more',
		mail,
		receipt,
	);
	await lead.run();
	expect(turns).toEqual([
		['post', 'spawn'],
		['post', 'spawn'],
	]);
	expect(receipt.mock.calls.flat()).toEqual([
		'queued',
		'inbox',
		'queued',
		'steer',
	]);
	expect(host.queue.pending).toEqual([]);
	lead.stop();
	expect(children.current()).toBe(false);
});

function workspace_ports(root: string) {
	return {
		tools: {
			read: async () => '',
			list: async () => '',
			codemode: async () => '',
		},
		writer: memory_writer().writer,
		shell: {
			cwd: root,
			run: async () => {
				throw new Error('Unexpected command');
			},
		},
		views: { run: async () => null },
	};
}

test('nested children use isolated ports without regaining write and drain before close', async () => {
	const release = Promise.withResolvers<void>();
	const dispose = vi.fn(() => release.promise);

	const place = {
		repo: '/project',
		root: '/remote',
		user_folder: '/home',
	};

	const ports = { place, ...workspace_ports(place.root) };
	const readers: unknown[] = [];
	const turns: string[][] = [];

	const host = conversation_scope({
		checkout: async (root) => ({ root, ...workspace_ports(root) }),
		parent: {
			model,
			writer: memory_writer().writer,
			extra_tools: () => [tool('local')],
		},
		model_for: (spec) => {
			readers.push(spec.tools);

			return {
				async reply(input) {
					turns.push(input.extra_tools!.map((t) => t.name));
					expect(input.on_change).toBeUndefined();
					await model.reply(input);
				},
			};
		},
	});

	let children!: ConversationScope;

	const lead = host.create(
		{ name: 'lead', task: 'inspect', tools: ['extensions'] },
		[tool('post')],
		ports,
		(child) => {
			children = child;

			return { tools: [tool('spawn')], dispose };
		},
	);

	expect(children.checkout).toBeUndefined();
	expect(children.cwd).toBe(place.root);
	const worker = children.create(reviewer, [tool('post')]);
	await worker.run();
	expect(worker.error).toBeUndefined();
	expect(readers).toEqual([ports.tools, ports.tools]);
	expect(turns).toEqual([['post']]);
	const closed = vi.fn();
	const done = lead.closed.then(closed);
	lead.stop();
	lead.dispose();
	expect(dispose).toHaveBeenCalledOnce();
	expect(closed).not.toHaveBeenCalled();
	release.resolve();
	await done;
	expect(closed).toHaveBeenCalledOnce();
	expect(worker.status).toBe('stopped');
});

test('a local child can open another checkout rooted separately from its lead', async () => {
	const { scopes, places } = start_scopes(() => 'root');
	const host = scopes.scope!;
	const lead_root = temp_folder();
	const worker_root = temp_folder();
	let children!: ConversationScope;

	const lead = host.create(
		{ name: 'lead', task: 'review' },
		[],
		await host.checkout!(lead_root),
		(child) => {
			children = child;

			return { tools: [], dispose: async () => {} };
		},
	);

	expect(children.cwd).toBe(lead_root);
	const ports = await children.checkout!(worker_root);
	const worker = children.create(reviewer, [], ports);
	const signal = new AbortController().signal;

	try {
		expect(places).toEqual([
			{ root: lead_root },
			{ root: worker_root },
		]);

		const run = await ports.shell.run('pwd', {
			timeout_ms: 10_000,
			signal,
			on_output: () => {},
		});

		expect(run.output.trim()).toBe(worker_root);
		const target = await ports.writer.resolve('out.txt', signal);
		expect(target).toEqual({ path: 'out.txt' });
		expect(
			await ports.writer.write(target.path, null, 'hi', signal),
		).toBe('applied');
		expect(readFileSync(join(worker_root, 'out.txt'), 'utf8')).toBe(
			'hi',
		);
		expect(existsSync(join(lead_root, 'out.txt'))).toBe(false);
	} finally {
		worker.finish();
		await worker.closed;
		lead.finish();
		await lead.closed;
		await scopes.dispose();
	}
});
