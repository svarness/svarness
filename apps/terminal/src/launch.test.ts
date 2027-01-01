import { builtin_models, type Provider } from '@svarness/ai';
import {
	scripted_assistant_message,
	scripted_provider,
	scripted_tool_call,
} from '@svarness/ai/testing';
import { parse_launch } from '@svarness/app/args';
import { temp_folder } from '@svarness/domain/testing';
import * as model from '@svarness/model';
import {
	open_databases,
	open_observability_database,
	open_settings,
} from '@svarness/store';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { testRender } from 'opentui-svelte';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import App from './app.svelte';
import { open_runtime, terminal_options } from './open-app.ts';
import { print_reply, prompt_input } from './print.ts';
import { frame_with } from './test/frames.ts';

function workspace(classify?: Provider['classify']) {
	const dir = temp_folder('svarness-launch-');

	const cwd = dir;
	vi.stubEnv('SVARNESS_DB_PATH', join(cwd, 'state.db'));
	vi.stubEnv('XDG_CONFIG_HOME', join(cwd, 'config'));
	vi.stubEnv('SVARNESS_MODEL', undefined);
	onTestFinished(() => void vi.unstubAllEnvs());

	const scripted = scripted_provider({
		provider: 'fake',
		models: [
			{ id: 'plain', reasoning: false },
			{
				id: 'priced',
				reasoning: false,
				cost: {
					input: 10_000,
					output: 10_000,
					cacheRead: 0,
					cacheWrite: 0,
				},
			},
		],
	});

	const live = {
		...model,
		async open_model_access() {
			const access = await model.open_model_access();
			access.register(scripted.provider);
			if (classify)
				access.register({
					...builtin_models().get_provider('typesafe')!,
					classify,
				});

			return access;
		},
	};

	function flags(args: string[]) {
		const parsed = parse_launch(args, cwd);

		if (parsed.kind !== 'live')
			throw new Error('Expected live launch');

		return parsed;
	}

	async function print(args: string[], pipe = '') {
		const input = await prompt_input(
			flags(args),
			Readable.from([pipe]),
		);

		using memory = input.no_session
			? open_databases(':memory:')
			: undefined;

		const app = await open_runtime({
			cwd,
			live,
			flags: input,
			memory,
		});

		try {
			const output = await print_reply(app.props, input);

			return { output, session: app.session() };
		} finally {
			await app.close();
		}
	}

	async function interactive(args: string[], width: number) {
		const app = await open_runtime({ cwd, live, flags: flags(args) });
		onTestFinished(app.close);

		const ui = await testRender(App, {
			...terminal_options,
			width,
			height: 36,
			props: app.props,
		});

		onTestFinished(() => ui.dispose());

		return { ui, session: app.session };
	}

	return { cwd, scripted, print, interactive };
}

const choose = ['--model', 'fake/plain'];

test('Codemode search uses the selected classifier without changing the chat model', async () => {
	const usage = scripted_assistant_message('').usage;
	usage.cost.total = 0.02;
	const classify = vi.fn<NonNullable<Provider['classify']>>(
		async (model) => ({
			provider: model.provider,
			api: model.api,
			model: model.id,
			timestamp: Date.now(),
			usage,
			stopReason: 'stop',
			answers: {
				tool: {
					type: 'choice',
					choice: 'workspace.list',
					probabilities: { 'workspace.list': 1 },
					confidence: 1,
				},
			},
		}),
	);
	const { print, scripted } = workspace(classify);
	vi.stubEnv('TYPESAFE_API_KEY', 'test-secret');
	const search = async (...args: string[]) => {
		scripted.set_responses([
			scripted_assistant_message(
				[
					scripted_tool_call('codemode', {
						code: 'return (await search_tools("enumerate", 1)).map(t => t.name)',
					}),
				],
				{ stopReason: 'toolUse' },
			),
			({ messages }) =>
				scripted_assistant_message(
					JSON.stringify(messages.at(-1)?.content),
				),
		]);
		return (
			await print([...choose, ...args, 'Find the directory tool'])
		).output;
	};

	expect(await search()).not.toContain('workspace.list');
	expect(classify).not.toHaveBeenCalled();
	open_settings().setSetting('classifier', 'typesafe/jev-latest');
	expect(await search()).toContain('workspace.list');
	expect(classify).toHaveBeenCalledOnce();

	// A paid search counts before the next chat request, not at the end of the turn.
	expect(await search('--max-cost', '0.01')).toContain(
		'Stopped: reached --max-cost',
	);
	expect(scripted.get_pending_response_count()).toBe(1);
});

test('print uses SVARNESS_MODEL unless --model was supplied', async () => {
	const { print, scripted } = workspace();
	scripted.set_responses([
		scripted_assistant_message('Environment'),
		scripted_assistant_message('Flag'),
	]);
	vi.stubEnv('SVARNESS_MODEL', 'fake/plain');
	expect((await print(['-p', 'First'])).output).toBe('Environment');
	vi.stubEnv('SVARNESS_MODEL', 'fake/missing');
	const next = await print([...choose, '-p', 'Next']);
	expect(next.output).toBe('Flag');
});

test('print combines stdin with instructions, saves a resumable session and restores its model', async () => {
	const { print, scripted } = workspace();
	scripted.set_responses([
		scripted_assistant_message('One.'),
		scripted_assistant_message('Two.'),
	]);

	const first = await print(
		[...choose, '--mode', 'json', 'Review'],
		'my diff',
	);

	const { id } = first.session;
	expect(JSON.parse(first.output)).toEqual({
		reply: 'One.',
		session_id: id,
	});
	const next = await print(['--resume', id, '-p', 'Continue']);
	expect(next.output).toBe('Two.');
	expect(next.session.id).toBe(id);
	expect(next.session.messages.map((m) => m.text)).toEqual([
		'Review\n\nmy diff',
		'One.',
		'Continue',
		'Two.',
	]);
});

test('a print extension observes the resumed session, not the temporary startup id', async () => {
	const { cwd, print, scripted } = workspace();
	scripted.set_responses([
		scripted_assistant_message('One'),
		scripted_assistant_message('Two'),
	]);
	const { session } = await print([...choose, 'First']);
	const file = join(cwd, 'observer.mjs');
	writeFileSync(
		file,
		`import { appendFileSync } from 'node:fs';
		export default function (api) {
			const log = ({ reason, workspace, id, signal }) =>
				appendFileSync(workspace + '/events', [reason, id, signal.aborted].join(' ') + '\\n');
			api.on('session_start', log);
			api.on('session_end', log);
		}`,
	);
	await print(['-e', file, '--resume', session.id, 'Next']);
	expect(readFileSync(join(cwd, 'events'), 'utf8')).toBe(
		`resume ${session.id} false\ndispose ${session.id} true\n`,
	);
});

test('a loaded extension can mask private values in the stored tool log', async () => {
	const { cwd, print, scripted } = workspace();
	const extension = join(cwd, 'mask.mjs');
	const secret = 'private-example-value';
	writeFileSync(
		join(cwd, 'example.txt'),
		`sample ${secret} public-label`,
	);
	writeFileSync(
		join(cwd, 'private.json'),
		JSON.stringify({ secret, label: 'public-label' }),
	);
	writeFileSync(
		extension,
		`export default api => {
			const file = api.helpers.private_file(api.cwd + '/private.json');
			api.register_redactions(() => [JSON.parse(file.read()).secret]);
			api.register_redactions(async () => { throw new Error(file.read()); });
		}`,
	);
	scripted.set_responses([
		scripted_assistant_message(
			[scripted_tool_call('read', { path: 'example.txt' })],
			{ stopReason: 'toolUse' },
		),
		scripted_assistant_message('Done.'),
	]);

	await print([...choose, '-e', extension, 'Check the example']);
	using db = open_observability_database(cwd);
	const row = db.prepare('SELECT payload_json FROM tool_spans').get();
	const payload = JSON.stringify(row);
	expect(payload).toContain(
		'sample [REDACTED:Known Secret] public-label',
	);
	expect(payload).not.toContain(secret);
});

test('piped text alone runs once and --no-session does not leave a transcript', async () => {
	const { print, scripted } = workspace();
	scripted.set_responses([scripted_assistant_message('Temporary')]);

	const { session, output } = await print(
		[...choose, '--no-session', '--mode', 'json'],
		'secret',
	);

	expect(JSON.parse(output)).toEqual({ reply: 'Temporary' });
	expect(session.messages[0].text).toBe('secret');
	await expect(
		print(['--resume', session.id, 'retry']),
	).rejects.toThrow('no longer available');
	await expect(print(['-p'])).rejects.toThrow('Supply a prompt');
});

test('print fails instead of waiting for a trust decision or loading untrusted project code', async () => {
	const { cwd, print, scripted } = workspace();
	const folder = join(cwd, '.svarness', 'extensions');
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, 'test.js'), 'export default () => {}');
	await expect(print([...choose, 'check'])).rejects.toThrow(
		'--no-approve',
	);
	scripted.set_responses([scripted_assistant_message('Done')]);
	expect(
		(await print(['--no-approve', ...choose], 'check')).output,
	).toBe('Done');
});

test('a broken peer connection does not close the terminal', async () => {
	const { interactive } = workspace();
	const { ui } = await interactive(choose, 80);
	process.emit('SIGPIPE', 'SIGPIPE');
	expect(ui.renderer.isDestroyed).toBe(false);
});

test('--resume opens workspace history before model setup', async () => {
	const { interactive, print, scripted } = workspace();
	scripted.set_responses([
		scripted_assistant_message('Saved answer'),
	]);
	const saved = await print([...choose, 'First question']);
	const { ui, session } = await interactive(['--resume'], 84);
	await frame_with(ui, 'Workspace history');
	ui.mockInput.pressEnter();
	await frame_with(ui, 'Saved answer');
	expect(session().id).toBe(saved.session.id);
});

test('a configured launch sends a literal prompt directly', async () => {
	const { interactive, scripted } = workspace();
	scripted.set_responses([scripted_assistant_message('Next answer')]);

	const { ui, session } = await interactive(
		[...choose, '/literal prompt'],
		84,
	);

	await frame_with(ui, 'Next answer');
	expect(session().messages.at(-2)?.text).toBe('/literal prompt');
});

test('a launch prompt waits for model selection', async () => {
	const { interactive, scripted } = workspace();
	scripted.set_responses([
		scripted_assistant_message('First answer'),
	]);

	const { ui, session } = await interactive(['First question'], 84);

	await frame_with(ui, 'Model');
	expect(session().messages).toHaveLength(0);
	await ui.mockInput.typeText('fake/plain');
	await frame_with(ui, '› plain');
	ui.mockInput.pressEnter();
	await frame_with(ui, 'First answer');
	expect(session().messages.map((m) => m.text)).toEqual([
		'First question',
		'First answer',
	]);
});

test('print stops cleanly at --max-cost without running further tool or model rounds', async () => {
	const { cwd, print, scripted } = workspace();
	writeFileSync(join(cwd, 'a.txt'), 'hello');

	scripted.set_responses([
		scripted_assistant_message(
			[
				{ type: 'text', text: 'Working...' },
				scripted_tool_call('read', { path: 'a.txt' }),
			],
			{ stopReason: 'toolUse' },
		),
		scripted_assistant_message('Should not run'),
	]);

	const { output } = await print([
		'--model',
		'fake/priced',
		'--no-session',
		'--mode',
		'json',
		'--max-cost',
		'0.01',
		'Inspect a.txt',
	]);

	const parsed = JSON.parse(output);
	expect(parsed.reply).toBe(
		'Working...\n\nStopped: reached --max-cost $0.01.',
	);
	expect(parsed.cost_usd).toBeGreaterThanOrEqual(0.01);
	expect(scripted.state.call_count).toBe(1);
	expect(scripted.get_pending_response_count()).toBe(1);
});
