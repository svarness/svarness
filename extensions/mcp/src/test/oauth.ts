import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionPrivateFile } from 'svarness';
import { onTestFinished } from 'vite-plus/test';
import { start_fake_oauth_server } from '../../test/fake-oauth-server.ts';
import { McpSession } from '../session.ts';

export function oauth_file(dir: string): ExtensionPrivateFile {
	return test_file(join(dir, 'mcp-auth.json'));
}

export function test_file(path: string): ExtensionPrivateFile {
	const read = () =>
		existsSync(path) ? readFileSync(path, 'utf8') : '{}';

	const write = (text: string) =>
		writeFileSync(path, text, { mode: 0o600 });

	return {
		path,
		read,
		write,
		update(change) {
			const before = read();
			const after = change(before);

			if (after !== before) write(after);
		},
	};
}

export function oauth_dir() {
	const dir = mkdtempSync(join(tmpdir(), 'mcp-oauth-'));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

	return dir;
}

export async function oauth_fixture() {
	const dir = oauth_dir();
	const file = oauth_file(dir);
	const user = join(dir, 'mcp.json');
	const project = join(dir, 'project.json');
	const server = await start_fake_oauth_server();

	onTestFinished(() => server.stop());
	writeFileSync(
		user,
		JSON.stringify({
			mcpServers: {
				remote: { url: server.url, oauth: { scope: 'tools' } },
				local: { command: 'unused', enabled: false },
			},
		}),
	);

	const create = (trusted = false) =>
		new McpSession({
			cwd: dir,
			files: { user, project },
			env: {},
			trusted: () => trusted,
			oauth_file: file,
		});

	return { create, file, project, dir };
}

export async function oauth_session() {
	const { create, file, project } = await oauth_fixture();

	async function start(trusted = false) {
		const session = create(trusted);
		onTestFinished(() => session.stop());
		await session.start();

		return session;
	}

	return { session: await start(), start, file, project };
}
