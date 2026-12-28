import type { Agent } from './agent.ts';

export type TurnActivity = (
	state: 'started' | 'finished' | 'failed' | 'stopped',
) => void;

// An agent with no slot is idle, or its turn is waiting for mail.
type Slot =
	| { name: 'ready'; start: () => void }
	| { name: 'resuming'; start: () => void; done: Promise<void> }
	| { name: 'running' };

// New turns and returning waiters share the root team's FIFO queue.
export class Scheduler {
	readonly #limit: () => number;
	// Insertion order is the queue order.
	readonly #slots = new Map<Agent, Slot>();

	constructor(limit: () => number) {
		this.#limit = limit;
	}

	#running(agent: Agent) {
		return this.#slots.get(agent)?.name === 'running';
	}

	// A conversation can become idle one microtask before its result is posted.
	finishing(agent: Agent) {
		return this.#running(agent);
	}

	queue(
		agent: Agent,
		ended: () => void,
		activity?: TurnActivity,
		prepare?: () => void,
	) {
		if (
			(agent.status !== 'queued' &&
				!(prepare && agent.status === 'idle')) ||
			this.#slots.has(agent)
		)
			return;

		const start = () => {
			if (agent.status === 'idle') prepare?.();

			if (agent.status !== 'queued') return;
			this.#slots.set(agent, { name: 'running' });
			const turn = agent.run();
			activity?.('started');
			void turn.finally(() => {
				const { status } = agent;
				activity?.(
					status === 'failed' || status === 'stopped'
						? status
						: 'finished',
				);

				if (this.#running(agent)) this.#slots.delete(agent);
				ended();
				this.#start();
			});
		};

		this.#slots.set(agent, { name: 'ready', start });
		this.#start();
	}

	async waiting<T>(
		agent: Agent,
		mail: Promise<T>,
		signal: AbortSignal,
	) {
		// The inbox has registered its waiter before a queued worker can run.
		if (this.#running(agent)) {
			this.#slots.delete(agent);
			this.#start();
		}

		const result = await mail;

		if (!agent.accepts_messages || signal.aborted) return result;
		const slot = this.#slots.get(agent);

		if (slot?.name === 'resuming') await slot.done;
		else if (slot?.name !== 'running')
			await this.#resume(agent, signal);

		return result;
	}

	#resume(agent: Agent, signal: AbortSignal) {
		const { resolve, promise } = Promise.withResolvers<void>();

		const start = () => {
			signal.removeEventListener('abort', start);

			if (!signal.aborted && agent.accepts_messages)
				this.#slots.set(agent, { name: 'running' });
			else this.#slots.delete(agent);
			resolve();
		};

		signal.addEventListener('abort', start, { once: true });
		this.#slots.set(agent, {
			name: 'resuming',
			start,
			done: promise,
		});
		this.#start();

		return promise;
	}

	// Starting an agent can start others, so count again each time.
	#full() {
		const running = [...this.#slots.values()].filter(
			({ name }) => name === 'running',
		);

		return running.length >= this.#limit();
	}

	#start() {
		for (const [agent, slot] of this.#slots) {
			if (this.#full()) break;

			if (slot.name === 'running') continue;
			this.#slots.delete(agent);
			slot.start();
		}
	}
}
