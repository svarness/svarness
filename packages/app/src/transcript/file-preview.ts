import type { WorkspaceTools } from '@svarness/domain';
import { image_mime } from '@svarness/domain';
import type { AppServices } from '../services.ts';

export function file_previews(
	tools: Pick<WorkspaceTools, 'read' | 'read_image' | 'read_text'>,
	until_closed: (request?: AbortSignal) => AbortSignal = (request) =>
		request ?? new AbortController().signal,
): Pick<AppServices, 'read_file' | 'read_image_preview'> {
	const read_text = tools.read_text ?? tools.read;

	async function image_candidate(path: string, signal: AbortSignal) {
		const image = await tools.read_image?.(path, signal, image_mime);

		if (image || !/\.svg$/i.test(path)) return { image };

		const text = await read_text(path, signal);

		if (!/<svg[\s/>]/i.test(text)) return { text };

		return {
			image: {
				mime: 'image/svg+xml',
				data: Buffer.from(text).toString('base64'),
			},
		};
	}

	return {
		async read_file(path, request) {
			const signal = until_closed(request);

			const { image, text } = await image_candidate(path, signal);

			return image ?? text ?? read_text(path, signal);
		},
		async read_image_preview(path, request) {
			const { image } = await image_candidate(
				path,
				until_closed(request),
			);

			return image;
		},
	};
}
