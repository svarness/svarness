import { randomUUID } from 'node:crypto';
import type { ExtensionJson } from 'svarness';
import * as v from 'valibot';
import { room_plan, type PlanItem } from './plan/index.ts';
import type { RoomHost } from './types.ts';

const notices = new Map([
	['started', 'Worker started.'],
	['finished', 'Worker finished.'],
	['failed', 'Worker failed.'],
	['stopped', 'Worker stopped.'],
]);

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

const worker_event = v.object({
	ref: v.string(),
	run: v.pipe(v.string(), v.regex(uuid)),
	state: v.string(),
});

type Binding = {
	ref: string;
	owner: string;
	room: string;
	version: string;
	runs: Map<string, 'started' | 'ended'>;
};

// Task IDs are post IDs. Keep one reference per task version, local to
// the owner's session. No worker identity or reference goes into history.
export function worker_activity() {
	const sessions = new WeakMap<AbortSignal, Map<string, Binding>>();

	function reference(host: RoomHost, task: PlanItem) {
		const owner = host.self().id;
		const signal = host.lifetime();

		if (
			signal.aborted ||
			task.kind !== 'task' ||
			task.owner !== owner
		)
			return;
		const tasks = sessions.get(signal) ?? new Map<string, Binding>();
		sessions.set(signal, tasks);
		const current = tasks.get(task.id);

		if (current?.version === task.version) return current.ref;
		const ref = randomUUID();
		tasks.set(task.id, {
			ref,
			owner,
			room: task.latest.room,
			version: task.version,
			runs: new Map(),
		});

		return ref;
	}

	function receive(host: RoomHost, event: ExtensionJson) {
		const signal = host.lifetime();
		const tasks = sessions.get(signal);

		if (!tasks || signal.aborted || !v.is(worker_event, event))
			return;
		const { ref, run, state } = event;
		const text = notices.get(state);

		if (!text) return;

		const match = tasks
			.entries()
			.find(([, task]) => task.ref === ref);

		if (!match) return;
		const [id, link] = match;
		const { owner, room, runs } = link;
		const prior = runs.get(run);

		if (
			state === 'started' ? prior !== undefined : prior !== 'started'
		)
			return;

		const { store } = host;

		if (
			host.self().id !== owner ||
			!store.list(owner).some((r) => r.id === room)
		) {
			tasks.delete(id);

			return;
		}

		const task = room_plan(store.history(room)).items.get(id);

		if (task?.owner !== owner || task.version !== link.version) {
			tasks.delete(id);

			return;
		}

		store.post(room, owner, host.everyone, text, [], {
			role: 'assistant',
			reply_to: task.latest.id,
		});
		runs.set(run, state === 'started' ? 'started' : 'ended');
	}

	return { reference, receive };
}

export type ActivityReference = ReturnType<
	typeof worker_activity
>['reference'];
