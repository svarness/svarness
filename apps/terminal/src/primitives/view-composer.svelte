<script lang="ts">
	import { ctrl_enter_key, set_draft } from '@svarness/app/composer';
	import {
		attach_images,
		finalize,
		find_image_paths,
	} from '@svarness/app/composer/attachments';
	import { PromptHistory } from '@svarness/app/composer/prompt-history';
	import type {
		ExtensionKeyEvent,
		ViewAction,
		ViewComposer,
	} from '@svarness/domain/harness-api';
	import {
		insert_mention,
		mention_at,
		type Theme,
	} from '@svarness/presentation';
	import MentionPicker from '@svarness/ui/mention-picker.svelte';
	import type { TextareaRenderable } from 'opentui-svelte/core';
	import { flushSync, onMount } from 'svelte';
	import CommandPicker from '../composer/command-picker.svelte';
	import ComposerPanes from '../composer/panes.svelte';
	import { use_dimensions } from '../dimensions.ts';
	import { use_editor } from '../extensions/composer.ts';
	import {
		editor_host,
		view_editors,
	} from '../extensions/view/editors.ts';
	import { should_indent } from './composer-edit.ts';
	import ComposerField from './composer-field.svelte';

	let {
		id,
		field,
		active,
		theme,
		interact,
	}: {
		id: string;
		field: ViewComposer;
		active: boolean;
		theme: Theme;
		interact: (action: ViewAction) => Promise<void>;
	} = $props();

	const host = editor_host();
	const view = view_editors();
	const dimensions = use_dimensions();

	const history = new PromptHistory(() => field.history ?? [], {
		deduplicate: false,
	});

	let input: TextareaRenderable;
	let draft = $state('');
	let caret = $state(0);
	let dismissed = $state<string>();
	let preview = $state(false);
	let expanded = $state(false);
	const value = $derived(field.value ?? draft);
	const open = $derived(active && value !== dismissed);

	const matches = $derived(
		open ? field.get_completions?.(value, caret) : undefined,
	);

	const files = $derived(
		open && !matches?.options.length && field.files && host.files,
	);

	const mention = $derived(files && mention_at(value, caret));
	const picker = $derived(!!matches?.options.length || !!mention);

	const {
		editor,
		draft: handle,
		focused,
	} = use_editor(
		() => input,
		() => !active || view.signal.aborted,
		() => theme,
		() => {
			if (field.extension_keys) host.mounted.blur();
		},
	);

	onMount(() => {
		const entry = {
			draft: handle,
			key,
			file_picker: () => !!mention,
		};

		const name = id;
		view.fields.set(name, entry);

		return () => {
			if (view.fields.get(name) === entry) view.fields.delete(name);
		};
	});

	function cursor() {
		if (input) caret = editor.caret_index();
	}

	function change(node: TextareaRenderable) {
		cursor();
		const text = node.plainText;

		if (text === draft) return;
		history.edited(text);
		draft = text;
		dismissed = undefined;

		if (field.on_input && text !== field.value)
			void interact(() => field.on_input?.(text));
	}

	function dismiss() {
		dismissed = input.plainText;
		input.focus();
	}

	function complete({ id }: { id: string }) {
		if (!matches) return;
		const { start, end = caret, on_complete } = matches;
		const next = value.slice(0, start) + id + value.slice(end);
		void interact(() => {
			on_complete?.(id);
			set_draft(input, next, start + id.length);
		});
		dismiss();
	}

	function choose_file(path: string, browse: boolean) {
		if (!mention) return;
		const next = insert_mention(value, mention, path, browse);
		set_draft(input, next.text, next.caret);

		if (!browse) dismiss();
	}

	function key(event: ExtensionKeyEvent) {
		if (!focused()) return false;

		if (field.extension_keys && host.mounted.key(event, handle))
			return true;

		if (event.kind === 'release') return false;

		if (
			event.meta &&
			!event.shift &&
			!event.ctrl &&
			(event.name === 'p' || event.name === 'm')
		) {
			if (event.kind === 'press') {
				if (event.name === 'p') preview = !preview;
				else expanded = !expanded;
			}

			return true;
		}

		if (ctrl_enter_key(event)) {
			submit();

			return true;
		}

		if (
			event.name === 'tab' &&
			!event.ctrl &&
			!event.meta &&
			should_indent(input)
		)
			return 'picker' as const;

		if (event.ctrl || event.meta || event.shift) return false;

		if (picker) return 'picker' as const;

		if (
			field.history &&
			(event.name === 'up' || event.name === 'down')
		) {
			const next = history.recall(
				event.name,
				input,
				editor.caret_index(),
			);

			if (next !== undefined) {
				void interact(() => {
					field.on_recall?.(next.index);
					set_draft(input, next.text, next.caret);
				});

				return true;
			}
		}

		return false;
	}

	function submit() {
		const text = input.plainText;
		const { on_submit, images } = field;

		if (!on_submit) return;
		history.reset();
		flushSync(() => {
			void interact(async () => {
				if (!images || !find_image_paths(text, host.cwd).length)
					return on_submit(text, []);
				const loaded = await attach_images(text, host.cwd, 1);

				if (view.signal.aborted || input.isDestroyed) return;
				const result = finalize(loaded.text, loaded.attachments);

				return on_submit(result.text, result.images);
			});
		});
	}
</script>

{#if matches?.options.length}
	<CommandPicker
		title={matches.title}
		options={matches.options.map((option) => ({
			...option,
			description: option.description ?? '',
		}))}
		query=""
		{theme}
		onchoose={complete}
		oncomplete={complete}
		onclose={dismiss}
	/>
{:else if mention && files}
	<MentionPicker
		{mention}
		source={files}
		messages={[]}
		{dimensions}
		{theme}
		onchoose={choose_file}
		onaddress={() => {}}
		onclose={dismiss}
	/>
{/if}
<ComposerPanes
	{theme}
	preview={preview && !picker}
	expanded={expanded && !picker}
	destination={field.title ?? 'Message'}
	text={value}
>
	{#snippet children(tall)}
		<ComposerField
			expanded={tall}
			language={field.language}
			{theme}
			{value}
			focused={active}
			label={() => field.title ?? ''}
			tint={field.tone && theme[field.tone]}
			placeholder={field.placeholder ?? ''}
			onready={(node) => {
				input = node;
				cursor();
			}}
			onchange={change}
			oncursor={cursor}
			enter_newline={field.submit_key === 'ctrl+enter'}
			onsubmit={submit}
		/>
	{/snippet}
</ComposerPanes>
