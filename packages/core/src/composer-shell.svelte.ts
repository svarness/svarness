import type { ChatMessage } from '@svarness/domain';
import type { ShellTasks } from './shell-tasks.svelte.ts';

export function shell_prefix(draft: string) {
	const text = draft.trimStart();

	if (text.startsWith('!!')) return '!!';

	if (text.startsWith('!')) return '!';
}

export function composer_command(
	message: Pick<ChatMessage, 'role' | 'commands'>,
) {
	const run = message.commands?.[0];

	if (message.role === 'user' && run?.bang) return run;
}

export const shared_command = (message: ChatMessage) =>
	composer_command(message)?.bang === '!';

export class ComposerShell {
	#pending = $state<ChatMessage[]>([]);
	#local = $state<{ at: number; message: ChatMessage }[]>([]);
	#running = $state<{ controller: AbortController; at: number }[]>(
		[],
	);

	get started_at() {
		return this.#running[0]?.at;
	}

	async run(text: string, tasks: ShellTasks) {
		const bang = shell_prefix(text);
		const command = text.trimStart().slice(bang?.length).trim();

		if (!bang || !command)
			throw new Error('Enter a shell command after ! or !!.');
		const controller = new AbortController();
		this.#running.push({ controller, at: Date.now() });
		this.#pending.push({ role: 'user', text });

		try {
			await tasks.run({
				reply: this.#pending.at(-1)!,
				bang,
				signal: controller.signal,
				request: { command },
			});
		} catch (error) {
			if (!controller.signal.aborted) throw error;
		} finally {
			this.#running = this.#running.filter(
				(r) => r.controller !== controller,
			);
		}
	}

	stop(all = false) {
		const targets = all ? this.#running : this.#running.slice(-1);

		for (const { controller } of targets) controller.abort();

		return !!targets.length;
	}

	closing(messages: ChatMessage[]) {
		return messages.concat(this.#pending.filter(shared_command));
	}

	flush(messages: ChatMessage[]) {
		for (const message of this.#pending) {
			if (shared_command(message)) messages.push(message);
			else this.#local.push({ at: messages.length, message });
		}

		this.#pending.length = 0;
	}

	rewind(at: number) {
		this.#local = this.#local.filter((item) => item.at <= at);
	}

	display(messages: ChatMessage[]) {
		if (!this.#local.length && !this.#pending.length) return messages;
		const shown: ChatMessage[] = [];
		let from = 0;

		for (const { at, message } of this.#local) {
			shown.push(...messages.slice(from, at), message);
			from = at;
		}

		return shown.concat(messages.slice(from), this.#pending);
	}
}
