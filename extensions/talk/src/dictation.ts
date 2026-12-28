import type {
	ExtensionComposer,
	ExtensionKeyEvent,
	HarnessApi,
} from 'svarness';
import { HoldSpace } from './hold-space.ts';
import { LiveTranscript } from './live-transcript.ts';
import { recording_time } from './providers/native-audio.ts';
import type { Recording, Talk, TalkContext } from './talk.ts';

type Turn = {
	ctx: TalkContext;
	live?: LiveTranscript;
};

type State =
	| { name: 'idle' }
	// The recorder can fail before it returns a recording.
	| { name: 'starting'; turn: Turn }
	| {
			name: 'recording';
			turn: Turn;
			recording: Recording;
			meter: ReturnType<ExtensionComposer['meter']>;
	  }
	| { name: 'transcribing'; turn: Turn; recording: Recording };

export class TalkInput {
	readonly #talk: Talk;
	readonly #error_text;
	#state: State = { name: 'idle' };
	readonly #abort = () => this.cancel();
	readonly #hold = new HoldSpace<TalkContext>({
		start: (typed, ctx) => this.#start(ctx, typed),
		stop: () => void this.#finish(),
	});

	constructor(
		talk: Talk,
		error_text: HarnessApi['helpers']['error_text'],
	) {
		this.#talk = talk;
		this.#error_text = error_text;
	}

	key(key: ExtensionKeyEvent, ctx: TalkContext): boolean {
		if (
			key.name === 'space' &&
			(key.kind === 'release' || (!key.ctrl && !key.meta))
		) {
			if (
				this.#state.name !== 'recording' &&
				!this.#talk.status().ready
			)
				return false;

			return this.#hold.space(
				{ kind: key.kind, at: Date.now() },
				ctx,
			);
		}

		if (key.kind === 'release') return false;

		if (key.name === 'escape' && this.#state.name !== 'idle') {
			this.cancel();

			return true;
		}

		if (this.#state.name !== 'recording') {
			this.#hold.other();

			return false;
		}

		if (key.name !== 'return' && key.name !== 'kpenter') return false;
		this.toggle(ctx);

		return true;
	}

	toggle(ctx: TalkContext) {
		if (this.#state.name !== 'idle') {
			this.#hold.reset();
			void this.#finish();
		} else if (this.#start(ctx, 0)) this.#hold.started();
	}

	cancel() {
		this.#hold.reset();
		const state = this.#state;
		this.#end();

		if (state.name === 'recording' || state.name === 'transcribing')
			state.recording.cancel();
	}

	#owns(turn: Turn) {
		return this.#state.name !== 'idle' && this.#state.turn === turn;
	}

	#start(ctx: TalkContext, typed: number) {
		const draft = ctx.composer;

		if (!draft || ctx.signal.aborted || this.#state.name !== 'idle')
			return false;

		if (typed) this.#untype(draft, typed);

		const native = this.#talk.status().mode === 'native';
		let elapsed = 0;

		const show_time = () =>
			ctx.set_status(
				`${recording_time(elapsed)}  Enter send  Esc cancel`,
			);

		const turn: Turn = {
			ctx,
			live: native ? undefined : new LiveTranscript(draft),
		};

		this.#state = { name: 'starting', turn };
		let recording: Recording;

		try {
			recording = this.#talk.record(
				{
					transcript: (t) => {
						if (this.#owns(turn)) turn.live?.update(t.text, t.final);
					},
					level: (level, seconds) => {
						if (!this.#owns(turn)) return;

						if (native && elapsed !== seconds) {
							elapsed = seconds;

							if (this.#state.name === 'recording') show_time();
						}

						if (this.#state.name === 'recording')
							this.#state.meter?.update(level);
					},
					error: (message) => {
						if (!this.#owns(turn)) return;
						ctx.ui.notify('Talk: ' + message);
						this.cancel();
					},
				},
				ctx.attachments,
			);
		} catch (error) {
			ctx.ui.notify(this.#error_text(error));
			this.cancel();

			return false;
		}

		if (!this.#owns(turn)) {
			recording.cancel();

			return false;
		}

		ctx.signal.addEventListener('abort', this.#abort, { once: true });

		if (native) show_time();
		else ctx.set_status('Listening │ Esc cancels');
		this.#state = {
			name: 'recording',
			turn,
			recording,
			meter: draft.meter(),
		};

		// A pause in key repeats must never send audio to the model.
		return native ? 'explicit' : 'infer-release';
	}

	#untype(draft: ExtensionComposer, typed: number) {
		const text = draft.text();
		const caret = draft.caret();
		let from = caret;

		while (from > caret - typed && text[from - 1] === ' ') from--;

		if (from < caret)
			draft.set(text.slice(0, from) + text.slice(caret), from);
	}

	async #finish() {
		const state = this.#state;

		if (state.name !== 'recording') return;
		const { turn, recording } = state;

		if (turn.live) {
			state.meter?.stop();
			this.#state = { name: 'transcribing', turn, recording };
			turn.ctx.set_status('Transcribing… │ Esc cancels');
		} else {
			// A voice note starts a model turn. Release the composer first.
			this.#end();
		}

		try {
			await recording.stop();
		} catch (error) {
			if (!turn.ctx.signal.aborted)
				turn.ctx.ui.notify('Talk: ' + this.#error_text(error));
		} finally {
			if (this.#owns(turn)) this.#end();
		}
	}

	#end() {
		const state = this.#state;

		if (state.name === 'idle') return;
		const { ctx, live } = state.turn;
		this.#state = { name: 'idle' };
		ctx.signal.removeEventListener('abort', this.#abort);

		if (state.name === 'recording') state.meter?.stop();
		live?.clear();
		ctx.set_status('');
	}
}
