import { expect } from 'vite-plus/test';

declare module 'vitest' {
	interface Matchers<R> {
		to_start_with(prefix: string): R;
		to_end_with(suffix: string): R;
	}
}

expect.extend({
	to_start_with(received: string, prefix: string) {
		return {
			pass: received.startsWith(prefix),
			message: () =>
				`expected ${JSON.stringify(received)} to start with ${JSON.stringify(prefix)}`,
		};
	},
	to_end_with(received: string, suffix: string) {
		return {
			pass: received.endsWith(suffix),
			message: () =>
				`expected ${JSON.stringify(received)} to end with ${JSON.stringify(suffix)}`,
		};
	},
});
