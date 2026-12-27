import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';

// Mirror the supported vp pack arguments without executing manifest text.
export function extension_build(command: string | undefined) {
	const prefix = 'vp pack --no-config ';
	assert(
		command && command.startsWith(prefix),
		`Unrecognised extension build: ${command}`,
	);

	const { positionals: entry, values } = parseArgs({
		args: command.slice(prefix.length).trim().split(/\s+/),
		allowPositionals: true,
		options: {
			minify: { type: 'boolean' },
			dts: { type: 'boolean' },
		},
	});

	assert(entry[0], `No extension entry in: ${command}`);

	return { entry, ...values };
}
