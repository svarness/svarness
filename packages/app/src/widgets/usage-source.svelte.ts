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
			'Token, request, tool-call and cost totals, refreshed after each turn.',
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
					const { totals } = services.usage(scope, 'totals');
					emit({
						status: 'ok',
						text: `${scope_label(scope)}: ${usage_totals_text(totals)}`,
						data: { scope, totals },
					});
				} catch {
					emit({ status: 'error', text: usage_unavailable });
				}
			};

			const stop = $effect.root(() => {
				if (chat.phase !== 'idle') read();

				const idle_count = $derived(
					chat.phase === 'idle' ? chat.messages.length : undefined,
				);

				$effect(() => {
					if (idle_count !== undefined) untrack(read);
				});
			});

			signal.addEventListener('abort', stop, { once: true });
		},
	};
}
