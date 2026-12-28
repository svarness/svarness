import type { HarnessApi } from 'svarness';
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

export default function desktop(
	api: Pick<
		HarnessApi,
		'register_command' | 'register_tools' | 'on' | 'notify'
	>,
) {
	let current: Desktop | undefined;
	let status = off;

	function stop() {
		return current?.stop();
	}

	async function open(control: boolean, signal: AbortSignal) {
		const session = serve(control, (error) => {
			current = undefined;
			status = off;
			api.register_tools([]);

			if (error)
				api.notify(`Desktop sharing ended: ${error.message}`);
		});

		current = session;
		status = waiting;

		try {
			// The first reply confirms that the portal opened successfully.
			await session.request({ op: 'monitors' }, signal);

			if (current !== session) return;
			api.register_tools(desktop_tools(session, control));
			status = `Sharing ${control ? 'screenshots, pointer and keyboard' : 'screenshots only'}. /desktop stop to end sharing.`;
			api.notify(status);
		} catch (error) {
			await session.stop(
				error instanceof Error ? error : new Error(String(error)),
			);
		}
	}

	api.on('session_end', stop);
	api.on('dispose', stop);
	api.register_command({
		name: 'desktop',
		description:
			'Share your Wayland desktop: view, start, status, stop',
		takes_args: true,
		get_argument_completions: (prefix) =>
			commands.filter(({ id }) => id.startsWith(prefix)),
		async run(args, { signal }) {
			const mode = args.trim();

			if (!mode || mode === 'status') return status;

			if (mode === 'stop') {
				await stop();

				return 'Desktop sharing stopped.';
			}

			if (mode !== 'view' && mode !== 'start')
				return 'Use /desktop view, start, status or stop.';

			if (current) await stop();
			signal.throwIfAborted();
			// Leave the composer free for /desktop stop during portal consent.
			void open(mode === 'start', signal);

			return waiting;
		},
	});
}
