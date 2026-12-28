import type { ExtensionTrace, ExtensionTraceSpan } from 'svarness';
import { expect, test } from 'vite-plus/test';
import { workflow_trace } from './trace.ts';

function span(
	id: number,
	exit_code: number,
	changes: Partial<ExtensionTraceSpan> = {},
): ExtensionTraceSpan {
	return {
		id,
		kind: 'tool',
		name: 'run_command',
		model: null,
		started_at: id * 20,
		ended_at: id * 20 + 10,
		duration: '10ms',
		failed: exit_code !== 0,
		exit_code,
		...changes,
	};
}

function turn(
	turn: number,
	spans: ExtensionTraceSpan[],
): ExtensionTrace['turns'][number] {
	return {
		turn,
		label: String(turn),
		started_at: turn * 100,
		spans,
		failures: spans.filter((s) => s.failed).length,
		running: false,
		reverted: null,
	};
}

test('first completed failure and later completed calls are evidence, not proof of recovery', () => {
	const text = workflow_trace({
		capped: false,
		turns: [
			turn(4, [
				span(1, 1, {
					name: 'read',
					ended_at: 53,
					duration: null,
					exit_code: null,
				}),
				span(2, 127),
				span(3, 0),
				span(4, 7, { kind: 'check' }),
			]),
		],
	});

	expect(text).toContain(
		'First recorded failure: tool run_command │ exit code 127  10ms • span #2',
	);
	expect(text).toContain(
		'Later, no error recorded: tool run_command │ exit code 0',
	);
	expect(text).toContain('Failed: tool read • span #1');
	expect(text).toContain('Failed: check │ exit code 7');
	expect(text).toContain('Later calls do not prove recovery');
});

test('the selected turn keeps rewound runs separate and excludes overlapping and incomplete follow-ups', () => {
	const text = workflow_trace(
		{
			capped: false,
			turns: [
				{
					...turn(5, [
						span(1, 1, { ended_at: 47 }),
						span(2, 0),
						span(3, 0, { ended_at: null }),
					]),
					label: '5.1',
					reverted: 'rewind',
				},
				{ ...turn(5, []), label: '5.2' },
				turn(6, [span(1, 1, { name: 'other' })]),
			],
		},
		5,
	);

	expect(text).toContain('Turn 5.1: Rewound • unfinished calls');
	expect(text).toContain('Turn 5.2\nNo failures recorded.');
	expect(text).not.toMatch(/other|exit code 0|Later, no error/);
});

test('bounds failed runs and calls, preserving the first and last failures', () => {
	const text = workflow_trace({
		capped: false,
		turns: Array.from({ length: 5 }, (_, i) =>
			turn(
				i + 1,
				Array.from({ length: 12 }, (_, n) => span(n + 1, n + 1)),
			),
		),
	});

	expect(text).toContain('latest 3 of 5');
	expect(text).toContain('Turn 5');
	expect(text).toContain('exit code 1  10ms');
	expect(text).toContain('9 omitted');
	expect(text).toContain('exit code 12  10ms');
	expect(text).not.toMatch(/Turn [12]|exit code 2\b/);
});

test('distinguishes empty, incomplete and failure-free traces and withholds unsafe identifiers', () => {
	expect(workflow_trace({ capped: false, turns: [] })).toContain(
		'Nothing is recorded',
	);
	expect(
		workflow_trace({ capped: false, turns: [turn(1, [])] }),
	).toContain('No failures recorded');
	const missing = workflow_trace({ capped: true, turns: [] }, 2);
	expect(missing).toContain('older ones are left out');
	expect(missing).toContain('Turn 2 is not in the retained trace');
	expect(
		workflow_trace({
			capped: false,
			turns: [turn(1, [span(1, 1, { name: 'read\nprivate' })])],
		}),
	).not.toContain('private');
});
