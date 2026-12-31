import { tick } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import { Questions, type Answer } from './questions.ts';

const live = () => new AbortController();

const spec = (question: string) => ({
	question,
	options: [{ label: 'yes' }, { label: 'no' }],
	multiple: false,
	free_text: false,
});

test('masked answers cannot be sent to a review screen', () => {
	const questions = new Questions();

	const secret = {
		...spec('Token?'),
		options: [],
		masked: true,
		free_text: true,
	};

	expect(() =>
		questions.ask([spec('Save?'), secret], live().signal),
	).toThrow('single text prompt');
	expect(questions.pending).toBeUndefined();
});

test('ask_in_turn waits behind the question that is waiting, in the order asked', async () => {
	const questions = new Questions();
	const first = questions.ask(spec('one'), live().signal);
	const second = questions.ask_in_turn(spec('two'), live().signal);
	const third = questions.ask_in_turn(spec('three'), live().signal);

	await tick();
	expect(questions.pending?.items[0].question).toBe('one');
	expect(() => questions.ask(spec('four'), live().signal)).toThrow(
		'Another question',
	);

	const yes: Answer = { kind: 'answered', picked: ['yes'] };

	questions.answer(questions.pending!.id, yes);
	expect(await first).toEqual(yes);
	await tick();
	expect(questions.pending?.items[0].question).toBe('two');
	questions.answer(questions.pending!.id, { kind: 'dismissed' });
	expect(await second).toEqual({ kind: 'dismissed' });
	await tick();
	expect(questions.pending?.items[0].question).toBe('three');
	questions.answer(questions.pending!.id, yes);
	expect(await third).toEqual(yes);
	expect(questions.pending).toBeUndefined();
});

test('ask_in_turn stopped while it waits its turn is never put', async () => {
	const questions = new Questions();
	const turn = live();
	const first = questions.ask(spec('one'), live().signal);
	const second = questions.ask_in_turn(spec('two'), turn.signal);

	await tick();
	turn.abort();
	expect(await second).toEqual({ kind: 'stopped' });
	expect(questions.pending?.items[0].question).toBe('one');
	questions.answer(questions.pending!.id, { kind: 'dismissed' });
	await first;
	expect(questions.pending).toBeUndefined();
});
