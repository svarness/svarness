import type { WidgetSourceInfo } from '@svarness/domain';
import {
	registered_completion,
	type CompletionHost,
} from '../extensions/registered/command.ts';
import type { ModelServices } from '../services.ts';
import { watch_completion } from '../widgets/watch-completion.ts';
import type { Choice } from './commands.ts';
import { range_completion } from './observability-command.ts';
import { storage_completion } from './storage-command.ts';
import { task_completion } from './task-command.ts';

export function completion_at(
	draft: string,
	sources: readonly WidgetSourceInfo[] = [],
	host?: CompletionHost & { models?: ModelServices },
) {
	const match = /^\/(\S+)\s+([\s\S]*)$/.exec(draft);

	if (!match) return;
	const [, name, prefix] = match;
	let query = prefix;
	let options: Choice[] | undefined;

	if (name === 'model' && host?.models && prefix.trim() !== 'default')
		return {
			query,
			options: [],
			title: '/model',
			models: host.models,
		};

	if (name === 'watch') {
		const watch = watch_completion(prefix, sources);

		if (!watch) return;
		query = watch.query;
		options = watch.options;
	} else if (name === 'observability')
		options = range_completion(prefix);
	else if (name === 'storage') options = storage_completion(prefix);
	else if (name === 'tasks') options = task_completion(prefix);
	else if (host) options = registered_completion(name, prefix, host);

	if (options?.length) return { query, options, title: `/${name}` };
}

export function apply_completion(
	draft: string,
	query: string,
	option: Choice,
) {
	const head = draft.slice(0, draft.length - query.length);

	return head + option.id + (option.id.endsWith('=') ? '' : ' ');
}
