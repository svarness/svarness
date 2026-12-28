import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evaluation, ExtensionSession } from 'svarness';
import type { ReplayRequest } from './request.ts';
import { capture_turn, replay_turns, type SaveHost } from './save.ts';
import { workflow_trace } from './trace.ts';

export type WorkflowSession = SaveHost['session'] &
	Pick<
		ExtensionSession,
		'allow_run' | 'model' | 'models' | 'model_history' | 'trace'
	>;

type WorkflowHost = {
	workspace: string;
	session: WorkflowSession;
	engine: Evaluation;
};

function current({ session }: WorkflowHost) {
	const { provider, model } = session.model();

	return provider && model ? provider + '/' + model : undefined;
}

async function available_models(
	session: WorkflowSession,
	query: string,
) {
	const terms = query.toLowerCase().split(/\s+/);
	const models = await session.models();

	const matches = models
		.filter(({ provider, id, name }) => {
			const text = `${provider}/${id} ${name}`.toLowerCase();

			return terms.every((t) => text.includes(t));
		})
		.map(({ provider, id, name }) => `${name}: ${provider}/${id}`);

	return [
		`${matches.length} matching configured models. Narrow model_query for more.`,
		...matches.slice(0, 20),
	].join('\n');
}

async function inventory(
	pattern: string,
	dir: string,
	kind: 'directory' | 'json',
) {
	const case_name_pattern = new RegExp(pattern);

	const entries = await readdir(dir, { withFileTypes: true }).catch(
		(error) => {
			if (error.code === 'ENOENT') return [];
			throw error;
		},
	);

	return (
		entries
			.flatMap((entry) => {
				if (kind === 'directory' && entry.isDirectory())
					return [entry.name];

				if (
					kind === 'json' &&
					entry.isFile() &&
					entry.name.endsWith('.json')
				)
					return [entry.name.slice(0, -5)];

				return [];
			})
			.filter((name) => case_name_pattern.test(name))
			.sort()
			.slice(0, 30)
			.join(', ') || 'none'
	);
}

const checkpoint_root = (workspace: string) =>
	join(workspace, '.svarness', 'checkpoints');

const strategy_root = (workspace: string) =>
	join(workspace, '.svarness', 'strategies');

async function inspect_workflow(
	host: WorkflowHost,
	input: ReplayRequest,
) {
	const { workspace, session, engine } = host;
	const pattern = engine.case_name_pattern;
	const trace = session.trace();
	const root = checkpoint_root(workspace);

	const cases = input.checkpoint
		? join(root, input.checkpoint)
		: engine.cases_folder(workspace);

	return [
		trace && workflow_trace(trace, input.turn ?? undefined),
		replay_turns(session),
		`Cases: ${await inventory(pattern, cases, 'directory')}`,
		`Strategies: ${await inventory(pattern, strategy_root(workspace), 'json')}`,
		`Checkpoint sets: ${await inventory(pattern, root, 'directory')}`,
		`Current model: ${current(host) ?? 'not selected'}`,
		input.model_query != null &&
			(await available_models(session, input.model_query)),
	]
		.filter(Boolean)
		.join('\n');
}

function trial_args(
	host: WorkflowHost,
	input: ReplayRequest,
	name: string,
) {
	const args = [`--case=${name}`];

	const model = (id: string) => {
		if (id !== 'current') return id;
		const selected = current(host);

		if (!selected)
			throw new Error('Select a model or specify provider/model.');

		return selected;
	};

	const root = checkpoint_root(host.workspace);

	if (input.checkpoint)
		args.push(`--cases=${join(root, input.checkpoint)}`);

	if (input.action === 'verify') return args;

	if (input.action === 'preview') args.push('--preview');
	args.push(`--attempts=${input.attempts ?? 1}`);

	for (const id of input.models ??
		(input.strategy ? [] : ['current']))
		args.push(`--model=${model(id)}`);

	if (input.strategy)
		args.push(
			`--strategy=${join(strategy_root(host.workspace), input.strategy + '.json')}`,
		);

	if (input.skill) args.push(`--skill=${input.skill}`);

	if (input.optimize) args.push('--optimize');

	if (input.cheaper) args.push(`--cheaper=${model(input.cheaper)}`);

	if (input.save_best) args.push(`--save-best=${input.save_best}`);

	if (input.record_checkpoints)
		args.push(
			`--checkpoints=${join(root, input.record_checkpoints)}`,
		);

	return args;
}

export async function perform(
	host: WorkflowHost,
	input: ReplayRequest,
	signal: AbortSignal,
) {
	if (input.action === 'inspect')
		return inspect_workflow(host, input);
	const name = input.case_name;

	if (!name) throw new Error('A case name is required.');

	if (input.action === 'capture')
		return capture_turn(
			host,
			{
				name,
				turn: input.turn ?? undefined,
				argv: input.check ?? undefined,
			},
			signal,
		);
	const args = trial_args(host, input, name);

	if (
		input.action !== 'preview' &&
		!(await host.session.allow_run(
			'Replay setup and checks run commands as you.',
		))
	)
		throw new Error(
			'Not run. Project checks need a trusted workspace. See /trust.',
		);
	signal.throwIfAborted();

	if (input.action === 'run' && input.record_checkpoints)
		await mkdir(checkpoint_root(host.workspace), {
			recursive: true,
			mode: 0o700,
		});
	signal.throwIfAborted();

	return host.engine.run(
		host.workspace,
		input.action === 'verify' ? 'verify' : 'run',
		args,
		signal,
	);
}
