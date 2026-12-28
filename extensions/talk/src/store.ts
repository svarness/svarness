import { join } from 'node:path';
import type { HarnessApi } from 'svarness';
import * as v from 'valibot';

const not_array = v.check((value) => !Array.isArray(value));
const provider_map = v.looseObject({});

// Guard the original map: parsing a copy drops keys such as "constructor".
const providers = v.pipe(
	v.unknown(),
	not_array,
	v.guard((value) => v.is(provider_map, value)),
);

const choice_schema = v.object({
	endpoint: v.optional(v.string()),
	model: v.optional(v.string()),
});

const file_schema = v.pipe(
	v.string(),
	v.parseJson(),
	not_array,
	v.looseObject({
		enabled: v.fallback(v.boolean(), false),
		provider: v.fallback(v.optional(v.string()), undefined),
		providers: v.optional(providers, () => ({})),
	}),
);

export type TalkFile = v.InferOutput<typeof file_schema>;

export function talk_file(
	config_dir: string,
	helpers: Pick<HarnessApi['helpers'], 'private_file'>,
) {
	return helpers.private_file(join(config_dir, 'talk.json'));
}

export function parse_talk_file(json: string): TalkFile {
	const parsed = v.safeParse(file_schema, json);

	if (!parsed.success) throw new Error('Invalid talk.json.');

	return parsed.output;
}

// Validate one provider at a time, leaving other entries intact on disk.
export function stored_choice(file: TalkFile, id: string) {
	const choice = file.providers[id];

	if (!Array.isArray(choice) && v.is(choice_schema, choice))
		return choice;
}
