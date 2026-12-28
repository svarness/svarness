import type { ExtensionContext, HarnessApi } from 'svarness';
import { TalkInput } from './dictation.ts';
import { voice_transcript } from './providers/native-audio.ts';
import { talk_report, talk_settings } from './settings.ts';
import { talk_setup } from './setup.ts';
import { talk_file } from './store.ts';
import { Talk } from './talk.ts';

const talk_command_info = {
	name: 'talk',
	description:
		'Voice input (hold Space): setup, on, off, forget, status',
} as const;

const talk_usage =
	'/talk starts recording • /talk setup • /talk on • /talk off • /talk forget • /talk status';

async function talk_command(
	args: string,
	ctx: ExtensionContext,
	talk: Talk,
	input: TalkInput,
) {
	switch (args.trim().toLowerCase()) {
		case '': {
			const status = talk.status();

			if (
				!status.ready ||
				(status.mode === 'native' &&
					!status.provider.supports(ctx.attachments))
			)
				return talk_report(status, ctx, talk.error);

			return ctx.after_command(() => input.toggle(ctx));
		}

		case 'setup':
			if (talk.error) throw new Error(talk.error);

			return talk_setup(talk, ctx);
		case 'on':
			return talk_report(talk.enable(true), ctx);

		case 'off':
			talk.enable(false);

			return 'Talk is off. Stored keys were kept.';
		case 'forget':
			return (await talk.forget())
				? 'Talk is off and its stored keys were removed.'
				: 'Talk is off. No keys were stored.';
		case 'status':
			return talk_report(talk.status(), ctx, talk.error);
		default:
			throw new Error(`Usage: ${talk_usage}`);
	}
}

export default async function register_talk(api: HarnessApi) {
	const talk = new Talk({
		file: talk_file(api.config_dir, api.helpers),
		secrets: api.secrets,
	});

	await talk.load();

	const input = new TalkInput(talk, (error) =>
		api.helpers.error_text(error),
	);

	api.register_settings_group(talk_settings(talk));
	api.register_command({
		...talk_command_info,
		run: (args, ctx) => talk_command(args, ctx, talk, input),
	});
	api.on('message_transform', voice_transcript());
	api.on('key', (event, ctx) => input.key(event, ctx));
	api.on('blur', () => input.cancel());
	api.on('dispose', () => input.cancel());
}
