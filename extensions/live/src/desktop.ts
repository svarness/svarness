import type { ExtensionTool, HarnessApi } from 'svarness';
import * as v from 'valibot';

export type Desktop = {
	tools: readonly ExtensionTool[];
	signal: AbortSignal;
	release(): Promise<void>;
};

const provider = v.object({
	acquire: v.custom<(signal: AbortSignal) => Promise<Desktop>>(
		(value) => typeof value === 'function',
	),
});

export function acquire_desktop(
	api: Pick<HarnessApi, 'provided'>,
	signal: AbortSignal,
) {
	const desktop = api
		.provided('desktop.control')
		.find((entry) => v.is(provider, entry));

	if (!desktop)
		throw new Error(
			'Desktop unavailable. Check Desktop in /extensions.',
		);

	return desktop.acquire(signal);
}
