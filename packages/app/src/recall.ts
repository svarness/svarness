import type { RecallPort } from '@svarness/domain';
import type { open_history } from '@svarness/store';

export function history_recall(
	history: Pick<ReturnType<typeof open_history>, 'search_messages'>,
	workspace: string,
	current: () => string | undefined,
): RecallPort {
	return {
		search: (query, limit) =>
			history.search_messages(
				workspace,
				current() ?? '',
				query,
				limit,
			),
	};
}
