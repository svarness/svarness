import * as v from 'valibot';
import type {
	ExtensionSandboxProvider,
	ProviderEntry,
} from '../contracts.ts';

const provider_text = v.pipe(v.string(), v.trim(), v.nonEmpty());
const callable = v.function();

const registration = v.object({
	id: v.pipe(v.string(), v.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)),
	label: provider_text,
	needs: provider_text,
	key: v.optional(v.never()),
	image: provider_text,
	image_required: v.boolean(),
	networks: v.pipe(
		v.array(v.picklist(['open', 'none', 'allow'])),
		v.check(
			(kinds) => kinds.includes('none') || kinds.includes('open'),
		),
	),
	check_sites: v.custom<ProviderEntry['check_sites']>((value) =>
		v.is(callable, value),
	),
	sites_note: v.optional(provider_text),
	sizes: v.boolean(),
	load: v.custom<ProviderEntry['load']>((value) =>
		v.is(callable, value),
	),
});

/** Validate published entries independently so a broken provider cannot hide the rest. */
export function registered_providers(
	read: () => readonly unknown[],
	builtins: readonly ProviderEntry[],
	notify: (message: string) => void,
) {
	let previous: readonly unknown[] = [];
	let providers: ExtensionSandboxProvider[] = [];

	return () => {
		const inputs = read();

		if (
			previous.length === inputs.length &&
			previous.every((entry, i) => entry === inputs[i])
		)
			return providers;

		const taken = new Set([
			'here',
			'worktree',
			...builtins.map((entry) => entry.id),
		]);

		previous = [...inputs];
		providers = [];

		for (const input of inputs) {
			const parsed = v.safeParse(registration, input);

			if (!parsed.success) {
				notify(
					`Invalid sandbox provider: ${v.getDotPath(parsed.issues[0]) ?? 'entry'}.`,
				);
				continue;
			}

			const { id, networks, check_sites, load } = parsed.output;

			if (taken.has(id) || id in Object.prototype) {
				notify(`Sandbox provider id "${id}" is already taken.`);
				continue;
			}

			taken.add(id);
			providers.push(
				Object.freeze({
					...parsed.output,
					networks: Object.freeze(networks),
					check_sites: check_sites.bind(input),
					load: load.bind(input),
				}),
			);
		}

		return providers;
	};
}
