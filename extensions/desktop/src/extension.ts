import type { HarnessApi } from 'svarness';
import { control_access, type DesktopControl } from './control.ts';
import { serve, type Desktop } from './session.ts';
import { desktop_tools } from './tools.ts';

const off =
	'Desktop is off. /desktop view for screenshots or /desktop start for screenshots and input.';

const waiting = 'Waiting for desktop access.';

const commands = [
	{ id: 'view', description: 'Share screenshots only' },
	{
		id: 'start',
		description: 'Share screenshots, pointer and keyboard',
	},
	{ id: 'status', description: 'Show current desktop access' },
	{ id: 'stop', description: 'End desktop sharing' },
].map((item) => ({ ...item, label: item.id }));

type Mode = 'view' | 'start' | 'private';

export default function desktop(
	api: Pick<
		HarnessApi,
		| 'provide'
		| 'register_command'
		| 'register_tools'
		| 'on'
		| 'notify'
	>,
) {
	let current:
		| { session: Desktop; mode: Mode; ready: boolean }
		| undefined;

	let disposed = false;
	let command = 0;

	function status() {
		if (!current || current.session.signal.aborted) return off;

		if (!current.ready) return waiting;

		const access =
			current.mode === 'view'
				? 'screenshots only'
				: 'screenshots, pointer and keyboard';

		const scope =
			current.mode === 'private'
				? ' with the requesting extension only'
				: '';

		return `Sharing ${access}${scope}. /desktop stop to end sharing.`;
	}

	function stop() {
		command++;

		return current?.session.stop();
	}

	async function open(mode: Mode, signal: AbortSignal) {
		const control = mode !== 'view';

		const session = serve(control, (error) => {
			if (mode !== 'private') api.register_tools([]);

			if (error)
				api.notify(`Desktop sharing ended: ${error.message}`);
		});

		current = { session, mode, ready: false };
		// Keep the slot until the old process exits, including during consent.
		void session.closed.then(() => {
			if (current?.session === session) current = undefined;
		});

		try {
			// The first reply confirms that the portal opened successfully.
			await session.request({ op: 'monitors' }, signal);
			session.signal.throwIfAborted();
			signal.throwIfAborted();
			current.ready = true;

			if (mode !== 'private')
				api.register_tools(desktop_tools(session, control));

			api.notify(status());

			return session;
		} catch (error) {
			await session.stop(
				error instanceof Error ? error : new Error(String(error)),
			);
			throw error;
		}
	}

	api.provide<DesktopControl>('desktop.control', {
		version: 1,
		async acquire(signal) {
			signal.throwIfAborted();

			if (disposed) throw new Error('Desktop is unloaded.');

			if (current) {
				if (current.mode === 'view')
					throw new Error(
						'Desktop is view-only. Use /desktop stop before requesting control.',
					);

				if (current.mode !== 'start' || !current.ready)
					throw new Error('Desktop control is busy.');

				return control_access(current.session, signal, true);
			}

			return control_access(
				await open('private', signal),
				signal,
				false,
			);
		},
	});
	api.on('session_end', stop);
	api.on('dispose', () => {
		disposed = true;

		return stop();
	});
	api.register_command({
		name: 'desktop',
		description: 'Share your desktop: view, start, status, stop',
		takes_args: true,
		get_argument_completions: (prefix) =>
			commands.filter(({ id }) => id.startsWith(prefix)),
		async run(args, { signal }) {
			const mode = args.trim();

			if (!mode || mode === 'status') return status();

			if (mode === 'stop') {
				await stop();

				return 'Desktop sharing stopped.';
			}

			if (mode !== 'view' && mode !== 'start')
				return 'Use /desktop view, start, status or stop.';

			signal.throwIfAborted();
			const request = ++command;

			if (current) await current.session.stop();

			if (disposed || current || command !== request) return status();

			signal.throwIfAborted();
			// Leave the composer free for /desktop stop during portal consent.
			// The session close handler reports failures to the user.
			void open(mode, signal).catch(() => {});

			return waiting;
		},
	});
}
