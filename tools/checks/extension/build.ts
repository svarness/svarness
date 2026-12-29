import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'vite';

const client_config = 'client-vite.ts';

// Mirror the supported vp pack arguments without executing manifest text.
export function extension_build(command: string | undefined) {
	const prefix = 'vp pack --no-config ';
	assert(
		command && command.startsWith(prefix),
		`Unrecognised extension build: ${command}`,
	);

	const [pack, ...stages] = command
		.slice(prefix.length)
		.split(/\s*&&\s*/);

	if (stages.length)
		assert.deepEqual(
			stages,
			[`vp build --config ${client_config}`],
			`Unrecognised extension build: ${command}`,
		);

	const { positionals: entry, values } = parseArgs({
		args: pack.trim().split(/\s+/),
		allowPositionals: true,
		options: {
			minify: { type: 'boolean' },
			dts: { type: 'boolean' },
		},
	});

	assert(entry[0], `No extension entry in: ${command}`);

	return { entry, ...values, client: stages.length > 0 };
}

// Compare Vite's final output, including HTML and CSS rewritten after bundling.
export async function client_inputs(cwd: string, installed: string) {
	const result = await build({
		configFile: join(cwd, client_config),
		build: { write: false },
		logLevel: 'silent',
	});

	assert('output' in result);
	const inputs = new Set<string>();
	assert.deepEqual(
		new Set(readdirSync(installed)),
		new Set(result.output.map((file) => file.fileName)),
	);

	for (const file of result.output) {
		const path = join(installed, file.fileName);
		const bytes = file.type === 'chunk' ? file.code : file.source;
		assert(
			readFileSync(path).equals(Buffer.from(bytes)),
			`Bundle mismatch: ${path}`,
		);

		if (file.type === 'chunk')
			for (const id of file.moduleIds) inputs.add(id);
	}

	return inputs;
}
