import { has_control } from '@svarness/local';
import { has_scheme } from '@svarness/presentation';
import { spawn } from 'node:child_process';
import { parse } from 'node:path';
import which from 'which';

export function can_open_url(target: string) {
	// Drive paths can parse as URLs on Windows. Files are for preview only.
	if (
		!has_scheme(target) ||
		has_control(target) ||
		parse(target).root
	)
		return false;

	const url = URL.parse(target);

	return (
		url !== null &&
		url.protocol !== 'file:' &&
		!/^(?:javascript|vbscript|data):$/.test(url.protocol)
	);
}

export async function open_url(url: string): Promise<boolean> {
	if (!can_open_url(url)) return false;

	let opener: string[] | undefined;

	if (process.platform === 'darwin') opener = ['open'];
	else if (process.platform === 'win32')
		opener = ['rundll32', 'url.dll,FileProtocolHandler'];
	else
		opener = [['xdg-open'], ['gio', 'open']].find(([bin]) =>
			which.sync(bin, { nothrow: true }),
		);

	if (!opener) return false;

	const child = spawn(opener[0], [...opener.slice(1), url], {
		stdio: 'ignore',
		detached: true,
	});

	return new Promise((resolve) => {
		child.once('error', () => resolve(false));
		child.once('spawn', () => resolve(true));
		child.unref();
	});
}
