import { transcript_text, type Conversation } from '@svarness/core';
import type { ChatMessage, ExtensionResult } from '@svarness/domain';
import type { open_history } from '@svarness/store';
import type { AppServices } from './services.ts';

type StoppableRenderer = {
	readonly isDestroyed: boolean;
	once(event: 'destroy', listener: () => void): void;
	off(event: 'destroy', listener: () => void): void;
	closed: Promise<unknown>;
};

export type Stop = 'closed' | 'reload';

let asked: { session: string } | undefined;
let wake: (() => void) | undefined;

export function request_reload(session: string) {
	asked = { session };
	wake?.();
}

export function take_reload() {
	const reload = asked;

	asked = undefined;

	return reload;
}

export async function until_stopped(
	renderer: StoppableRenderer,
): Promise<Stop> {
	if (!renderer.isDestroyed && !asked)
		await new Promise<void>((end) => {
			const stop = () => {
				renderer.off('destroy', stop);
				end();
			};

			renderer.once('destroy', stop);
			wake = stop;
		});

	wake = undefined;

	if (take_reload()) return 'reload';

	await renderer.closed;

	return 'closed';
}

export function reload_command(
	services:
		| Pick<AppServices, 'current_session' | 'flush_session'>
		| undefined,
): Extract<ExtensionResult, { kind: 'done' }> {
	if (!services) throw new Error('/reload is unavailable.');
	services.flush_session?.();

	return {
		kind: 'done',
		after: () => request_reload(services.current_session()),
	};
}

type ReloadApp = {
	database: string;
	conversation: Pick<Conversation, 'messages'>;
	services: Pick<
		AppServices,
		'workspace' | 'current_session' | 'resume_session'
	>;
};

export function capture_reload({
	database,
	conversation,
	services,
}: ReloadApp) {
	return {
		id: services.current_session(),
		workspace: services.workspace,
		database,
		messages: conversation.messages,
	};
}

export type ReloadSession = ReturnType<typeof capture_reload>;

function same_message(before: ChatMessage, after: ChatMessage) {
	return (
		before.role === after.role &&
		before.compaction?.created_at === after.compaction?.created_at &&
		transcript_text(before) === transcript_text(after)
	);
}

export function reopen_session(
	resume: ReloadSession | undefined,
	history: Pick<ReturnType<typeof open_history>, 'title'>,
	app: ReloadApp,
): boolean | undefined {
	if (!resume) return undefined;
	const { services, conversation, database } = app;
	const { workspace } = services;

	if (
		workspace !== resume.workspace ||
		!history.title(workspace, resume.id)
	)
		return false;
	services.resume_session(resume.id);
	const { messages } = conversation;

	if (
		database !== resume.database ||
		messages.length !== resume.messages.length ||
		!messages.every((m, i) => same_message(resume.messages[i], m))
	)
		return true;

	messages.forEach((message, i) => {
		const { telemetry } = resume.messages[i];

		if (telemetry) message.telemetry = telemetry;
	});

	return true;
}
