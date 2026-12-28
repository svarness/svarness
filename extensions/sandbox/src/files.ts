import type { Sandbox, ShellResult } from './contracts.ts';

export const quote = (value: string) =>
	`'${value.replaceAll("'", `'\\''`)}'`;

export const script_command = (
	script: string,
	args: readonly string[],
) => `sh -c ${quote(script)} sh ${args.map(quote).join(' ')}`;

const guest_regular_file = `[ -d "$p" ] && exit 7
[ -f "$p" ] || exit 5
s=$(wc -c < "$p") || exit 3
[ "$s" -le "$3" ] || { echo "$s"; exit 6; }`;

// Hand-back stays inside the repository, even through a symlink.
export const check_script = `r=$1; q=$2
[ -e "$q" ] || exit 3
p=$(readlink -f -- "$q") || exit 3
case "$p" in "$r"|"$r"/*) ;; *) exit 4 ;; esac
${guest_regular_file}
printf '%s\\n' "$p"`;

export const guest_file_script = `p=$2
[ -e "$p" ] || exit 3
${guest_regular_file}
readlink -f -- "$p" || exit 3`;

class ScriptFailure extends Error {
	readonly exit_code: number;

	constructor(message: string, exit_code: number) {
		super(message);
		this.exit_code = exit_code;
	}
}

function script_error(
	result: ShellResult,
	problems: ReadonlyMap<number, string> = new Map(),
) {
	const code = result.exit_code ?? -1;

	const missing =
		'Path missing, inaccessible, or not a real file/directory.';

	const known = new Map([
		[3, missing],
		[4, 'Path is outside the sandbox workspace.'],
		[5, missing],
		[7, 'Expected a file, not a directory.'],
		...problems,
	]);

	return new ScriptFailure(
		known.get(code) ??
			`The sandbox could not run the file command (exit ${code}): ${result.stderr.trim() || result.stdout.trim()}`,
		code,
	);
}

export async function run_script(
	sandbox: Pick<Sandbox, 'shell'>,
	script: string,
	args: readonly string[],
	signal?: AbortSignal,
	problems?: ReadonlyMap<number, string>,
) {
	const result = await sandbox.shell(script_command(script, args), {
		signal,
	});

	if (result.exit_code !== 0) throw script_error(result, problems);

	return result.stdout;
}

export const error_text = (cause: unknown) =>
	cause instanceof Error ? cause.message : String(cause);
