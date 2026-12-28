import { createHash } from 'node:crypto';
import type { ExtensionPrivateFile } from 'svarness';
import * as v from 'valibot';
import type { Catalog } from './client.ts';
import type { McpServer } from './config.ts';
import {
	mcp_oauth_store,
	type McpOAuthState,
} from './oauth/store.ts';

// McpConnection.start validates the catalog after the cache key matches.
const entry = v.object({ key: v.string(), catalog: v.unknown() });

export type CacheEntry = v.InferOutput<typeof entry>;

const digest = (
	value:
		| [string, string, string]
		| [McpServer, McpOAuthState['tokens']],
) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The file name identifies a workspace slot. A different command, expanded
// credential, exposure setting or sign-in must miss, not inherit that slot.
export function catalog_cache(
	server: McpServer,
	cwd: string,
	file: (id: string) => ExtensionPrivateFile,
	auth?: ExtensionPrivateFile,
) {
	const cache = file(digest([cwd, server.source, server.name]));

	const store =
		server.kind === 'http' && server.oauth && auth
			? mcp_oauth_store(auth, server.name, server.url)
			: undefined;

	const key = () => digest([server, store?.load()?.tokens]);

	return {
		read(): CacheEntry | undefined {
			try {
				const saved = v.safeParse(entry, JSON.parse(cache.read()));

				if (saved.success && saved.output.key === key())
					return saved.output;
			} catch {
				// A missing or damaged cache falls back to discovery.
			}
		},
		write(catalog?: Catalog) {
			try {
				cache.write(
					catalog ? JSON.stringify({ key: key(), catalog }) : '{}',
				);
			} catch {
				// Failure to save a hint must not disconnect a live server.
			}
		},
	};
}
