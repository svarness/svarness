import type { LiveLaunch } from '@svarness/app/args';
import type { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import type { open_runtime } from './open-app.ts';

export async function prompt_input(
	flags: LiveLaunch,
	stdin: Readable | null = process.stdin.isTTY ? null : process.stdin,
) {
	const piped = stdin ? await text(stdin) : '';
	const prompt = [flags.prompt, piped].filter(Boolean).join('\n\n');
	const print = flags.print || !!stdin;

	if (print && flags.resume === true)
		throw new Error(
			'Pass a session ID to --resume without an interactive terminal.',
		);

	if (!prompt.trim() && (print || flags.prompt !== undefined))
		throw new Error(
			'Supply a prompt as an argument or pipe it to svarness.',
		);

	return { ...flags, print, prompt };
}

type Runtime = Awaited<ReturnType<typeof open_runtime>>;

export async function print_reply(
	{ conversation: chat, extensions, services }: Runtime['props'],
	{
		prompt,
		mode,
		no_session,
	}: Awaited<ReturnType<typeof prompt_input>>,
) {
	const { user, questions } = extensions;
	user.notify = console.error;
	let blocked = false;

	const dismiss = () => {
		const ask = questions.pending;

		if (!ask) return;
		blocked = true;
		questions.answer(ask.id, { kind: 'dismissed' });
		chat.stop();
	};

	const stop = questions.listen(dismiss);

	const check = () => {
		if (blocked)
			throw new Error(
				'Input required. Run interactively or choose --approve or --no-approve for project trust.',
			);
	};

	try {
		dismiss();
		await user.ready;
		check();
		user.found.ready((source) =>
			user.context(user.found.signal, source),
		);

		for (const { file, error } of user.found.failed)
			console.error(`Failed to load ${file}: ${error}`);
		check();
		await chat.send(prompt);
		check();

		if (chat.error) throw new Error(chat.error);
		services.flush_session?.();
		const reply = chat.messages.at(-1)?.text ?? '';

		if (mode !== 'json') return reply;

		const cost_usd = services.usage('session', 'totals').totals
			.cost_usd;

		return JSON.stringify({
			reply,
			session_id: no_session ? undefined : services.current_session(),
			...(cost_usd > 0 && { cost_usd }),
		});
	} finally {
		stop();
	}
}
