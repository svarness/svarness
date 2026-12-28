import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
	Evaluation,
	ExtensionJsonObject,
	ExtensionSession,
	HarnessApi,
} from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { register_workflows } from './extension.ts';

const signal = new AbortController().signal;

function setup(trusted = false) {
	const cwd = mkdtempSync(join(tmpdir(), 'workflow-'));
	onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
	const run = vi.fn<Evaluation['run']>(async () => 'private result');
	const allow_run = vi.fn(async () => trusted);

	const engine: Evaluation = {
		case_name_pattern: '^[a-z][a-z-]+$',
		valid_model: (id) => id.includes('/'),
		project_advice: async () => 'private advice',
		cases_folder: () => cwd,
		run,
		save: vi.fn(),
	};

	const session = {
		allow_run,
		turns: () => ({ phase: 'idle', turns: [] }),
		trace: () => undefined,
		model: () => ({ provider: 'local', model: 'first' }),
		models: async () =>
			['first', 'second', 'third'].map((id) => ({
				provider: 'local',
				id,
				name: 'My ' + id,
				thinking: [],
			})),
		redact: (text: string) => text.replace('private', 'masked'),
		model_history: () => 'history',
	} as unknown as ExtensionSession;

	const register_tool = vi.fn<HarnessApi['register_tool']>();
	const register_command = vi.fn<HarnessApi['register_command']>();
	register_workflows(
		{
			cwd,
			register_command,
			register_tool,
			session: () => session,
			helpers: { error_text: String },
		},
		engine,
	);
	const tools = register_tool.mock.calls.map(([tool]) => tool);

	return {
		cwd,
		run,
		allow_run,
		tools,
		tool: tools[1],
		command: register_command.mock.calls[0][0],
	};
}

test('registers ordinary tools and a command; advice never invokes the runner', async () => {
	const { tools, tool, command, run } = setup();
	expect(command).toMatchObject({
		name: 'eval',
		changes: true,
		takes_args: true,
	});
	expect(tools.map(({ name }) => name)).toEqual([
		'workflow_advice',
		'workflow',
	]);
	expect(tool).toMatchObject({
		inherit: false,
		description: expect.stringContaining(
			'Only run makes paid model calls',
		),
		parameters: {
			required: ['action'],
			additionalProperties: false,
			properties: {
				action: {
					enum: ['inspect', 'capture', 'verify', 'preview', 'run'],
				},
			},
		},
	});
	expect(await tools[0].run({}, signal)).toEqual({
		text: 'masked advice\n\nhistory',
	});
	expect(run).not.toHaveBeenCalled();
});

test('command policy permits only read-only actions and verification', () => {
	const { tool } = setup();

	for (const action of ['run', 'capture', 'other'])
		expect(() => tool.check_command!({ action })).toThrow(
			'Only inspect, preview and verify',
		);

	for (const action of ['inspect', 'preview', 'verify'])
		expect(() => tool.check_command!({ action })).not.toThrow();
});

test('invalid or incomplete requests do not start checks, seek approval or choose another action', async () => {
	const { tool, run, allow_run } = setup();

	const invalid: ExtensionJsonObject[] = [
		{ workspace: '/other' },
		{ approve: true },
		{ action: 'execute' },
		{ case_name: '--approve' },
		{ case_name: '123' },
		{ strategy: '../other' },
		{ checkpoint: '../other' },
		{ attempts: 0 },
		{ turn: 1.5 },
		{ models: [] },
		{ models: ['missing-provider'] },
		{ cheaper: 'missing-provider' },
		{ check: 'node --test' },
		{ check: [] },
	];

	for (const args of invalid) {
		const result = await tool.run(
			{ action: 'run', case_name: 'fix', ...args },
			signal,
		);

		expect(result.is_error).toBe(true);
		expect(result.text).toContain(
			`Invalid workflow arguments: ${Object.keys(args)[0]}`,
		);
	}

	for (const action of ['capture', 'preview', 'verify', 'run'])
		expect((await tool.run({ action }, signal)).text).toContain(
			'Choose one case_name',
		);
	expect(run).not.toHaveBeenCalled();
	expect(allow_run).not.toHaveBeenCalled();
});

test('inspect keeps catalogue order, and preview resolves current without trust or a paid trial', async () => {
	const { cwd, tool, run, allow_run } = setup();

	const info = await tool.run(
		{ action: 'inspect', model_query: 'MY local' },
		signal,
	);

	expect(info.text).toContain(
		'My first: local/first\nMy second: local/second\nMy third: local/third',
	);
	expect(run).not.toHaveBeenCalled();

	const input = {
		action: 'preview',
		case_name: 'fix',
		attempts: 2,
		models: ['current', 'script/fast'],
	};

	const result = tool.run(input, signal);
	input.action = 'run';
	input.models[0] = 'malicious/model';
	expect(await result).toEqual({ text: 'masked result' });
	expect(run).toHaveBeenCalledExactlyOnceWith(
		cwd,
		'run',
		[
			'--case=fix',
			'--preview',
			'--attempts=2',
			'--model=local/first',
			'--model=script/fast',
		],
		signal,
	);
	expect(allow_run).not.toHaveBeenCalled();
});

test('denied or cancelled requests never run checks or trials', async () => {
	const { tool, run, allow_run } = setup();

	for (const action of ['verify', 'run']) {
		const args = { action, case_name: 'fix' };
		expect((await tool.run(args, signal)).text).toContain('/trust');
		await expect(
			tool.run(args, AbortSignal.abort()),
		).rejects.toThrow();
	}

	expect(allow_run).toHaveBeenCalledTimes(2);
	expect(run).not.toHaveBeenCalled();
});

test('verification and explicit trials use the selected project paths; only trials get a receipt', async () => {
	const { cwd, tool, run } = setup(true);

	const result = await tool.run(
		{ action: 'verify', case_name: 'fix', checkpoint: 'failed' },
		signal,
	);

	expect(result.shown).toBeUndefined();
	expect(run).toHaveBeenCalledWith(
		cwd,
		'verify',
		[
			'--case=fix',
			'--cases=' + join(cwd, '.svarness/checkpoints/failed'),
		],
		signal,
	);

	const trial = await tool.run(
		{
			action: 'run',
			case_name: 'fix',
			strategy: 'team',
			optimize: true,
			cheaper: 'script/fast',
			save_best: 'winner',
			record_checkpoints: 'retries',
		},
		signal,
	);

	expect(trial.shown).toContain('Workflow trial: fix');
	expect(run).toHaveBeenLastCalledWith(
		cwd,
		'run',
		[
			'--case=fix',
			'--attempts=1',
			'--strategy=' + join(cwd, '.svarness/strategies/team.json'),
			'--optimize',
			'--cheaper=script/fast',
			'--save-best=winner',
			'--checkpoints=' + join(cwd, '.svarness/checkpoints/retries'),
		],
		signal,
	);
});
