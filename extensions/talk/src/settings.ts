import type {
	CommandReport,
	ExtensionSettingsGroup,
	ExtensionToggle,
} from 'svarness';
import { recording_limit } from './providers/native-audio.ts';
import type { Talk, TalkContext, TalkStatus } from './talk.ts';

function chat_target(ctx: TalkContext) {
	const model = ctx.attachments ?? ctx.session?.model();

	return (
		[model?.provider, model?.model].filter(Boolean).join('/') ||
		'active chat'
	);
}

export function provider_note(s: TalkStatus, ctx?: TalkContext) {
	if (s.mode === 'native') {
		if (!ctx)
			return `Send on stop: active chat, e.g. ${s.provider.example}`;

		return s.provider.supports(ctx.attachments)
			? `Send on stop: ${chat_target(ctx)}`
			: `Unavailable: needs ${s.provider.example}`;
	}

	const key = s.key_source
		? `key: ${s.key_source}`
		: s.needs_key
			? 'needs a key'
			: 'key optional';

	const mode = s.provider.streams ? 'Live draft' : 'Draft on stop';
	const target = s.destination + (s.local ? ' (local)' : '');

	return `${mode}: ${target} › ${s.model} │ ${key}`;
}

export function talk_report(
	s: TalkStatus,
	ctx: TalkContext,
	error?: string,
): CommandReport {
	const native = s.mode === 'native';
	let state = 'ready';

	let next = native
		? `Uses chat sign-in. Hold Space to record; release or press Enter to send to chat. OpenAI: ${recording_limit}.`
		: 'Hold Space to dictate; release to stop.';

	if (!native && s.needs_key) {
		state = 'not set up';
		next = 'Run /talk setup.';
	} else if (!s.enabled) {
		state = 'off';
		next = 'Run /talk on.';
	} else if (native && !s.provider.supports(ctx.attachments)) {
		state = 'unavailable';
		next = s.unavailable;
	}

	const target = native ? chat_target(ctx) : provider_note(s);

	return {
		title: 'Talk',
		summary: s.provider.name,
		sections: [
			{
				rows: [
					{
						label: 'Status',
						value: state,
						tone:
							state === 'ready'
								? 'success'
								: state === 'off'
									? 'muted'
									: 'warning',
					},
					{ label: native ? 'Chat' : 'Dictation', value: target },
					...(error
						? [{ label: error, tone: 'danger' as const }]
						: []),
				],
			},
			{ text: next },
		],
	};
}

function provider_toggle(talk: Talk, s: TalkStatus): ExtensionToggle {
	const hint =
		s.mode === 'native'
			? 'Uses chat sign-in. Check /talk status for availability.'
			: 'Configure with /talk setup.';

	return {
		key: s.provider.id,
		label: s.provider.name,
		hint: `${provider_note(s)}. ${hint}`,
		value: !s.enabled ? 'Off' : s.ready ? 'On' : 'Needs setup',
		async toggle() {
			if (talk.error) throw new Error(talk.error);

			if (s.enabled) talk.enable(false);
			else await talk.setup({ provider: s.provider.id });
		},
	};
}

export function talk_settings(talk: Talk): ExtensionSettingsGroup {
	return {
		key: 'providers',
		label: 'Talk providers',
		hint: 'Select one provider or turn it off. Use /talk setup for endpoints, models and keys.',
		empty: 'No Talk providers.',
		subscribe(publish) {
			const update = () =>
				publish(
					talk.providers().map((s) => provider_toggle(talk, s)),
				);

			update();

			return talk.subscribe(update);
		},
	};
}
