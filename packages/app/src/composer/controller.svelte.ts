import { shell_prefix, type Conversation } from '@svarness/core';
import type { ImageAttachment } from '@svarness/domain';
import {
	address_draft,
	addressed_command,
	insert_mention,
	message_body,
	shortcuts,
	update_address,
	type MentionProvider,
	type MentionTarget,
} from '@svarness/presentation';
import { is_prompt } from '@svarness/rules';
import type { ConversationNav } from '../agent/nav.svelte.ts';
import type { Choice } from '../commands/commands.ts';
import { apply_completion } from '../commands/completion.ts';
import { task_draft } from '../commands/task-command.ts';
import type { Feedback } from '../feedback.svelte.ts';
import { key_hints } from '../status.ts';
import {
	find_image_paths,
	remove_chip_before,
} from './attachments.ts';
import {
	Completions,
	type CompletionSources,
} from './completions.svelte.ts';
import { composer_hint, set_draft, shell_modes } from './index.ts';
import {
	expand_pastes,
	mark_paste,
	move_pastes,
	paste_marker,
	type PasteInput,
} from './pastes.ts';
import type {
	HistoryInput,
	PromptHistory,
} from './prompt-history.ts';
import { RecipientDrafts } from './recipient-drafts.svelte.ts';

export type ComposerInput = HistoryInput &
	PasteInput & {
		readonly isDestroyed: boolean;
		cursorOffset: number;
		replaceText(text: string): void;
		setText(text: string): void;
		clear(): void;
		focus(): void;
	};

export type ComposerEditor = {
	input: () => ComposerInput;
	caret_index: () => number;
	insert: (text: string) => void;
};

export type ComposerDeps = ComposerEditor &
	Pick<CompletionSources, 'complete_args' | 'files' | 'library'> & {
		chat: () => Conversation;
		nav: ConversationNav;
		user_sent(): void;
		feedback: Feedback;
		prompts: PromptHistory;
		cwd: () => string;
		panel: () => boolean;
		mentions?: () => MentionProvider | undefined;
		run: (text: string, original: string) => Promise<void>;
		scroll_bottom: () => void;
	};

export class Composer {
	draft = $state('');
	caret = $state(0);
	dismissed = $state('');
	readonly #recipients: RecipientDrafts;
	get attached() {
		return this.#recipients.current.attached;
	}
	get back() {
		return this.#recipients.current.back;
	}
	readonly completions: Completions;
	readonly chips = $derived(this.attached.chips(this.draft));
	readonly #pastes = $derived.by(() =>
		this.draft ? this.#recipients.current.pastes : [],
	);
	readonly has_pastes = $derived(this.#pastes.length > 0);
	readonly expanded_draft = $derived(
		expand_pastes(this.draft, this.#pastes),
	);
	readonly expanded_caret = $derived(
		expand_pastes(this.draft, this.#pastes, this.caret).length,
	);
	readonly #deps: ComposerDeps;

	constructor(deps: ComposerDeps) {
		this.#deps = deps;
		this.#recipients = new RecipientDrafts(deps);

		this.completions = new Completions({
			draft: () => this.draft,
			caret: () => this.caret,
			dismissed: () => this.dismissed,
			blocked: () =>
				!!deps.feedback.busy ||
				deps.panel() ||
				!!shell_prefix(this.draft) ||
				task_draft(this.draft),
			complete_args: deps.complete_args,
			files: deps.files,
			library: deps.library,
			mention_command: () => this.mentions?.command,
		});
	}

	get #input() {
		return this.#deps.input();
	}

	get shell() {
		const prefix = shell_prefix(this.draft);

		if (prefix && !this.#deps.nav.viewed && this.#deps.chat().can_run)
			return shell_modes[prefix];
	}

	hint(idle: boolean, suggestion: string) {
		if (this.#deps.chat().phase === 'shell')
			return 'Enter queues   Esc stops the command…';

		return composer_hint(idle, suggestion);
	}

	keys(idle: boolean, pins: boolean) {
		const mode = this.shell;
		const chat = this.#deps.chat();

		if (mode)
			return shortcuts(
				['Enter', 'run'],
				mode.hint,
				!idle && ['Esc', 'stop'],
			);

		if (chat.shell_running && chat.phase === 'replying')
			return shortcuts([
				'Esc',
				'stop command (model keeps replying)',
			]);

		return key_hints({
			idle,
			pins,
			shell: chat.phase === 'shell',
			suggestion: !!chat.suggestion,
		});
	}

	#reset_history() {
		this.#deps.prompts.reset();
		this.#recipients.reset_history();
	}

	get stashed() {
		return this.#recipients.stashed;
	}

	stash() {
		if (!this.#recipients.stash()) return false;
		this.#reset_history();
		this.sync();

		return true;
	}

	restore_stash() {
		if (!this.#recipients.restore_stash()) return false;
		this.#reset_history();
		this.sync();

		return true;
	}

	replace_draft(text: string, caret = text.length) {
		this.#reset_history();
		this.#recipients.current.address = undefined;
		this.attached.restore([]);
		this.back.take();
		const input = this.#input;
		input.setText(text);
		input.cursorOffset =
			input.editBuffer.stringIndexToCellOffset(caret);
		this.sync();
	}

	edit_draft(text: string, caret = text.length) {
		const address = this.#expanded_address;
		const previous = this.expanded_draft;
		this.#reset_history();
		set_draft(this.#input, text, caret);
		this.sync();
		this.#recipients.current.address =
			address && update_address(address, previous, text);
	}

	expand_pastes() {
		if (!this.has_pastes) return false;
		this.edit_draft(this.expanded_draft, this.expanded_caret);

		return true;
	}

	#edit(text: string, caret = text.length) {
		const pastes = move_pastes(this.draft, text, this.#pastes);
		set_draft(this.#input, text, caret);

		for (const paste of pastes) mark_paste(this.#input, paste);
	}

	switch_recipient() {
		if (!this.#recipients.switch_to(this.#deps.nav.conversation))
			return false;
		this.#deps.prompts.reset();
		this.sync();

		return true;
	}

	sync() {
		const input = this.#input;

		if (!input) return;
		const previous = this.draft;
		this.draft = input.plainText;
		this.caret = this.#deps.caret_index();
		const recipient = this.#recipients.current;

		if (this.draft !== previous) {
			this.#deps.prompts.edited(this.draft);

			if (!this.#deps.prompts.browsing)
				this.#recipients.reset_history();
		}

		if (recipient.address && this.draft !== previous)
			recipient.address = update_address(
				recipient.address,
				previous,
				this.draft,
			);

		if (this.draft !== this.dismissed) this.dismissed = '';
	}

	recall(direction: 'up' | 'down') {
		const input = this.#input;

		if (!input) return false;
		const text = input.plainText;

		if (direction === 'up' && !text && !this.#deps.nav.viewed) {
			const queued = this.#deps
				.chat()
				.queue.items.findLast((item) => is_prompt(item.delivery));

			if (queued) return this.edit_queued(queued.id);
		}

		const next = this.#deps.prompts.recall(
			direction,
			input,
			this.#deps.caret_index(),
		);

		if (!next) return false;
		this.#recipients.recall(next.text, next.index === undefined);
		this.sync();

		return true;
	}

	edit_queued(id: number) {
		if (this.#deps.panel() || this.#deps.nav.viewed || this.draft)
			return false;
		const item = this.#deps.chat().queue.take(id);

		if (item) this.fill(item.text, item.images);
		this.back.set(item);

		return !!item;
	}

	fill(text: string, images: readonly ImageAttachment[]) {
		this.attached.restore(images);
		set_draft(this.#input, text);
	}

	dismiss_picker = () => {
		this.dismissed = this.draft;
		this.#input.focus();
	};

	complete_snippet = (option: Choice) => {
		const snippet = this.completions.snippet;

		const entry = snippet?.entries.find(
			(item) => item.name === option.id,
		);

		if (!snippet || !entry) return;

		this.#deps.feedback.attempt(() => {
			const start = this.caret - snippet.query.length;
			const text = entry.text;
			this.#edit(
				this.draft.slice(0, start) +
					text +
					this.draft.slice(this.caret),
				start + text.length,
			);
			this.#input.focus();
		});
	};

	complete_command = (option: Choice) => {
		const input = this.#input;
		const args = this.completions.args;

		if (args)
			this.#edit(apply_completion(this.draft, args.query, option));
		else {
			input.clear();
			this.#deps.insert(option.label + ' ');
		}

		input.focus();
	};

	get mentions() {
		if (!this.address && !this.#deps.nav.viewed)
			return this.#deps.mentions?.();
	}

	get address() {
		return this.#recipients.current.address;
	}

	get #expanded_address() {
		const address = this.address;

		if (!address || !this.has_pastes) return address;

		return {
			...address,
			start: expand_pastes(this.draft, this.#pastes, address.start)
				.length,
		};
	}

	get expanded_body() {
		const address = this.#expanded_address;

		return address
			? message_body(this.expanded_draft, address)
			: this.expanded_draft;
	}

	choose_target = (target: MentionTarget) => {
		const mention = this.completions.mention;

		if (!mention) return;

		const { text, caret, address } = address_draft(
			this.draft,
			mention,
			target,
		);

		this.#edit(text, caret);

		this.#recipients.current.address = address;
		this.dismissed = text;
		this.#input.focus();
	};

	choose_file = (path: string, browse: boolean) => {
		const mention = this.completions.mention;

		if (!mention) return;
		const next = insert_mention(this.draft, mention, path, browse);
		this.#edit(next.text, next.caret);

		if (!browse) this.dismissed = next.text;
		this.#input.focus();
	};

	paste(event: { preventDefault(): void }, pasted: string) {
		if (this.#deps.panel()) return event.preventDefault();

		const text = pasted
			.replace(/\r\n?/g, '\n')
			.replace(/[^\P{Cc}\t\n]/gu, '');

		const { feedback } = this.#deps;
		const cwd = this.#deps.cwd();

		if (
			shell_prefix(this.draft) ||
			shell_prefix(text) ||
			task_draft(this.draft) ||
			task_draft(text)
		)
			return;

		const recipient = this.#recipients.current;

		if (!find_image_paths(text, cwd).length) {
			if (text.trimStart().startsWith('/')) return;
			const marker = paste_marker(text, recipient.paste_id + 1);

			if (!marker) return;
			event.preventDefault();
			recipient.paste_id++;
			this.#deps.insert(marker);
			const end = this.#deps.caret_index();
			mark_paste(this.#input, {
				start: end - marker.length,
				end,
				text,
			});

			return;
		}

		event.preventDefault();
		void recipient.attached
			.attach(text, cwd, this.draft)
			.then((done) => {
				if (this.#input.isDestroyed) return;
				recipient.attached.add(done.attachments);
				recipient.insert(done.text);
				feedback.notice = done.notice || feedback.notice;
			});
	}

	remove_chip() {
		const input = this.#input;

		if (!input) return false;
		const removed = remove_chip_before(input.plainText, this.caret);

		if (!removed) return false;
		this.#edit(removed.text, removed.caret);

		return true;
	}

	async #send_addressed(original: string) {
		const recipient = this.#recipients.current;
		const address = recipient.address;

		if (!address) return;
		const { target } = address;
		const { feedback } = this.#deps;
		const body = this.expanded_body.trim();
		feedback.clear();

		if (!body)
			return feedback.fail('Write a message for the recipient.');

		if (this.chips.length)
			return feedback.fail('Addressed messages are text only.');

		if ('command' in target)
			return this.#deps.run(
				addressed_command(target, body),
				original,
			);

		await feedback.working('Sending message', async () => {
			await target.send(body);
			feedback.notice = 'Sent to ' + target.kind + ': ' + target.name;

			if (recipient.text !== original) return;
			recipient.back.take();
			recipient.clear();
		});
	}

	async submit(send_now = false) {
		const { chat: get_chat, nav, feedback } = this.#deps;
		const cwd = this.#deps.cwd();
		const chat = get_chat();
		const input = this.#input;

		if (this.#deps.panel() || feedback.busy) return;

		if (this.switch_recipient()) return;

		this.sync();
		const original = input.plainText;
		const text = this.expanded_draft.trim();

		if (!text) {
			if (send_now && !nav.viewed) chat.send_now();

			return;
		}

		this.#reset_history();

		if (this.address) return this.#send_addressed(original);

		if (text.startsWith('/')) return this.#deps.run(text, original);

		const prefix = shell_prefix(text);

		if (prefix) {
			feedback.clear();

			if (nav.viewed)
				return feedback.fail(
					'Run shell commands in the main conversation.',
				);

			if (!chat.can_run)
				return feedback.fail('Shell commands are unavailable.');

			if (text === prefix)
				return feedback.fail('Enter a shell command after ! or !!.');

			if (this.attached.chips(original).length)
				return feedback.fail(
					'Remove image attachments before running a command.',
				);
			this.attached.restore([]);
			this.back.take();
			input.clear();
			this.#deps.scroll_bottom();

			return chat.run_bang(text);
		}

		if (nav.viewed) {
			feedback.error = nav.send(text, () => input.clear()) ?? '';

			return;
		}

		this.#deps.user_sent();

		const recipient = this.#recipients.current;

		const typed = find_image_paths(text, cwd).length
			? await recipient.attached.attach(text, cwd, this.draft)
			: recipient.attached.plain(text);

		feedback.error = feedback.notice = typed.notice;

		if (input.isDestroyed) return;

		const {
			held,
			text: final,
			images,
		} = recipient.attached.take(typed);

		recipient.clear();
		this.#deps.scroll_bottom();

		if (chat.phase !== 'idle' || recipient.back.pending) {
			chat.enqueue(final, images, 'message', recipient.back.take());

			if (send_now) chat.send_now();

			return;
		}

		const sent = await chat.send(final, images);

		if (sent === false && !input.isDestroyed && !recipient.text) {
			recipient.attached.put_back(held);
			recipient.insert(typed.text);
		}
	}
}
