import type { LocalWorkspace } from 'svarness';

function unused(): never {
	throw new Error('Unexpected host call');
}

export function local_ports(root: string): LocalWorkspace['ports'] {
	return {
		root,
		tools: { read: unused, list: unused, codemode: unused },
		writer: {
			resolve: unused,
			snapshot: unused,
			write: unused,
			remove: unused,
		},
		shell: { cwd: root, run: unused },
		views: { run: unused },
	};
}
