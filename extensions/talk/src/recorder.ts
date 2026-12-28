import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import which from 'which';
import { sample_rate } from './provider.ts';

type Recording = { stop(): void };

export type Recorder = (on: {
	data(pcm: Uint8Array<ArrayBuffer>): void;
	error(message: string): void;
}) => Recording;

const pw_args = [
	'--raw',
	'--latency',
	'20ms',
	'--rate',
	String(sample_rate),
	'--channels',
	'1',
	'--format',
	's16',
	'-',
];

export function pw_command(which: (name: string) => string | null) {
	return which('stdbuf')
		? ['stdbuf', '-o0', 'pw-record', ...pw_args]
		: ['pw-record', ...pw_args];
}

export const pw_record: Recorder = (on) => {
	if (!which.sync('pw-record', { nothrow: true })) {
		on.error(
			'Talk records with pw-record (PipeWire), which is not installed.',
		);

		return { stop() {} };
	}

	const [command, ...args] = pw_command((name) =>
		which.sync(name, { nothrow: true }),
	);

	const child = spawn(command, args, {
		stdio: ['ignore', 'pipe', 'pipe'],
	});

	let stopped = false;
	let last_error = '';

	function fail(reason: string) {
		if (stopped) return;
		stopped = true;
		on.error(`Recording failed: ${reason}`);
	}

	createInterface({ input: child.stderr }).on('line', (line) => {
		last_error = line.trim() || last_error;
	});
	child.stdout.on('data', (chunk: Buffer) => {
		if (!stopped) on.data(new Uint8Array(chunk));
	});
	child.once('error', (error) => fail(error.message));
	// stderr can still have data after exit. Wait for both pipes to close.
	child.once('close', (code, signal) => {
		if (code === 0) return;

		const reason = signal
			? `stopped by ${signal}`
			: `exited with code ${code}`;

		fail(last_error || `pw-record ${reason}.`);
	});

	return {
		stop() {
			if (stopped) return;
			stopped = true;
			child.kill('SIGINT');
		},
	};
};
