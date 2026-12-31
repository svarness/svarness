import type { Schema, ToolInfo } from './types.ts';

// A rendered type longer than this drops its comments, then gives up and
// renders as `unknown`. A whole schema would otherwise travel with every
// script that mentions the tool.
const max_type_chars = 1200;

// An object whose one-line form is longer than this breaks one property per
// line. Comments always break it.
const max_inline_chars = 96;

const max_description_chars = 240;

const max_default_chars = 60;

const max_depth = 12;

// JSON Schema keywords the type expression cannot carry, shown as `@name value`
// comments next to the property. `description` is rendered first, separately.
const tagged_keywords = [
	'minimum',
	'maximum',
	'exclusiveMinimum',
	'exclusiveMaximum',
	'multipleOf',
	'minLength',
	'maxLength',
	'pattern',
	'format',
	'minItems',
	'maxItems',
	'uniqueItems',
	'minProperties',
	'maxProperties',
	'default',
] as const;

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

type Context = {
	readonly root: unknown;
	readonly refs: ReadonlySet<string>;
	readonly depth: number;
	readonly comments: boolean;
	readonly inline: boolean;
};

type Entry = {
	readonly key: string;
	readonly optional: boolean;
	readonly type: string;
	readonly notes: readonly string[];
};

function is_schema(value: unknown): value is Schema {
	return (
		!!value && typeof value === 'object' && !Array.isArray(value)
	);
}

function unique(values: readonly string[]): string[] {
	return [...new Set(values)];
}

function one_line(text: string, max: number): string {
	const flat = text.replace(/\s+/g, ' ').trim();

	return flat.length <= max
		? flat
		: `${flat.slice(0, max - 1).trimEnd()}…`;
}

function literal(value: unknown): string {
	if (typeof value === 'string') return JSON.stringify(value);

	if (typeof value === 'boolean' || value === null)
		return JSON.stringify(value);

	if (typeof value === 'number' && Number.isFinite(value))
		return String(value);

	return 'unknown';
}

function tag(keyword: string, value: unknown): string {
	if (typeof value === 'string')
		return `@${keyword} ${JSON.stringify(value)}`;

	if (typeof value === 'number' || typeof value === 'boolean')
		return `@${keyword} ${value}`;

	return `@${keyword} ${one_line(JSON.stringify(value) ?? 'null', max_default_chars)}`;
}

function notes(schema: unknown): string[] {
	if (!is_schema(schema)) return [];

	const list: string[] = [];

	if (
		typeof schema.description === 'string' &&
		schema.description.trim()
	)
		list.push(one_line(schema.description, max_description_chars));

	if (schema.type === 'integer') list.push('@integer');

	for (const keyword of tagged_keywords) {
		if (schema[keyword] !== undefined)
			list.push(tag(keyword, schema[keyword]));
	}

	return list;
}

function key_label(key: string): string {
	return identifier.test(key) ? key : JSON.stringify(key);
}

function deeper(context: Context): Context {
	return { ...context, depth: context.depth + 1 };
}

function render_type(
	schema: unknown,
	root: unknown,
	comments: boolean,
	inline: boolean,
): string {
	return render(schema, {
		root,
		refs: new Set(),
		depth: 0,
		comments,
		inline,
	});
}

/**
 * The subschema a local `$ref` (`#`, `#/$defs/Item`, `#/definitions/Item`)
 * names in `root`, or undefined for remote references and references that name
 * nothing. Pointer segments are URI-decoded and JSON Pointer unescaped.
 */
export function resolve_schema_ref(
	ref: string,
	root: unknown,
): Schema | undefined {
	if (ref === '#' || ref === '#/')
		return is_schema(root) ? root : undefined;

	if (!ref.startsWith('#/')) return undefined;

	let node: unknown = root;

	for (const segment of ref.slice(2).split('/')) {
		let key: string;

		try {
			key = decodeURIComponent(segment);
		} catch {
			return undefined;
		}

		key = key.replace(/~1/g, '/').replace(/~0/g, '~');

		if (typeof node !== 'object' || node === null) return undefined;

		node = (node as Record<string, unknown>)[key];
	}

	return is_schema(node) ? node : undefined;
}

function render_ref(ref: string, context: Context): string {
	// A reference already being rendered names itself again: there is no name to
	// point at in an inline type expression.
	if (context.refs.has(ref)) return 'unknown';

	const target = resolve_schema_ref(ref, context.root);

	if (!target) return 'unknown';

	return render(target, {
		...context,
		refs: new Set([...context.refs, ref]),
	});
}

function render_array(schema: Schema, context: Context): string {
	const tuple = schema.prefixItems;

	if (Array.isArray(tuple))
		return `[${tuple.map((item) => render(item, deeper(context))).join(', ')}]`;

	if (!is_schema(schema.items)) return 'unknown[]';

	const item = render(schema.items, deeper(context));

	return `${item.includes(' | ') ? `(${item})` : item}[]`;
}

function render_object(schema: Schema, context: Context): string {
	const properties = is_schema(schema.properties)
		? schema.properties
		: {};

	const required = new Set(
		Array.isArray(schema.required)
			? schema.required.filter(
					(key): key is string => typeof key === 'string',
				)
			: [],
	);

	const entries: Entry[] = Object.keys(properties)
		.sort()
		.map((key) => {
			const property = properties[key];

			return {
				key: key_label(key),
				optional: !required.has(key),
				type: render(property, deeper(context)),
				notes: context.comments ? notes(property) : [],
			};
		});

	if (
		Object.keys(properties).length &&
		is_schema(schema.additionalProperties)
	)
		entries.push({
			key: '[key: string]',
			optional: false,
			type: render(schema.additionalProperties, deeper(context)),
			notes: [],
		});

	if (!entries.length) return '{}';

	const inline = `{ ${entries.map(body).join('; ')} }`;

	const simple =
		context.inline ||
		(entries.every(
			(entry) => !entry.notes.length && !entry.type.includes('\n'),
		) &&
			inline.length <= max_inline_chars);

	return simple ? inline : block(entries);
}

function body(entry: Entry): string {
	return `${entry.key}${entry.optional ? '?' : ''}: ${entry.type}`;
}

function block(entries: readonly Entry[]): string {
	const pad = '  ';
	const lines: string[] = [];

	for (const entry of entries) {
		for (const note of entry.notes) lines.push(`${pad}// ${note}`);

		const [first, ...rest] = body(entry).split('\n');

		const property = [
			`${pad}${first}`,
			...rest.map((line) => `${pad}  ${line}`),
		];

		property[property.length - 1] += ';';
		lines.push(...property);
	}

	return `{\n${lines.join('\n')}\n}`;
}

function render_typed(
	schema: Schema,
	type: string,
	context: Context,
): string {
	switch (type) {
		case 'string':
			return 'string';
		case 'number':
		case 'integer':
			return 'number';
		case 'boolean':
			return 'boolean';
		case 'null':
			return 'null';
		case 'array':
			return render_array(schema, context);
		case 'object':
			return render_object(schema, context);
		default:
			return 'unknown';
	}
}

function render(schema: unknown, context: Context): string {
	if (!is_schema(schema) || context.depth > max_depth)
		return 'unknown';

	const ref = schema.$ref;

	if (typeof ref === 'string') return render_ref(ref, context);

	if ('const' in schema) return literal(schema.const);

	const values = schema.enum;

	if (Array.isArray(values))
		return values.length
			? unique(values.map(literal)).join(' | ')
			: 'never';

	const union = Array.isArray(schema.anyOf)
		? schema.anyOf
		: Array.isArray(schema.oneOf)
			? schema.oneOf
			: undefined;

	if (union) {
		const members = unique(
			union.map((member) => render(member, deeper(context))),
		).filter((member) => member !== 'never');

		return members.join(' | ') || 'unknown';
	}

	const type = schema.type;

	if (Array.isArray(type)) {
		const members = unique(
			type
				.filter((name): name is string => typeof name === 'string')
				.map((name) => render({ ...schema, type: name }, context)),
		);

		return members.join(' | ') || 'unknown';
	}

	if (typeof type === 'string')
		return render_typed(schema, type, context);

	if (
		is_schema(schema.properties) ||
		Array.isArray(schema.required) ||
		is_schema(schema.additionalProperties)
	)
		return render_object(schema, context);

	return 'unknown';
}

/**
 * A JSON Schema as a TypeScript type expression: objects one line
 * (`{ a: string; b?: number }`) or one property per line with `//` comments
 * when a property has a description or a constraint the type cannot express;
 * arrays as `T[]`; unions, `enum` and `const` as literal unions; local
 * `$ref`s resolved against `root`. Long types drop comments, then render as
 * `unknown`.
 */
export type RenderOptions = {
	/** Property descriptions and constraint tags. Default true. */
	comments?: boolean;
	/** One line per type, however long, and no comments. Default false. */
	inline?: boolean;
};

export function schema_to_type(
	schema: unknown,
	root: unknown = schema,
	options: RenderOptions = {},
): string {
	const comments = options.comments ?? true;

	const full = render_type(
		schema,
		root,
		comments,
		options.inline ?? false,
	);

	if (full.length <= max_type_chars) return full;

	if (!comments) return 'unknown';

	const compact = render_type(
		schema,
		root,
		false,
		options.inline ?? false,
	);

	return compact.length <= max_type_chars ? compact : 'unknown';
}

/** The type a tool call resolves to: its output schema's type, `unknown` without one. */
export function render_tool_output_type(
	schema: Schema | undefined,
	options: RenderOptions = {},
): string {
	return schema === undefined
		? 'unknown'
		: schema_to_type(schema, schema, options);
}

/**
 * One tool as a script sees it:
 * `name(args: { word?: string }): Promise<string>`. `inline` keeps the types
 * on one line and drops their comments, as a catalog line shows them.
 */
export function render_tool_signature(
	tool: Pick<ToolInfo, 'name' | 'inputSchema' | 'outputSchema'>,
	options: RenderOptions = {},
): string {
	const name =
		'tools' +
		tool.name
			.split('.')
			.map((part) =>
				identifier.test(part)
					? '.' + part
					: '[' + JSON.stringify(part) + ']',
			)
			.join('');

	const args =
		tool.inputSchema === undefined
			? 'unknown'
			: schema_to_type(tool.inputSchema, tool.inputSchema, options);

	return `${name}(args: ${args}): Promise<${render_tool_output_type(tool.outputSchema, options)}>`;
}

/** A tool's description followed by its signature, as `describe_tool` shows it. */
export function render_tool_sample(tool: ToolInfo): string {
	const description = tool.description
		? one_line(tool.description, max_description_chars)
		: '';

	const signature = render_tool_signature(tool);

	return description ? `${description}\n${signature}` : signature;
}
