import type { AppServices } from '@svarness/app/services';
import { getRenderer } from 'opentui-svelte';
import type { MouseEvent } from 'opentui-svelte/core';
import { onDestroy } from 'svelte';
import {
	on_text_click,
	pointer_targets,
} from '../primitives/text-click.ts';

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

	let cell: Pick<MouseEvent, 'x' | 'y' | 'target'> | undefined;
	let pointing = false;

	function update_pointer() {
		const clickable =
			cell !== undefined &&
			((cell.target !== null && pointer_targets.has(cell.target)) ||
				renderer.getLinkIdAt(cell.x, cell.y) !== 0);

		if (clickable === pointing) return;

		pointing = clickable;
		renderer.setMousePointer(clickable ? 'pointer' : 'default');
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
		const { type, x, y, target } = event;
		cell =
			type === 'out' || type === 'drag'
				? undefined
				: { x, y, target };
		update_pointer();
		click(event);
	};
}
