import { ChildProcess, spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { expect, test, vi } from 'vite-plus/test';
import { pw_command, pw_record } from './recorder.ts';

vi.mock('node:child_process', { spy: true });

vi.mock('which', () => ({ default: { sync: () => 'pw-record' } }));

function record() {
	const child = Object.assign(new ChildProcess(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill: vi.fn(() => true),
	});

	vi.mocked(spawn).mockReturnValueOnce(child);
	const error = vi.fn();
	const recording = pw_record({ data() {}, error });

	return { child, recording, error };
}

test('pw-record runs unbuffered through stdbuf when it is there', () => {
	expect(pw_command(() => '/usr/bin/stdbuf').slice(0, 3)).toEqual([
		'stdbuf',
		'-o0',
		'pw-record',
	]);
	expect(pw_command(() => null)[0]).toBe('pw-record');
});

test('reports the last recorder error even when stderr finishes after exit', () => {
	const { child, error } = record();
	child.stderr.write('warning\npw-record: failed to connect: ');
	child.emit('exit', 1, null);
	child.stderr.write('Host is down\n\n');
	child.emit('close', 1, null);
	expect(error).toHaveBeenCalledExactlyOnceWith(
		'Recording failed: pw-record: failed to connect: Host is down',
	);
});

test('reports the exit code when the recorder gives no reason', () => {
	const { child, error } = record();
	child.emit('close', 1, null);
	expect(error).toHaveBeenCalledExactlyOnceWith(
		'Recording failed: pw-record exited with code 1.',
	);
});

test('a spawn error is not reported again when the pipes close', () => {
	const { child, error } = record();
	child.emit('error', new Error('Permission denied'));
	child.emit('close', -1, null);
	expect(error).toHaveBeenCalledExactlyOnceWith(
		'Recording failed: Permission denied',
	);
});

test('stopping a recording does not report a failure', () => {
	const { child, recording, error } = record();
	recording.stop();
	child.emit('close', 130, null);
	expect(error).not.toHaveBeenCalled();
});
