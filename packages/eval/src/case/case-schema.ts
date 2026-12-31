import * as v from 'valibot';

export const argv_schema = v.pipe(
	v.array(v.string()),
	v.minLength(1),
);

export const commit_schema = v.pipe(
	v.string(),
	v.regex(/^[^-\s]\S*$/),
);

const case_fields = {
	prompt: v.pipe(v.string(), v.minLength(1)),
	base: v.optional(
		v.object({
			commit: commit_schema,
			patch: v.optional(v.pipe(v.string(), v.minLength(1))),
		}),
	),
	setup: v.optional(v.array(argv_schema), []),
};

const check_schema = v.object({
	name: v.pipe(v.string(), v.minLength(1)),
	argv: argv_schema,
});

export const case_schema = v.object({
	...case_fields,
	checks: v.pipe(v.array(check_schema), v.minLength(1)),
});

export const draft_schema = v.object({
	...case_fields,
	checks: v.array(check_schema),
});

export type CaseFile = v.InferInput<typeof draft_schema>;
