import { expect } from 'vite-plus/test';

declare module 'vitest' {
	interface Matchers<R> {
		toStartWith(prefix: string): R;
		toEndWith(suffix: string): R;
	}
}

expect.extend({
	toStartWith(received: string, prefix: string) {
		return {
			pass: received.startsWith(prefix),
			message: () =>
				`expected ${JSON.stringify(received)} to start with ${JSON.stringify(prefix)}`,
		};
	},
	toEndWith(received: string, suffix: string) {
		return {
			pass: received.endsWith(suffix),
			message: () =>
				`expected ${JSON.stringify(received)} to end with ${JSON.stringify(suffix)}`,
		};
	},
});
