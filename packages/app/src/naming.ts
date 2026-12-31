import type { Conversation, SideRequests } from '@svarness/core';
import type { ChatMessage } from '@svarness/domain';
import type {
	ObservabilityStore,
	open_history,
	TitleSource,
} from '@svarness/store';

type Deps = {
	side: Pick<SideRequests, 'name' | 'can_name'>;
	current: () => string;
	title: () => { source: TitleSource } | undefined;
	write: (id: string, name: string) => void;
	enabled: () => boolean;
};

export function create_namer({
	side,
	current,
	title,
	write,
	enabled,
}: Deps) {
	const asked = new Set<string>();
	let controller: AbortController | undefined;

	function consider(messages: readonly ChatMessage[]) {
		const id = current();
		const last = messages.at(-1);

		if (
			asked.has(id) ||
			!enabled() ||
			!side.can_name ||
			last?.role !== 'assistant' ||
			!last.text.trim() ||
			messages.filter((m) => m.role === 'user').length !== 1 ||
			(title() ?? { source: 'derived' }).source !== 'derived'
		)
			return;
		asked.add(id);
		const mine = (controller = new AbortController());

		const exchange = messages.map(({ role, text }) => ({
			role,
			text,
		}));

		void side
			.name(exchange, mine.signal)
			.then((name) => {
				if (
					!name ||
					mine.signal.aborted ||
					current() !== id ||
					title()?.source === 'manual'
				)
					return;
				write(id, name);
			})
			.catch(() => {})
			.finally(() => {
				if (controller === mine) controller = undefined;
			});
	}

	return {
		consider,
		skip: (id: string) => void asked.add(id),
		cancel() {
			controller?.abort();
			controller = undefined;
		},
	};
}

export function bind_side_requests({
	chat,
	observability,
	history,
	workspace,
	current,
	enabled,
	on_named,
}: {
	chat: Pick<Conversation, 'side'>;
	observability: Pick<ObservabilityStore, 'record_side'>;
	history: ReturnType<typeof open_history>;
	workspace: string;
	current: () => string;
	enabled: () => boolean;
	on_named: () => void;
}) {
	const namer = create_namer({
		side: chat.side,
		current,
		title: () => history.title(workspace, current()),
		write(id, name) {
			history.set_title(workspace, id, name, 'auto');
			on_named();
		},
		enabled,
	});

	const stop_recording = chat.side.on_request((request, session) => {
		try {
			observability.record_side(
				workspace,
				session ?? current(),
				request.kind,
				request,
			);
		} catch {}
	});

	return { namer, stop_recording };
}
