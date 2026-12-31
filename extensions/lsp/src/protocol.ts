import * as v from 'valibot';

const position_schema = v.object({
	line: v.number(),
	character: v.number(),
});

const range_schema = v.object({
	start: position_schema,
	end: position_schema,
});

export type Position = v.InferOutput<typeof position_schema>;

type Range = v.InferOutput<typeof range_schema>;

export type Location = { uri: string; range: Range };

export type DocumentSymbol = {
	name: string;
	kind: number;
	detail?: string;
	range: Range;
	children: DocumentSymbol[];
};

const diagnostic_schema = v.object({
	range: range_schema,
	severity: v.optional(v.number()),
	code: v.optional(v.union([v.string(), v.number()])),
	source: v.optional(v.string()),
	message: v.string(),
});

export type Diagnostic = v.InferOutput<typeof diagnostic_schema>;

const diagnostics_schema = v.array(diagnostic_schema);

const marked_string_schema = v.pipe(
	v.union([v.string(), v.object({ value: v.string() })]),
	v.transform((item) =>
		typeof item === 'string' ? item : item.value,
	),
);

export const hover_schema = v.nullish(
	v.object({
		contents: v.union([
			marked_string_schema,
			v.array(marked_string_schema),
		]),
	}),
);

export type Hover = NonNullable<v.InferOutput<typeof hover_schema>>;

const location_schema = v.object({
	uri: v.string(),
	range: range_schema,
});

const link_schema = v.pipe(
	v.object({
		targetUri: v.string(),
		targetRange: range_schema,
		targetSelectionRange: v.optional(range_schema),
	}),
	v.transform((link): Location => ({
		uri: link.targetUri,
		range: link.targetSelectionRange ?? link.targetRange,
	})),
);

const place_schema = v.union([location_schema, link_schema]);

export const locations_schema = v.pipe(
	v.nullish(v.union([place_schema, v.array(place_schema)])),
	v.transform((found): Location[] => {
		if (!found) return [];

		return Array.isArray(found) ? found : [found];
	}),
);

type SymbolShape = {
	name: string;
	kind: number;
	detail?: string;
	range?: Range;
	location?: { range: Range };
	children?: SymbolShape[];
};

const symbol_shape: v.GenericSchema<SymbolShape> = v.object({
	name: v.string(),
	kind: v.number(),
	detail: v.optional(v.string()),
	range: v.optional(range_schema),
	location: v.optional(v.object({ range: range_schema })),
	children: v.optional(v.array(v.lazy(() => symbol_shape))),
});

function to_symbol({
	name,
	kind,
	detail,
	range,
	location,
	children,
}: SymbolShape): DocumentSymbol[] {
	const at = range ?? location?.range;

	return at
		? [
				{
					name,
					kind,
					detail,
					range: at,
					children: to_symbols(children),
				},
			]
		: [];
}

const to_symbols = (shapes: SymbolShape[] = []) =>
	shapes.flatMap(to_symbol);

export const symbols_schema = v.pipe(
	v.nullish(v.array(symbol_shape)),
	v.transform((shapes) => to_symbols(shapes ?? undefined)),
);

export const initialize_schema = v.object({
	capabilities: v.object({
		diagnosticProvider: v.optional(v.unknown()),
	}),
});

export const pull_schema = v.nullish(
	v.object({ items: v.optional(diagnostics_schema) }),
);

export const publish_schema = v.object({
	uri: v.string(),
	version: v.optional(v.number()),
	diagnostics: diagnostics_schema,
});

const message_schema = v.object({
	id: v.optional(v.nullable(v.union([v.number(), v.string()]))),
	method: v.optional(v.string()),
	params: v.optional(v.unknown()),
	result: v.optional(v.unknown()),
	error: v.optional(
		v.object({ code: v.number(), message: v.string() }),
	),
});

export type Message = v.InferOutput<typeof message_schema>;

export const frame_schema = v.pipe(
	v.string(),
	v.parseJson(),
	message_schema,
);
