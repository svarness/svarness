import type { ChatModel, Mail } from '@svarness/domain';
import { coordinator as coordinator_name } from '@svarness/domain';
import type { ChildConversation } from '@svarness/domain/harness-api';
import {
	observe_mail,
	observe_model,
	type SavedModel,
} from '@svarness/store';
import { hash, randomUUID } from 'node:crypto';
import {
	snapshot_messages,
	type SessionStores,
} from '../session/services.svelte.ts';
import { agent_chat } from './agent.svelte.ts';
import type { ModelFor } from './ports.ts';

export type AgentRecording = {
	owner?: string;
	stores: SessionStores;
	workspace: string;
	session: () => string | undefined;
};

type RecordedChild = {
	id: string;
	coordinator?: string;
	selection?: SavedModel;
};

type OpenChildModel = (
	agent: Parameters<ModelFor>[0],
	session: () => string,
) => { model: ChatModel; selection: SavedModel };

function recording_mail(
	{ stores, workspace, session, owner }: AgentRecording,
	session_of: (name: string) => string | undefined,
) {
	const record = observe_mail(
		{
			workspace,
			record_delivery: stores.observability?.record_delivery,
		},
		'team',
		session_of,
	);

	const pending = new Map<string, Mail>();
	const { mailbox } = stores.history;

	// Keep extension paths out of delivery logs and use the same key for replies.
	const prefix =
		owner === undefined ? '' : '@' + hash('sha256', owner) + ':';

	function save(mail: Mail, delivery?: Mail['deliveries'][number]) {
		const id = session();

		const scoped = prefix ? { ...mail, id: prefix + mail.id } : mail;

		if (id && mailbox.save(workspace, id, scoped))
			pending.delete(mail.id);
		else pending.set(mail.id, mail);

		if (id && delivery)
			record(
				id,
				mail.reply_to
					? { ...scoped, reply_to: prefix + mail.reply_to }
					: scoped,
				delivery.recipient,
				delivery.outcome,
			);
	}

	return {
		load(options?: { include_legacy?: boolean }) {
			const id = session();

			if (!id) return [];
			const entries = mailbox.load(workspace, id);

			if (!prefix) return entries;

			return entries.flatMap((entry) => {
				if (entry.id.startsWith(prefix))
					return [{ ...entry, id: entry.id.slice(prefix.length) }];

				return options?.include_legacy && !entry.id.startsWith('@')
					? [entry]
					: [];
			});
		},
		save,
		flush() {
			for (const mail of pending.values()) save(mail);
		},
	};
}

function child_entries(session: AgentRecording['session']) {
	const entries = new Map<string, RecordedChild>();

	const entry = (name: string) => {
		let found = entries.get(name);

		if (!found)
			entries.set(
				name,
				(found = { id: randomUUID(), coordinator: session() }),
			);

		return found;
	};

	return { entry, entries };
}

export function create_child_sessions(
	record: AgentRecording,
	find: (name: string) => ChildConversation | undefined,
) {
	const { stores, workspace, session } = record;
	const { entry, entries } = child_entries(session);

	const saved = new Set<string>();
	const waiting = new Set<string>();

	const mail_history = recording_mail(record, (name) => {
		if (name === coordinator_name) return session();

		if (find(name)) return entry(name).id;
	});

	function save(name: string) {
		const agent = find(name);
		const chat = agent && agent_chat(agent);
		const found = entry(name);
		const { id } = found;
		const coordinator = (found.coordinator ??= session());

		if (!chat || !coordinator) return false;

		try {
			const messages = snapshot_messages(chat);

			stores.history.save_agent(
				workspace,
				coordinator,
				id,
				name,
				messages,
				agent?.call,
			);

			if (found.selection && !saved.has(name))
				stores.history.selection.save(workspace, id, found.selection);

			saved.add(name);

			return true;
		} catch {
			return false;
		}
	}

	const saved_coordinator = () => {
		mail_history.flush();

		for (const name of waiting) if (save(name)) waiting.delete(name);
	};

	return {
		mail_history,
		model_for:
			(open: OpenChildModel): ModelFor =>
			(agent) => {
				const found = entry(agent.name);
				const session_id = () => found.id;
				const { model, selection } = open(agent, session_id);
				found.selection = selection;

				return observe_model(model, stores, {
					workspace,
					session: session_id,
					messages: () => {
						const child = find(agent.name);

						return child ? (agent_chat(child)?.messages ?? []) : [];
					},
				});
			},
		turn_ended(name: string) {
			waiting.add(name);
			saved_coordinator();
		},
		saved_coordinator,
		saved_status: (id: string, name: string) =>
			entries.get(name)?.id === id ? find(name)?.status : undefined,
		session_of: (name: string) => entry(name).id,
		selection_of: (name: string) => entry(name).selection,
	};
}
