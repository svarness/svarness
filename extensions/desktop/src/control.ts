import { aborted } from 'node:util';
import type { ExtensionTool } from 'svarness';
import type { Desktop } from './session.ts';
import { desktop_tools } from './tools.ts';

export type DesktopControl = {
	version: 1;
	acquire(signal: AbortSignal): Promise<{
		tools: readonly ExtensionTool[];
		signal: AbortSignal;
		release(): Promise<void>;
	}>;
};

function scoped(
	tool: ExtensionTool,
	lifetime: AbortSignal,
): ExtensionTool {
	return {
		...tool,
		inherit: false,
		async run(args, action) {
			const signal = AbortSignal.any([lifetime, action]);
			signal.throwIfAborted();
			// Stop waiting even when a borrowed helper must drain its reply.
			const pending = tool.run(args, signal);
			await Promise.race([pending, aborted(signal, pending)]);
			signal.throwIfAborted();

			return pending;
		},
	};
}

export function control_access(
	session: Desktop,
	caller: AbortSignal,
	borrowed: boolean,
) {
	const released = new AbortController();

	const signal = AbortSignal.any([
		caller,
		released.signal,
		session.signal,
	]);

	if (!borrowed) {
		const stop = () => void session.stop();

		if (signal.aborted) stop();
		else signal.addEventListener('abort', stop, { once: true });
	}

	signal.throwIfAborted();

	const tools = desktop_tools(
		borrowed
			? {
					request: (action, signal) =>
						session.request(action, signal, false),
				}
			: session,
		true,
	);

	return {
		signal,
		tools: tools.map((tool) => scoped(tool, signal)),
		async release() {
			released.abort(new Error('Desktop control released.'));

			if (!borrowed) await session.closed;
		},
	};
}
