import type {
	SandboxNetwork,
	SandboxSettingsText,
	SandboxSize,
} from '../contracts.ts';
import {
	probe_schedules,
	type ProbeSchedule,
} from '../probe/results.ts';

export type SandboxImages = Record<string, string[]>;

export type SandboxSettings = {
	providers: readonly string[] | 'keyed';
	images: Readonly<SandboxImages>;
	size: SandboxSize;
	network: SandboxNetwork;
	limit: number;
	probe: ProbeSchedule;
	longest_life_ms?: number;
};

export const sizes: readonly SandboxSize[] = [
	'default',
	'1',
	'2',
	'4',
	'8',
];

const hour_ms = 60 * 60 * 1000;

const split_list = (text: string) =>
	text
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);

export function parse_sandbox_images(text: string): SandboxImages {
	const images = new Map<string, string[]>();

	for (const [provider, name] of split_list(text).map(image_entry))
		images.set(provider, [...(images.get(provider) ?? []), name]);

	return Object.fromEntries(images);
}

function image_entry(part: string) {
	const at = part.indexOf('=');
	const name = part.slice(at + 1).trim();

	if (at < 1 || !name)
		throw new Error(
			`"${part}" is not provider=image, e.g. daytona=my-snapshot.`,
		);

	return [part.slice(0, at).trim(), name] as const;
}

function parse_network(
	choice: string,
	sites: string,
): SandboxNetwork {
	if (choice === 'none') return 'none';

	return choice === 'allow' ? { allow: split_list(sites) } : 'open';
}

export function parse_sandbox_settings(
	text: SandboxSettingsText,
): SandboxSettings {
	const named = split_list(text.providers);

	let images: SandboxImages;

	try {
		images = parse_sandbox_images(text.images);
	} catch {
		images = {};
	}

	return {
		providers: named.length ? named : 'keyed',
		images,
		size: sizes.find((s) => s === text.size) ?? 'default',
		network: parse_network(text.network, text.sites),
		limit: Number(text.limit) || Infinity,
		probe: probe_schedules.find((p) => p === text.probe) ?? 'change',
		longest_life_ms: Number(text.life) * hour_ms || undefined,
	};
}
