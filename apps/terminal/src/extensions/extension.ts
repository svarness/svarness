import type {
	ExtensionComposer,
	ExtensionContext,
	ExtensionFeed,
	ExtensionPrompt,
	ExtensionView,
} from '@svarness/domain/harness-api';
import type { Theme } from '@svarness/presentation';
import type { Component } from 'svelte';
import * as v from 'valibot';
import { ViewTab } from '../tab-title.svelte.ts';
import type { DiffReview } from '../transcript/preview.svelte.ts';
import Feed from './feed.svelte';
import Prompt from './prompt.svelte';
import View from './view.svelte';

export type ExtensionHost = Partial<
	Pick<
		ExtensionContext['ui'],
		| 'copy_text'
		| 'saved_conversations'
		| 'parent_conversation'
		| 'resume_conversation'
	>
> & {
	theme?(): Theme;
	side_view?(view: ExtensionView, signal: AbortSignal): void;
	review?(preview: DiffReview, signal: AbortSignal): void;
	view_conversation?(
		view?: Parameters<ExtensionContext['ui']['view_conversation']>[0],
		signal?: AbortSignal,
	): void;
	draft?(signal?: AbortSignal): ExtensionComposer | undefined;
	main?(): boolean;
	report: (message: string) => void;
	open_panel: (panel: ExtensionPanel) => {
		close(): void;
		waiting(): boolean;
	};
};

export type PanelProps = {
	theme: Theme;
	onclose: (message?: string, failed?: boolean) => void;
};

export type ExtensionPanel = {
	readonly view?: ViewTab;
	readonly component: Component<PanelProps>;
	readonly props: object;
};

export function extension_panel<P extends object>(
	component: Component<P & PanelProps>,
	props: P,
): ExtensionPanel {
	// SAFETY: panels.svelte spreads the paired P props before supplying theme and onclose.
	return { component: component as Component<PanelProps>, props };
}

const optional_text = v.optional(v.string());

const panel_text = {
	title: v.string(),
	text: optional_text,
	detail: optional_text,
	footer: optional_text,
	error: optional_text,
};

const prompt_spec = v.variant('kind', [
	v.object({
		...panel_text,
		kind: v.literal('feed'),
		selectable: v.optional(v.boolean()),
		empty: optional_text,
		subscribe: v.custom<ExtensionFeed['subscribe']>((value) =>
			v.is(v.function(), value),
		),
	}),
	v.object({ ...panel_text, kind: v.literal('busy') }),
	v.object({
		...panel_text,
		kind: v.picklist(['input', 'secret']),
		value: optional_text,
		placeholder: optional_text,
		allow_empty: v.optional(v.boolean()),
	}),
	v.object({
		...panel_text,
		kind: v.literal('pick'),
		empty: optional_text,
		options: v.array(
			v.object({
				id: v.string(),
				label: v.string(),
				description: optional_text,
				search: optional_text,
			}),
		),
	}),
]);

function show_panel(
	open: ExtensionHost['open_panel'],
	signal: AbortSignal,
	create: (answer: (value?: string) => void) => ExtensionPanel,
): Promise<string | undefined> {
	if (signal.aborted) return Promise.resolve(undefined);

	return new Promise((resolve) => {
		const abort = () => answer();

		function answer(value?: string) {
			signal.removeEventListener('abort', abort);
			panel.close();
			resolve(value);
		}

		const panel = open(create(answer));
		signal.addEventListener('abort', abort, { once: true });
	});
}

export function prompt_user(
	open: ExtensionHost['open_panel'],
	spec: ExtensionPrompt,
	signal: AbortSignal,
) {
	return show_panel(open, signal, (answer) => {
		const parsed = v.safeParse(prompt_spec, spec);

		if (!parsed.success) throw new Error('Invalid extension panel.');
		const data = parsed.output;

		return data.kind === 'feed'
			? extension_panel(Feed, { spec: data, answer })
			: extension_panel(Prompt, { spec: data, answer });
	});
}

const view_spec = v.object({
	frame: v.optional(v.boolean()),
	title: v.string(),
	render: v.function(),
	mount: v.optional(v.function()),
	on_key: v.optional(v.function()),
});

export function validate_view(spec: ExtensionView) {
	if (!v.is(view_spec, spec))
		throw new Error('Invalid extension view.');
}

export async function show_view(
	open: ExtensionHost['open_panel'],
	spec: ExtensionView,
	signal: AbortSignal,
) {
	await show_panel(open, signal, (answer) => {
		validate_view(spec);

		const view = new ViewTab();

		return {
			...extension_panel(View, {
				spec,
				answer,
				signal,
				tab: view,
				prompt: prompt_user,
			}),
			view,
		};
	});
}
