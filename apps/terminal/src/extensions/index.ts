import { commands } from '@svarness/app/commands/commands';
import type { LiveContext } from '@svarness/app/extensions/types';
import { Questions } from '@svarness/app/questions';
import type { ChangeReporter } from '@svarness/core';
import type { ExtensionKeyEvent } from '@svarness/domain/harness-api';
import { mount_questions } from '../questions/index.ts';
import type { ExtensionHost } from './extension.ts';
import { load_user_extensions, UserSlot } from './user/index.ts';

export type { ExtensionPanel } from './extension.ts';

export type ExtensionRuntime = {
	user: UserSlot;
	questions: Questions;
};

function start(live?: LiveContext): ExtensionRuntime {
	const questions = live?.questions ?? new Questions();

	const slot = live
		? load_user_extensions({ ...live, questions })
		: new UserSlot({ cwd: '', auth_path: '', questions });

	return { user: slot, questions };
}

export const start_extensions = (live: LiveContext) => start(live);

export const offline_extensions = () => start();

export const extension_tools = (runtime: ExtensionRuntime) =>
	runtime.user.found.tools;

export const extension_report =
	(runtime: ExtensionRuntime): ChangeReporter =>
	(files, signal) =>
		runtime.user.report(files, signal);

export const extension_ports = (runtime: ExtensionRuntime) => ({
	extra_tools: () => extension_tools(runtime),
	report: extension_report(runtime),
	hooks: () => runtime.user.hooks,
	message_transform: () => runtime.user.found.message_transform,
});

export const session_commands = (runtime: ExtensionRuntime) => [
	...commands,
	...runtime.user.commands,
];

export class MountedExtensions {
	readonly #runtime: ExtensionRuntime;
	readonly #questions: ReturnType<typeof mount_questions>;

	constructor(runtime: ExtensionRuntime, host: ExtensionHost) {
		this.#runtime = runtime;
		this.#questions = mount_questions(host, runtime.questions);
		const slot = runtime.user;
		slot.host = host;
		slot.notify = host.report;
		void slot.ready.then(() => {
			if (slot.found.signal.aborted) return;
			slot.found.ready((source) =>
				slot.context(slot.found.signal, source),
			);
			const count = slot.found.failed.length;

			if (count)
				slot.found.notify(
					`${count} extension${count === 1 ? '' : 's'} failed to load. /extensions shows why.`,
				);
		});
	}

	get commands() {
		return session_commands(this.#runtime);
	}

	run(name: string, args: string) {
		const slot = this.#runtime.user;

		if (name === 'extensions')
			return slot.ready.then(() => ({
				kind: 'message' as const,
				text: slot.describe(),
			}));

		return slot.found.command(name)
			? slot.run(name, args)
			: undefined;
	}

	key(event: ExtensionKeyEvent, draft?: ExtensionHost['draft']) {
		const slot = this.#runtime.user;

		return slot.found.key(event, (source) => {
			const ctx = slot.context(undefined, source);

			return draft ? { ...ctx, composer: draft(ctx.signal) } : ctx;
		});
	}

	blur() {
		this.#runtime.user.found.blur();
	}

	get title() {
		return (
			this.#questions.title() ||
			this.#runtime.user.status.values().next().value ||
			''
		);
	}

	get waiting() {
		return this.#questions.waiting();
	}

	dispose() {
		const slot = this.#runtime.user;
		slot.found.dispose();
		slot.host = undefined;
		slot.status.clear();
		this.#questions.dispose();
	}
}
