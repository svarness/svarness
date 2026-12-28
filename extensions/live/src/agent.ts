import type {
	ChildConversation,
	ChildSpec,
	ExtensionTool,
} from 'svarness';
import type { LiveReplies } from './replies.ts';
import { session_tools, type LiveSession } from './sessions.ts';

type Worker = Pick<
	ChildConversation,
	| 'run'
	| 'stop'
	| 'finish'
	| 'finished'
	| 'closed'
	| 'status'
	| 'error'
> & {
	readonly report: Pick<ChildConversation['report'], 'text'>;
};

type LiveScope = {
	readonly children: readonly Pick<ChildConversation, 'name'>[];
	create(spec: ChildSpec, tools: readonly ExtensionTool[]): Worker;
};

export async function delegate(
	api: { conversations(): LiveScope | undefined },
	task: string,
	signal: AbortSignal,
	session?: LiveSession,
	replies?: LiveReplies,
): Promise<string> {
	signal.throwIfAborted();
	const scope = api.conversations();

	if (!scope) throw new Error('No active Svarness conversation.');

	const child = scope.create(
		{
			name: `live-${scope.children.length + 1}`,
			task,
		},
		session ? session_tools(session, replies) : [],
	);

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
