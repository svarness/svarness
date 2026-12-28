import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { readdir, unlink } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { ExtensionJson } from 'svarness';
import * as v from 'valibot';
import type { ExtensionPeerHost } from './host.ts';

export const peer_id = v.pipe(v.string(), v.uuid());

function peer_directory() {
	const uid = process.getuid?.();

	if (uid === undefined)
		throw new Error('Local Unix sockets are unavailable.');
	const dir = `/tmp/svarness-peers-${uid}`;
	mkdirSync(dir, { mode: 0o700, recursive: true });
	const stat = lstatSync(dir);

	if (
		!stat.isDirectory() ||
		stat.uid !== uid ||
		(stat.mode & 0o077) !== 0
	)
		throw new Error('Session socket directory is not private.');

	return dir;
}

export function peer_sockets(
	host: Pick<ExtensionPeerHost, 'parse_identity' | 'helpers'>,
) {
	const dir = peer_directory();
	const instance = randomUUID();
	const socket = (key: string) => join(dir, key);
	const lifetime = new AbortController();

	function exchange(
		key: string,
		path: string,
		signal: AbortSignal,
		body?: string,
	) {
		return new Promise<IncomingMessage>((resolve, reject) => {
			const req = request(
				{
					socketPath: socket(key),
					path: '/' + path,
					method: body ? 'POST' : 'GET',
					agent: false,
					signal: AbortSignal.any([
						signal,
						AbortSignal.timeout(2000),
					]),
				},
				resolve,
			);

			req.once('error', reject);
			req.end(body);
		});
	}

	async function get(
		key: string,
		path: string,
		signal = lifetime.signal,
	): Promise<ExtensionJson | undefined> {
		const res = await exchange(key, path, signal);
		const status = res.statusCode ?? 0;

		if (status >= 200 && status < 300)
			return JSON.parse(await text(res));
		res.resume();
	}

	async function offer(
		key: string,
		token: string,
		to: string,
		signal: AbortSignal,
	) {
		const body = JSON.stringify({ sender: instance, token, to });
		const res = await exchange(key, '', signal, body);
		res.resume();

		return res.statusCode;
	}

	async function online(signal: AbortSignal) {
		signal.throwIfAborted();

		const probes = (await readdir(dir))
			.filter((key) => key !== instance && v.is(peer_id, key))
			.map((key) => probe(key, signal));

		const results = await Promise.all(probes);
		signal.throwIfAborted();

		return results.filter((p) => p !== undefined);
	}

	async function probe(key: string, signal: AbortSignal) {
		try {
			const identity = await get(key, '', signal);

			if (identity !== undefined)
				return { key, peer: host.parse_identity(identity) };
		} catch (error) {
			if (host.helpers.has_code(error, 'ECONNREFUSED'))
				await unlink(socket(key)).catch(() => {});
		}
	}

	return {
		instance,
		path: socket(instance),
		online,
		get,
		offer,
		lifetime,
	};
}
