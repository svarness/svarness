#!/usr/bin/env node
import { spawn } from 'node:child_process';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const minimum = [26, 4];

const [major = 0, minor = 0] = process.versions.node
	.split('.')
	.map(Number);

if (
	major < minimum[0] ||
	(major === minimum[0] && minor < minimum[1])
) {
	console.error(
		`svarness needs Node ${minimum.join('.')} or later; this is Node ${process.versions.node}.`,
	);
	process.exit(1);
}

const flags = [
	'--experimental-ffi',
	'--disable-warning=ExperimentalWarning',
	'--conditions=svelte-custom-renderer',
];

const main = new URL('./main.js', import.meta.url);

if (flags.every((flag) => process.execArgv.includes(flag))) {
	// Enable caching in the process loading main, without changing its environment.
	Module.enableCompileCache();
	await import(main.href);
} else {
	const child = spawn(
		process.execPath,
		[
			...flags,
			fileURLToPath(import.meta.url),
			...process.argv.slice(2),
		],
		{ stdio: 'inherit' },
	);

	process.on('SIGINT', () => {});

	for (const signal of ['SIGTERM', 'SIGHUP'] as const)
		process.on(signal, () => child.kill(signal));

	child.on('exit', (code, signal) => {
		if (signal) process.kill(process.pid, signal);
		else process.exit(code ?? 1);
	});
}
