import { diffArrays } from 'diff';

type Change = [0 | 1 | -1, string];

const max_edit_length = 4000;

export function diff(
	a: readonly string[],
	b: readonly string[],
): Change[] {
	const parts = diffArrays([...a], [...b], {
		maxEditLength: max_edit_length,
	});

	if (!parts) {
		return [
			...a.map((line): Change => [1, line]),
			...b.map((line): Change => [-1, line]),
		];
	}

	const out: Change[] = [];

	for (const part of parts) {
		const op: 0 | 1 | -1 = part.removed ? 1 : part.added ? -1 : 0;

		for (const line of part.value) out.push([op, line]);
	}

	return out;
}

const gutters = {
	add: { marker: '+ ', color: 'success' },
	del: { marker: '- ', color: 'danger' },
	ctx: { marker: '  ', color: 'text' },
	hunk: { marker: '', color: 'accent' },
	note: { marker: '', color: 'warning' },
	unchanged: { marker: '', color: 'text' },
} as const;

function diff_line(kind: keyof typeof gutters, text: string) {
	return { kind, text, ...gutters[kind] };
}

export type DiffLine = ReturnType<typeof diff_line>;

const kinds = { 1: 'del', [-1]: 'add', 0: 'ctx' } as const;

export function diff_lines(before: string, after: string) {
	if (before === after)
		return {
			lines: [diff_line('unchanged', '(no changes)')],
			added: 0,
			removed: 0,
		};

	const split = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const changes = diff(split(before), split(after));
	const lines: DiffLine[] = [];

	let old_line = 1,
		new_line = 1,
		added = 0,
		removed = 0,
		in_hunk = false;

	for (let i = 0; i < changes.length; i++) {
		const [op, line] = changes[i];
		const kind = kinds[op];

		const visible =
			kind !== 'ctx' ||
			changes.slice(Math.max(0, i - 2), i + 3).some(([k]) => k !== 0);

		if (visible) {
			if (!in_hunk)
				lines.push(
					diff_line('hunk', `@@ -${old_line} +${new_line} @@`),
				);

			lines.push(
				diff_line(kind, line.replace(/\n$/, '').replace(/\r/g, '␍')),
			);

			if (!line.endsWith('\n'))
				lines.push(diff_line('note', '\\ No newline at end of file'));
		}

		in_hunk = visible;

		if (kind === 'add') added++;
		else old_line++;

		if (kind === 'del') removed++;
		else new_line++;
	}

	return { lines, added, removed };
}

export function preview(before: string, after: string): string {
	return diff_lines(before, after)
		.lines.map(({ marker, text }) => marker + text)
		.join('\n');
}
