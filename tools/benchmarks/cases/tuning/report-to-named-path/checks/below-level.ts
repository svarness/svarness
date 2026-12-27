import { readFileSync } from 'node:fs';

const expected_below_items = ['gaskets', 'washers'];

const report_lines = readFileSync(process.argv[2], 'utf8').split(
	'\n',
);

const below_heading_index = report_lines.findIndex((line) =>
	/^##\s+below reorder level\s*$/i.test(line.trim()),
);

if (below_heading_index < 0) {
	console.error('No `## Below reorder level` heading.');
	process.exit(1);
}

const below_section_lines = [];

for (const line of report_lines.slice(below_heading_index + 1)) {
	if (/^#{1,6}\s/.test(line.trim())) break;
	below_section_lines.push(line.trim());
}

const report_below_items = below_section_lines
	.flatMap((line) => {
		const item = /^[-*+]\s+(.*)$/.exec(line)?.[1];

		return item === undefined
			? []
			: [
					item
						.replace(/[*_`]/g, '')
						.split(/[\s:,(]/)[0]
						.toLowerCase(),
				];
	})
	.sort();

if (report_below_items.join() !== expected_below_items.join()) {
	console.error(
		`Below reorder level, the report lists: ${report_below_items.join(', ') || 'nothing'}. Expected: ${expected_below_items.join(', ')}.`,
	);
	process.exit(1);
}
