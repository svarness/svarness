import type { Conversation } from '@svarness/core';
import type { WidgetSource } from '@svarness/domain';
import {
	scope_label,
	usage_totals_text,
	usage_unavailable,
} from '@svarness/presentation';
import { untrack } from 'svelte';
import type { AppServices } from '../services.ts';

export function create_usage_source(
	chat: Conversation,
	services: Pick<AppServices, 'usage'>,
): WidgetSource {
	return {
		name: 'usage',
		description:
			'Token, request, tool-call and cost totals. Session usage includes completed requests in the running turn.',
		args: {
			scope: {
				type: 'string',
				description: '"session" (default) or "workspace".',
			},
		},
		start({ scope = 'session' }, emit, signal) {
			if (scope !== 'session' && scope !== 'workspace')
				return emit({
					status: 'error',
					text: 'scope must be session or workspace.',
				});

			const read = () => {
				try {
					const { totals, active } = services.usage(scope, 'totals');
					emit({
						status: 'ok',
						text: `${scope_label(scope)}: ${usage_totals_text(totals, active)}`,
						data: { scope, totals, active },
					});
				} catch {
					emit({ status: 'error', text: usage_unavailable });
				}
			};

			const stop = $effect.root(() => {
				const latest = () =>
					scope === 'session' && chat.phase === 'replying'
						? chat.messages.at(-1)?.telemetry?.requests.at(-1)
						: undefined;

				let previous = latest();

				if (chat.phase !== 'idle') untrack(read);

				const idle_count = $derived(
					chat.phase === 'idle' ? chat.messages.length : undefined,
				);

				$effect(() => {
					const current = latest();

					if (idle_count !== undefined || current !== previous)
						untrack(read);
					previous = current;
				});
			});

			signal.addEventListener('abort', stop, { once: true });
		},
	};
}
