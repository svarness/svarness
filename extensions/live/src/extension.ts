import type { HarnessApi } from 'svarness';
import { delegate } from './agent.ts';
import { exchange } from './openai.ts';
import { register_preferences } from './preferences.ts';
import { create_replies } from './replies.ts';
import { listen } from './server.ts';

const secret = 'openai';
const commands = ['start', 'setup', 'status', 'stop', 'forget'];

export default function live(
	api: Pick<
		HarnessApi,
		| 'on'
		| 'open_url'
		| 'register_command'
		| 'register_setting'
		| 'register_settings_group'
		| 'conversations'
		| 'provide'
		| 'register_tool_source'
		| 'invalidate'
	>,
) {
	const preferences = register_preferences(api);
	const replies = create_replies(api);
	let server: Awaited<ReturnType<typeof listen>> | undefined;

	function stop() {
		server?.stop();
		server = undefined;
	}

	api.on('dispose', stop);
	api.on('session_end', stop);
	api.register_command({
		name: 'live',
		description:
			'Open GPT-Live voice and screen sharing: start, setup, status, stop, forget',
		get_argument_completions(prefix) {
			return commands.flatMap((id) =>
				id.startsWith(prefix) ? [{ id, label: id }] : [],
			);
		},
		async run(args, ctx) {
			switch (args.trim()) {
				case 'stop':
					stop();

					return 'Live stopped.';
				case 'status':
					if (!server) return 'Live is off. Use /live to open it.';

					return server.active
						? 'Live call open. /live stop to disconnect.'
						: 'Live server running. /live stop to close it.';
				case 'setup': {
					const key = (
						await ctx.ui.secret('OpenAI API key for GPT-Live')
					)?.trim();

					if (!key) return;
					await ctx.secrets.set(secret, key);
					stop();

					return 'Live key saved. Use /live to open a call.';
				}

				case 'forget':
					stop();
					await ctx.secrets.delete(secret);

					return 'Stored Live key removed. OPENAI_API_KEY is unchanged.';
				case '':
				case 'start':
					break;
				default:
					return 'Use /live start, /live setup, /live status, /live stop or /live forget.';
			}

			if (server?.active)
				return 'Live call already open. /live stop to disconnect.';

			const key =
				(await ctx.secrets.get(secret)) || process.env.OPENAI_API_KEY;

			if (!key)
				return 'Use /live setup or set OPENAI_API_KEY before starting Svarness.';
			ctx.signal.throwIfAborted();
			stop();

			const local = await listen({
				watch_theme: ctx.ui.watch_theme.bind(ctx.ui),
				exchange: (sdp, signal) =>
					exchange(key, sdp, signal, preferences()),
				delegate: (task, signal, route) =>
					delegate(
						api,
						task,
						signal,
						ctx.session,
						replies.open(route.signal, route.deliver),
					),
			});

			if (ctx.signal.aborted) return local.stop();
			server = local;

			if (!(await api.open_url(local.url))) {
				local.stop();

				if (server === local) server = undefined;
				throw new Error(
					'Could not open the local Live page in your browser.',
				);
			}

			return 'Live opened in your browser. Start a call there. /live stop to disconnect.';
		},
	});
}
