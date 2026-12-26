import type { ProviderSdk } from './types.ts';

export class MissingProviderSdk extends Error {
	readonly sdk: ProviderSdk;

	constructor(sdk: ProviderSdk) {
		super(`Install ${sdk} alongside svarness to use this provider.`);
		this.sdk = sdk;
	}
}

// Only report the optional peer itself as missing. An error evaluating a
// module or resolving one of its dependencies is a different failure.
export async function load_optional<T>(
	sdk: ProviderSdk,
	load: () => Promise<T>,
) {
	try {
		return await load();
	} catch (error) {
		if (
			error instanceof Error &&
			'code' in error &&
			error.code === 'ERR_MODULE_NOT_FOUND' &&
			error.message.includes(`'${sdk}'`)
		) {
			throw new MissingProviderSdk(sdk);
		}

		throw error;
	}
}
