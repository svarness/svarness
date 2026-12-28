import { describe, expect, test } from 'vite-plus/test';
import { HoldSpace, type SpaceEvent } from './hold-space.ts';

function setup(starts = true) {
	const calls: string[] = [];
	let due: (() => void) | undefined;

	const hold = new HoldSpace(
		{
			start: (typed) => {
				calls.push(`start ${typed}`);

				return starts && 'infer-release';
			},
			stop: () => calls.push('stop'),
		},
		(fn) => ((due = fn), () => (due = undefined)),
	);

	const space = (kind: SpaceEvent['kind'], at: number) =>
		hold.space({ kind, at });

	return { hold, calls, space, fire: () => due?.() };
}

describe('with repeat and release events', () => {
	test('a hold of 300 ms starts and release stops', () => {
		const { calls, space } = setup();

		expect(space('press', 0)).toBe(false);
		expect(space('repeat', 200)).toBe(false);
		expect(space('repeat', 320)).toBe(true);
		expect(space('repeat', 360)).toBe(true);
		expect(space('release', 400)).toBe(true);
		expect(calls).toEqual(['start 2', 'stop']);
	});

	test('a tap is a space', () => {
		const { calls, space } = setup();

		expect(space('press', 0)).toBe(false);
		expect(space('release', 80)).toBe(false);
		expect(calls).toEqual([]);
	});

	test('another key cancels a pending hold', () => {
		const { hold, calls, space } = setup();

		space('press', 0);
		hold.other();
		space('repeat', 500);
		expect(calls).toEqual([]);
	});

	test('a failed start leaves Space as text', () => {
		const { hold, space } = setup(false);

		space('press', 0);
		expect(space('repeat', 400)).toBe(false);
		expect(hold.recording).toBe(false);
	});
});

test('Ghostty sends plain spaces and a release on each successive hold', () => {
	const { calls, space, fire } = setup();

	for (const at of [0, 1000]) {
		expect(space('press', at)).toBe(false);
		expect(space('press', at + 500)).toBe(false);
		expect(space('press', at + 530)).toBe(true);
		expect(space('release', at + 600)).toBe(true);
		expect(calls.at(-1)).toBe('stop');
		fire();
	}

	expect(calls).toEqual(['start 2', 'stop', 'start 2', 'stop']);
});

describe('with presses only', () => {
	test('a run of presses starts, and stops when the run ends', () => {
		const { calls, space, fire } = setup();

		space('press', 0);
		space('press', 500);
		expect(space('press', 530)).toBe(true);
		expect(space('press', 560)).toBe(true);
		expect(calls).toEqual(['start 2']);
		fire();
		expect(calls).toEqual(['start 2', 'stop']);
	});

	test('a double tap is two spaces', () => {
		const { calls, space } = setup();

		space('press', 0);
		space('press', 400);
		expect(calls).toEqual([]);
	});

	test('slow presses never start', () => {
		const { calls, space } = setup();

		for (let at = 0; at < 3000; at += 400) space('press', at);
		expect(calls).toEqual([]);
	});
});

test('started() makes the next press stop', () => {
	const { hold, calls, space } = setup();

	hold.started();
	expect(hold.recording).toBe(true);
	expect(space('press', 10)).toBe(true);
	expect(calls).toEqual(['stop']);
});
