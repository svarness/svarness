import type {
	HookedCall,
	ReplyInput,
	ToolOutcome,
} from '@svarness/domain';
import { addAbortListener } from 'node:events';

type HookInput = Pick<ReplyInput, 'hooks' | 'signal'>;

// Stop waiting even if a hook ignores cancellation. Never use its late result.
async function wait_for_hook(
	answer: Promise<string | undefined> | undefined,
	signal: AbortSignal,
) {
	if (!answer) return;
	const stopped = Promise.withResolvers<never>();

	using _listener = addAbortListener(signal, () =>
		stopped.reject(signal.reason),
	);

	return await Promise.race([answer, stopped.promise]);
}

export async function before_hook(
	seen: HookedCall,
	{ hooks, signal }: HookInput,
) {
	const reason = await wait_for_hook(
		hooks?.before?.(seen, signal),
		signal,
	);

	signal.throwIfAborted();

	return reason;
}

export function after_hook(
	seen: HookedCall,
	result: ToolOutcome,
	{ hooks, signal }: HookInput,
) {
	if (!signal.aborted)
		return wait_for_hook(
			hooks?.after?.(seen, result, signal),
			signal,
		);
}
