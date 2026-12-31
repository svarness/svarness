import { Conversation } from '@svarness/core';
import type {
	ChatModel,
	CommandRunner,
	WidgetSource,
} from '@svarness/domain';
import { observe_model, open_databases } from '@svarness/store';
import { open_session_stores } from '../open-stores.ts';
import { bind_session_services } from '../session/services.svelte.ts';

async function unexpected_tool(): Promise<never> {
	throw new Error('Unexpected workspace tool call');
}

export function open_test_session(
	model: ChatModel = { async reply() {} },
	auto_name = () => true,
	shell?: CommandRunner,
	database = ':memory:',
	workspace = '/project',
) {
	const dbs = open_databases(database);
	const stores = open_session_stores(dbs, auto_name, (text) => text);
	const sources: WidgetSource[] = [];
	let current: (() => string) | undefined;

	const chat: Conversation = new Conversation({
		model: observe_model(model, stores, {
			workspace,
			session: () => current?.(),
			messages: () => chat.messages,
		}),
		sources,
		shell,
	});

	const session = bind_session_services(chat, stores, workspace, {
		list_files: unexpected_tool,
		read: unexpected_tool,
		read_text: unexpected_tool,
		read_image: unexpected_tool,
		codemode: unexpected_tool,
	});

	current = () => session.services.current_session();

	return {
		dbs,
		db: dbs.history,
		stores,
		chat,
		sources,
		session,
		close: () => {
			session.dispose();
			chat.dispose();
			dbs.close();
		},
	};
}
