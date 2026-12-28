import { destination, is_local } from './provider.ts';
import { provider_note, talk_report } from './settings.ts';
import type { Talk, TalkContext, TalkStatus } from './talk.ts';

const cancelled = 'Talk setup cancelled.';

function keep_note(p: Extract<TalkStatus, { mode: 'dictation' }>) {
	if (p.key_source)
		return `Enter with nothing uses the ${p.key_source} key.`;

	return p.provider.key === 'optional'
		? 'Leave it empty if the server needs no key.'
		: 'This provider needs a key.';
}

export async function talk_setup(talk: Talk, ctx: TalkContext) {
	const providers = talk.providers();

	const id = await ctx.ui.panel({
		kind: 'pick',
		title: 'Talk: choose a provider',
		options: providers.map((s) => ({
			id: s.provider.id,
			label: s.provider.name + (s.enabled ? ': on' : ''),
			description: provider_note(s, ctx),
		})),
	});

	const selected = providers.find((s) => s.provider.id === id);

	if (!selected || ctx.signal.aborted) return cancelled;

	if (selected.mode === 'native')
		return talk_report(
			await talk.setup({ provider: selected.provider.id }),
			ctx,
		);

	const { provider } = selected;

	const frame = {
		title: `Talk › ${provider.name}`,
		footer: 'Enter next   Esc cancel',
		allow_empty: true,
	};

	const fields = { endpoint: '', model: '' };

	for (const field of ['endpoint', 'model'] as const) {
		const value = await ctx.ui.panel({
			...frame,
			kind: 'input',
			text:
				field === 'endpoint'
					? 'Endpoint: any server that speaks this protocol'
					: 'Model',
			value: selected[field],
		});

		if (value === undefined) return cancelled;
		fields[field] = value.trim() || provider.defaults[field];
	}

	const where =
		destination(fields.endpoint) +
		(is_local(fields.endpoint) ? ', on this machine' : '');

	let error: string | undefined;
	let key: string | undefined;

	do {
		key = await ctx.ui.panel({
			...frame,
			kind: 'secret',
			text: `Audio goes to ${where}.`,
			detail: `The key is kept in the host's owner-only extension secrets file, never in the conversation. ${keep_note(selected)}`,
			placeholder: 'paste or type',
			error,
		});

		if (key === undefined || ctx.signal.aborted) return cancelled;
		error = `${provider.name} needs a key.`;
	} while (
		!key &&
		!selected.key_source &&
		provider.key === 'required'
	);

	const status = await talk.setup({
		provider: provider.id,
		...fields,
		key: key || undefined,
	});

	return talk_report(status, ctx);
}
