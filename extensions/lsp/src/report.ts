import {
	check_files,
	diagnostic_counts,
	diagnostic_sections,
} from './diagnostics.ts';
import type { LspSession } from './session.ts';

export async function report_changes(
	session: LspSession,
	files: readonly string[],
	signal: AbortSignal,
) {
	const checks = await check_files(
		session,
		files.filter((file) => session.handles(file)),
		undefined,
		signal,
	);

	if (signal.aborted || checks.every((check) => check.quiet))
		return undefined;

	const counts = diagnostic_counts(checks);
	const { files: total, found, clean, failed, incomplete } = counts;

	const summary = [
		`Diagnostics: ${total} ${total === 1 ? 'file' : 'files'}`,
		found && `${found} with diagnostics`,
		clean && `${clean} clean`,
		failed && `${failed} failed`,
		incomplete && `${incomplete} incomplete`,
	]
		.filter(Boolean)
		.join('  ');

	return { summary, sections: diagnostic_sections(checks) };
}
