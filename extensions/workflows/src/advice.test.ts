import { expect, test, vi } from 'vite-plus/test';
import { workflow_advice, type WorkflowAdvice } from './advice.ts';
import { eval_command } from './extension.ts';

const host = { case_name_pattern: '^[a-z-]+$', error_text: String };
const project = 'Project evals • latest comparison';
const history = 'Workspace history: tasks may differ.';
const signal = new AbortController().signal;

function ask(args: string, services: Partial<WorkflowAdvice>) {
	return eval_command(args, { signal }, { ...host, ...services });
}

test('/eval shows the latest comparison and next steps without querying sessions', async () => {
	let reads = 0;

	const text = await ask('', {
		eval_advice: async () => project,
		model_history() {
			reads++;

			return history;
		},
	});

	expect(text.sections[0].text).toBe(project);
	const commands = text.actions?.map((action) => action.command);
	expect(commands).toContain('/eval save [name]');
	expect(commands).toContain('/eval recommend [case]');
	expect(commands).toContain('/eval help');
	expect(text.sections[1].text).toContain('Which model should I try');
	expect(JSON.stringify(text)).not.toContain('--turn');
	expect(reads).toBe(0);
});

test('/eval recommend filters only project results, not workspace history', async () => {
	const services = {
		eval_advice: async (name?: string) => name ?? project,
		model_history: () => history,
	};

	expect((await ask('recommend', services)).sections).toEqual([
		{ text: project },
		{ text: history },
	]);
	expect(
		(await ask('recommend fix-login', services)).sections,
	).toEqual([{ text: 'fix-login' }, { text: history }]);
});

test('unknown commands and invalid case names show usage', async () => {
	for (const args of [
		'list',
		'save two words',
		'recommend two words',
		'recommend ../other',
	]) {
		const text = await ask(args, {});
		expect(text.actions?.[0].command).toBe('/eval save [name]');
		expect(text.actions?.map((a) => a.command)).toContain(
			'/eval recommend [case]',
		);
	}
});

test('advice uses the supplied case format and never accepts replay options', async () => {
	const reads: string[] = [];

	const tool = workflow_advice({
		...host,
		async eval_advice(name) {
			reads.push(name ?? 'latest');

			return project;
		},
		model_history: () => history,
	});

	expect(await tool.run({ case_name: 'a' }, signal)).toEqual({
		text: `${project}\n\n${history}`,
	});

	expect((await tool.run({ case_name: '' }, signal)).text).toContain(
		project,
	);
	expect(reads).toEqual(['a', 'latest']);
});

test('cancelled advice does not start a read or return a stale result', async () => {
	const controller = new AbortController();

	const eval_advice = vi.fn(async () => {
		controller.abort();

		return project;
	});

	const tool = workflow_advice({ ...host, eval_advice });
	await expect(tool.run({}, AbortSignal.abort())).rejects.toThrow();
	expect(eval_advice).not.toHaveBeenCalled();
	await expect(tool.run({}, controller.signal)).rejects.toThrow();
	expect(eval_advice).toHaveBeenCalledOnce();
});

test('an unavailable source does not hide the other evidence', async () => {
	const text = await ask('recommend', {
		async eval_advice() {
			throw new Error('unreadable file');
		},
		model_history: () => history,
	});

	expect(text.sections[0].text).toContain('unreadable file');
	expect(text.sections[1].text).toBe(history);
	expect(
		await ask('recommend', {
			eval_advice: async () => project,
		}),
	).toMatchObject({
		sections: [
			{ text: project },
			{ text: 'Workspace history unavailable.' },
		],
	});
});
