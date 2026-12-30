import type { AppServices } from '@svarness/app/services';
import { getRenderer } from 'opentui-svelte';
import type { MouseEvent } from 'opentui-svelte/core';
import { onDestroy } from 'svelte';
import { on_text_click } from '../primitives/text-click.ts';

export function use_links(
	services: () => AppServices | undefined,
	preview: (href: string, app: AppServices) => void,
	report: (message: string) => void,
) {
	const renderer = getRenderer();

	const click = on_text_click(
		(href) => {
			const app = services();

			if (!app) return;
			renderer.clearSelection();

			if (href.startsWith('file:')) {
				preview(href, app);

				return;
			}

			void app.open_url(href).then((opened) => {
				if (!opened) report('Could not open the link.');
			});
		},
		(x, y) => renderer.getLinkAt(x, y),
	);

	let cell: { x: number; y: number } | undefined;
	let pointing = false;

	function update_pointer() {
		const link =
			cell !== undefined &&
			renderer.getLinkIdAt(cell.x, cell.y) !== 0;

		if (link === pointing) return;

		pointing = link;
		renderer.setMousePointer(link ? 'pointer' : 'default');
		renderer.requestRender();
	}

	// Scrolling can move a link under a stationary mouse within one text block.
	renderer.on('frame', update_pointer);
	onDestroy(() => {
		renderer.off('frame', update_pointer);
		cell = undefined;

		if (!renderer.isDestroyed) update_pointer();
	});

	return (event: MouseEvent) => {
		const { type, x, y } = event;
		cell = type === 'out' || type === 'drag' ? undefined : { x, y };
		update_pointer();
		click(event);
	};
}
