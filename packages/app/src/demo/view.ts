import type { Step } from './step.ts';

export const tour_view = {
	name: 'workspace-files',
	script: [
		"const listing = await tools.workspace.list({path: '.'});",
		"const names = listing.split('\\n').filter((n) => n && !n.endsWith('/') && !n.startsWith('[')).slice(0, 12);",
		'const files = [];',
		'for (const name of names) {',
		'\tconst text = await tools.workspace.read({path: name});',
		"\tconst lines = text.split('\\n').length - (text.endsWith('\\n') ? 1 : 0);",
		'\tfiles.push({ name, lines, kb: Math.round(text.length / 102.4) / 10 });',
		'}',
		'files.sort((a, b) => b.lines - a.lines);',
		'const rows = files.map((f) => ({ label: f.name, value: f.lines }));',
		'const small = files.filter((f) => f.lines < 100).length;',
		'const total = files.reduce((sum, f) => sum + f.lines, 0);',
		'return {',
		"\ttype: 'box',",
		'\tgap: 1,',
		'\tchildren: [',
		"\t\t{ type: 'text', bold: true, text: `${files.length} files, ${total} lines` },",
		"\t\t{ type: 'chart', title: 'Lines per file', chart_type: 'bar', rows },",
		'\t\t{',
		"\t\t\ttype: 'box',",
		'\t\t\tchildren: files.map((f) => ({',
		"\t\t\t\ttype: 'text',",
		'\t\t\t\tpre: true,',
		'\t\t\t\tchildren: [',
		"\t\t\t\t\tf.name.padEnd(18, ' '),",
		"\t\t\t\t\t{ type: 'span', fg: '#888888', text: `${f.lines} lines  ${f.kb} KB` },",
		'\t\t\t\t],',
		'\t\t\t})),',
		'\t\t},',
		"\t\t{ type: 'progress', value: small, max: files.length, label: 'files under 100 lines' },",
		'\t],',
		'};',
	].join('\n'),
};

export const view: Step = async (ctx) => {
	const { say, run_tool, head, next, unavailable } = ctx;
	const { views } = ctx.input;
	await head();

	if (!views) return unavailable('Views');
	await say(
		'I write a script that runs in a sandbox over the workspace and returns a structured view tree.\n\n',
	);

	const result = await run_tool('create_view', () =>
		views.create(tour_view.name, tour_view.script),
	);

	await say(
		[
			!result.is_error
				? 'The script counted lines in every file and returned `box`, `text`, `chart` and `progress` nodes.'
				: result.text,
			'',
			'Try: ask `make a view` again after an edit step and the numbers change. The script is read-only and cannot run code outside the sandbox.',
			'',
			next(),
		].join('\n'),
	);
};
