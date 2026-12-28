import type { HarnessApi } from 'svarness';

export async function delegate(
	api: Pick<HarnessApi, 'conversations'>,
	task: string,
	signal: AbortSignal,
): Promise<string> {
	signal.throwIfAborted();
	const scope = api.conversations();
	if (!scope) throw new Error('No active Svarness conversation.');

	const child = scope.create({
		name: `live-${scope.children.length + 1}`,
		task,
	});
	const stop = () => child.stop();
	signal.addEventListener('abort', stop, { once: true });
	try {
		await child.run();
		signal.throwIfAborted();
		if (child.status === 'failed' || child.status === 'stopped')
			throw new Error(
				child.error || `Svarness agent ${child.status}.`,
			);
		const text = child.report.text;
		if (!text.trim())
			throw new Error('Svarness agent returned no answer.');
		return text;
	} finally {
		signal.removeEventListener('abort', stop);
		if (!child.finished) child.finish();
		await child.closed;
	}
}
