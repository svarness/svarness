import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type CheckTokens = { checks: string; bin: string };

const source_checks = (here: string) => join(here, '..', 'checks');

export function bundled_checks_dir(
	here: string = import.meta.dirname,
): string | undefined {
	const bundled = join(here, 'eval-checks');

	if (existsSync(join(bundled, 'file-text.js'))) return bundled;

	const source = source_checks(here);

	if (existsSync(join(source, 'file-text.ts'))) return source;
}

export function check_tokens(workspace: string): CheckTokens {
	const checks = bundled_checks_dir();

	if (!checks)
		throw new Error('The shared check scripts are missing.');

	return { checks, bin: join(workspace, 'node_modules', '.bin') };
}

export const expand_tokens = (
	arg: string,
	dir: string,
	tokens: CheckTokens,
) => {
	// Cases name the published scripts even when running from source.
	if (tokens.checks === source_checks(import.meta.dirname))
		arg = arg.replaceAll(/(\{checks\}\/[\w-]+)\.js\b/g, '$1.ts');

	return arg
		.replaceAll('{case}', dir)
		.replaceAll('{checks}', tokens.checks)
		.replaceAll('{bin}', tokens.bin);
};
