import type {
	ExtensionInput,
	ExtensionSetting,
} from '@svarness/domain/harness-api';
import type { SettingsStore } from '@svarness/store';
import { SvelteSet } from 'svelte/reactivity';
import * as v from 'valibot';

const setting_line = v.pipe(
	v.string(),
	v.regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'Expected a single line.'),
);

const setting_text = v.pipe(
	setting_line,
	v.regex(/\S/, 'Expected non-blank text.'),
);

const number_error = 'Enter a finite number.';

const setting_number = v.pipe(
	v.string(),
	v.trim(),
	v.nonEmpty(number_error),
	v.toNumber(number_error),
	v.finite(number_error),
);

const details = {
	key: setting_text,
	group: v.optional(setting_text),
	label: setting_text,
	hint: setting_text,
};

const input = {
	...details,
	placeholder: v.optional(setting_line, ''),
	validate: v.optional(
		v.pipe(v.function(), v.returns(v.optional(v.string()))),
	),
};

const setting_schema = v.union([
	v.strictObject({
		...details,
		options: v.array(
			v.strictObject({ value: setting_text, label: setting_text }),
		),
		default: setting_text,
	}),
	v.strictObject({
		...input,
		kind: v.literal('text'),
		default: setting_line,
	}),
	v.strictObject({
		...input,
		kind: v.literal('number'),
		default: v.pipe(v.number(), v.finite()),
	}),
]);

export const group_key = (id: string, group: string) =>
	`extension-group:${JSON.stringify([id, group])}`;

type RowDetails = {
	id: string;
	group?: string;
	key: string;
	label: string;
	hint: string;
};

export type ExtensionRow = RowDetails & { readonly value: string } & (
		| { kind: 'extension'; cycle(step: number): void }
		| { kind: 'text'; placeholder: string; save(value: string): void }
	);

type Save = (
	next: string | number,
	current: string | number,
	update: () => void,
) => void;

function editable(
	row: RowDetails,
	field: Extract<
		v.InferOutput<typeof setting_schema>,
		{ kind: string }
	>,
	saved: string | undefined,
	save: Save,
) {
	function parse(raw: string) {
		const value = v.parse(
			field.kind === 'number' ? setting_number : setting_line,
			raw,
		);

		const error = field.validate?.(value);

		if (error) throw new Error(error);

		return value;
	}

	let value = $state(parse(String(field.default)));

	if (saved !== undefined) {
		try {
			value = parse(saved);
		} catch {
			// A new validator can reject a previously saved value. Keep it on disk.
		}
	}

	return {
		read: () => value,
		row: {
			...row,
			kind: 'text' as const,
			placeholder: field.placeholder,
			get value() {
				return String(value);
			},
			save(raw: string) {
				const next = parse(raw);

				save(next, value, () => {
					value = next;
				});
			},
		},
	};
}

function selected_option(field: ExtensionSetting, saved?: string) {
	const values = field.options.map((option) => option.value);

	if (new SvelteSet(values).size !== values.length)
		throw new Error(`Duplicate option value for ${field.key}.`);

	const fallback = values.indexOf(field.default);

	if (fallback < 0)
		throw new Error(
			`No option matches the default for ${field.key}.`,
		);

	const index = values.indexOf(saved ?? '');

	return index < 0 ? fallback : index;
}

export function extension_choices(
	id: string,
	store: SettingsStore | undefined,
	publish: (rows: readonly ExtensionRow[]) => () => void,
	notify: (group: string, key: string) => void,
) {
	const rows: ExtensionRow[] = [];
	let unpublish: (() => void) | undefined;
	let disposed = false;

	function register(input: ExtensionInput<number>): () => number;
	function register(
		input: ExtensionSetting | ExtensionInput<string>,
	): () => string;
	function register(
		input:
			| ExtensionSetting
			| ExtensionInput<string>
			| ExtensionInput<number>,
	): () => string | number {
		const field = v.parse(setting_schema, input);
		const key = `extension-setting:${JSON.stringify([id, field.key])}`;

		if (rows.some((row) => row.key === key))
			throw new Error(`Duplicate setting key: ${field.key}.`);

		const group = field.group && group_key(id, field.group);

		const save: Save = (next, current, update) => {
			if (disposed) return;
			store?.setSetting(key, String(next));
			update();

			if (group && next !== current) notify(group, field.key);
		};

		const row = {
			id,
			key,
			group,
			label: group ? field.label : `  ${field.label}`,
			hint: `${field.hint} (${id})`,
		};

		const saved = store?.getSetting(key);

		if ('kind' in field) {
			const editor = editable(row, field, saved, save);
			rows.push(editor.row);

			return editor.read;
		}

		const { options } = field;
		let at = $state(selected_option(field, saved));

		rows.push({
			...row,
			kind: 'extension',
			get value() {
				return options[at].label;
			},
			cycle(step) {
				const next = (at + step + options.length) % options.length;

				save(options[next].value, options[at].value, () => {
					at = next;
				});
			},
		});

		return () => options[at].value;
	}

	return {
		register,
		publish() {
			unpublish = publish([...rows]);
		},
		dispose() {
			disposed = true;
			unpublish?.();
		},
	};
}
