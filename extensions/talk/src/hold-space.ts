const hold_ms = 300;

const first_repeat_ms = 650;
const repeat_ms = 180;

export type SpaceEvent = {
	kind: 'press' | 'repeat' | 'release';
	at: number;
};

type Schedule = (fn: () => void, ms: number) => () => void;

const timeout: Schedule = (fn, ms) => {
	const timer = setTimeout(fn, ms);

	return () => clearTimeout(timer);
};

type State =
	| { name: 'idle' }
	| { name: 'pending'; since: number; last: number; typed: number }
	| { name: 'holding' }
	| { name: 'run'; cancel: () => void }
	| { name: 'toggled' };

type HoldHandlers<Context> = {
	start(
		typed: number,
		context: Context,
	): false | 'explicit' | 'infer-release';
	stop(): void;
};

export class HoldSpace<Context = void> {
	#state: State = { name: 'idle' };
	readonly #on: HoldHandlers<Context>;
	readonly #schedule: Schedule;

	constructor(
		on: HoldHandlers<Context>,
		schedule: Schedule = timeout,
	) {
		this.#on = on;
		this.#schedule = schedule;
	}

	get recording() {
		return !['idle', 'pending'].includes(this.#state.name);
	}

	space(event: SpaceEvent, context: Context): boolean {
		const state = this.#state;

		switch (state.name) {
			case 'holding':
			case 'run':
				if (event.kind === 'release') this.#stop();
				else if (state.name === 'run') {
					state.cancel();
					state.cancel = this.#schedule(
						() => this.#stop(),
						repeat_ms,
					);
				}

				return true;
			case 'toggled':
				if (event.kind === 'press') this.#stop();

				return true;
			case 'pending':
				if (this.#continues(state, event))
					return this.#pending(state, event, context);
		}

		this.reset();

		if (event.kind === 'release') return false;
		this.#state = {
			name: 'pending',
			since: event.at,
			last: event.at,
			typed: 1,
		};

		return false;
	}

	other() {
		if (this.#state.name === 'pending') this.reset();
	}

	started() {
		this.reset();
		this.#state = { name: 'toggled' };
	}

	reset() {
		if (this.#state.name === 'run') this.#state.cancel();
		this.#state = { name: 'idle' };
	}

	#continues(
		state: Extract<State, { name: 'pending' }>,
		event: SpaceEvent,
	) {
		if (event.kind === 'repeat') return true;

		return (
			event.kind === 'press' &&
			event.at - state.last <=
				(state.typed === 1 ? first_repeat_ms : repeat_ms)
		);
	}

	#pending(
		state: Extract<State, { name: 'pending' }>,
		event: SpaceEvent,
		context: Context,
	) {
		state.last = event.at;

		const repeat = event.kind === 'repeat';

		const held =
			event.at - state.since >= hold_ms &&
			(repeat || state.typed >= 2);

		if (!held) {
			state.typed += 1;

			return false;
		}

		const stop = this.#on.start(state.typed, context);

		if (!stop) {
			this.reset();

			return false;
		}

		// Ghostty can send plain presses and still report a real release.
		this.#state =
			repeat || stop === 'explicit'
				? { name: 'holding' }
				: {
						name: 'run',
						cancel: this.#schedule(() => this.#stop(), repeat_ms),
					};

		return true;
	}

	#stop() {
		this.reset();
		this.#on.stop();
	}
}
