import type { ExtensionView } from '@svarness/domain/harness-api';
import type { Preview } from '../transcript/preview.svelte.ts';
import { validate_view, type ExtensionHost } from './extension.ts';

type Lifetime = { signal: AbortSignal; close(): void };

export type SideView = Lifetime & { spec: ExtensionView };

type Content = { spec: ExtensionView } | { preview: Preview };

export class SideViews {
	current = $state.raw<Content & Lifetime>();
	focused = $state(false);

	open: NonNullable<ExtensionHost['side_view']> = (spec, signal) => {
		if (signal.aborted) return;
		validate_view(spec);
		this.show({ spec }, signal);
	};

	show(content: Content, signal: AbortSignal, focus = true) {
		if (signal.aborted) return;
		this.current?.close();

		const close = () => {
			signal.removeEventListener('abort', close);

			if (this.current?.close !== close) return;
			this.current = undefined;
			this.focused = false;
		};

		signal.addEventListener('abort', close, { once: true });
		this.current = { ...content, signal, close };
		this.focused = focus;
	}
}
