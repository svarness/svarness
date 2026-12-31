import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';

const sql_url =
	/new URL\(\s*(['"])(\.{1,2}\/[^'"]*\.sql)\1\s*,\s*import\.meta\.url\s*,?\s*\)/g;

export function sql_assets(root: string) {
	const found = new Map<string, string>();

	const plugin = {
		name: 'sql-assets',
		enforce: 'pre',
		transform(this: void, code, id) {
			const path = id.split('?')[0];

			if (path.includes('node_modules') || !code.includes('.sql'))
				return;

			const out = code.replace(sql_url, (match, _quote, name) => {
				const source = resolve(dirname(path), name);

				if (!existsSync(source)) return match;

				const target = `sql/${relative(root, source).replaceAll('\\', '/')}`;

				found.set(target, source);

				return `new URL('./${target}', import.meta.url)`;
			});

			return out === code ? undefined : { code: out, map: null };
		},
	} satisfies Plugin;

	return { plugin, found };
}
