import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	chmodSync,
	mkdtempDisposableSync,
	renameSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tag = 'v0.2.0';
const release = `https://github.com/svarness/desktop/releases/download/${tag}`;

using work = mkdtempDisposableSync(join(tmpdir(), 'desktop-pack-'));

async function download(target: string, sha256: string) {
	const name = `desktop-${tag}-${target}`;
	const response = await fetch(`${release}/${name}`);

	if (!response.ok)
		throw new Error(`${name}: HTTP ${response.status}`);
	const bytes = await response.bytes();

	if (createHash('sha256').update(bytes).digest('hex') !== sha256)
		throw new Error(`SHA-256 mismatch for ${name}`);

	const path = join(work.path, name);
	writeFileSync(path, bytes);

	return path;
}

const linux = await download(
	'linux-x86_64.tar.gz',
	'4eecaab4a3422d8bf85693cc3b05cac9f6a415175eb5386714b1305af66fb2ae',
);

const windows = await download(
	'windows-x86_64.zip',
	'4d3b45b39f36bd1ea73a4e8f3b02e9cb40e64fc8aee26d49462093315786a3b2',
);

// The package LICENSE covers both CLIs. Leave the test probes out.
execFileSync('tar', ['-xzf', linux, '-C', 'dist', 'desktop']);

renameSync('dist/desktop', 'dist/desktop.elf');

chmodSync('dist/desktop.elf', 0o755);

execFileSync('unzip', ['-o', windows, 'desktop.exe', '-d', 'dist']);
