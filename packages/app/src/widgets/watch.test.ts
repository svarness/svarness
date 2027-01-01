import { Conversation } from '@svarness/core';
import type { WidgetSource } from '@svarness/domain';
import { rejects } from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vite-plus/test';
import { run_command } from '../commands/run.ts';
import { Settings } from '../settings/settings.svelte.ts';
import { test_services } from '../test/services.ts';
import { watch_sources as sources } from '../test/watch-sources.ts';
import { create_usage_source } from './usage-source.svelte.ts';
import { parse_watch } from './watch-completion.ts';

test('/watch arguments take key=value, quoted values and a positional first required argument', () => {
	expect(parse_watch('file greet.ts', sources)).toEqual({
		source: 'file',
		args: { path: 'greet.ts' },
	});
	expect(parse_watch('file path="my file.ts"', sources).args).toEqual(
		{
			path: 'my file.ts',
		},
	);
	expect(parse_watch('file "my file.ts"', sources).args).toEqual({
		path: 'my file.ts',
	});
	expect(parse_watch('usage scope=workspace', sources).args).toEqual({
		scope: 'workspace',
	});
	expect(parse_watch('git_status', sources).args).toEqual({});
	expect(() => parse_watch('shell ls', sources)).toThrow(
		'Sources: file, usage, git_status',
	);
	expect(() => parse_watch('', sources)).toThrow('Usage: /watch');
	expect(() => parse_watch('git_status x', sources)).toThrow(
		'takes no more arguments',
	);
});

test('the commands start, list and stop widgets, and report bad input', async () => {
	let signal!: AbortSignal;

	const thing: WidgetSource = {
		name: 'thing',
		description: 'A thing.',
		args: {
			key: { type: 'string', required: true, description: 'k' },
		},
		start(_args, emit, s) {
			signal = s;
			emit({ text: 'v', status: 'ok' });
		},
	};

	const chat = new Conversation({
		model: { async reply() {} },
		sources: [thing],
	});

	const run = (text: string) =>
		run_command(text, chat, new Settings());

	expect(await run('/widgets')).toMatchObject({
		text: {
			sections: [
				{ text: expect.stringContaining('No live widgets') },
			],
		},
	});
	expect(await run('/watch thing abc')).toMatchObject({
		text: expect.stringContaining(
			'Watching thing key=abc (widget #1',
		),
	});
	expect(await run('/widgets')).toMatchObject({
		kind: 'message',
		text: {
			sections: [
				{
					rows: [
						{
							label: '#1 thing key=abc',
							value: 'ok • pinned',
							tone: 'success',
						},
					],
				},
			],
		},
	});
	await rejects(run('/watch thing'), /needs key/);
	await rejects(run('/unwatch nope'), /Usage: \/unwatch/);
	await rejects(run('/unwatch 5'), /No live widget 5/);
	expect(await run('/unwatch 1')).toMatchObject({
		text: 'Stopped widget 1.',
	});
	expect(signal.aborted).toBe(true);
	chat.dispose();
});

test('the usage source emits now and again after each turn, and stops with its widget', async () => {
	let turns = 0;

	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({ type: 'text', delta: 'hi' });
			},
		},
	});

	const services = test_services();

	const source = create_usage_source(chat, {
		usage(scope) {
			const summary = services.usage(scope);
			summary.totals.turns = turns++;

			return summary;
		},
	});

	const texts: string[] = [];
	const control = new AbortController();
	await source.start(
		{ scope: 'workspace' },
		(value) => texts.push(value.text),
		control.signal,
	);
	await sleep(20);
	expect(texts).toHaveLength(1);
	expect(texts[0]).toBe(
		'This workspace: 0 turns  0 requests  0 tool calls  │  ↑0  ↓0  │  0.0s',
	);
	await chat.send('go');
	await sleep(20);
	expect(texts.at(-1)).to_start_with('This workspace: ');
	expect(texts.length).toBeGreaterThanOrEqual(2);
	const seen = texts.length;
	control.abort();
	await chat.send('again');
	await sleep(20);
	expect(texts).toHaveLength(seen);
	const bad: string[] = [];
	await source.start(
		{ scope: 'galaxy' },
		(v) => bad.push(v.text),
		control.signal,
	);
	expect(bad).toEqual(['scope must be session or workspace.']);
	chat.dispose();
});
