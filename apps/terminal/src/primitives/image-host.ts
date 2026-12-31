import type { AppServices } from '@svarness/app/services';
import { link_href } from '@svarness/app/transcript/link-href';
import type { ImageProps } from '@svarness/ui';
import { fileURLToPath } from 'node:url';
import { createContext } from 'svelte';

type ImageHost = {
	remote(): 'auto' | 'click' | 'off';
	read(
		path: string,
		signal: AbortSignal,
	): ReturnType<AppServices['read_image_preview']> | undefined;
};

export const [image_host, provide_image_host, has_image_host] =
	createContext<ImageHost>();

export function image_url(source: ImageProps['source']) {
	if (typeof source !== 'string') return;

	const url = URL.parse(
		source.startsWith('//') ? 'https:' + source : source,
	);

	if (url?.protocol === 'https:' || url?.protocol === 'http:')
		return url;
}

export async function image_bytes(
	source: ImageProps['source'],
	directory: string | undefined,
	remote: URL | undefined,
	host: ImageHost | undefined,
	signal: AbortSignal,
) {
	let bytes: Buffer;

	if (typeof source !== 'string')
		bytes = Buffer.from(source.data, 'base64');
	else if (remote || /^data:image\//i.test(source)) {
		const response = await fetch(remote ?? source, { signal });

		if (!response.ok) throw new Error(response.statusText);
		bytes = Buffer.from(await response.arrayBuffer());
	} else {
		const path = fileURLToPath(
			link_href(source, undefined, directory),
		);

		const image = await host?.read(path, signal);

		if (!image) throw new Error('Image unavailable');
		bytes = Buffer.from(image.data, 'base64');
	}

	signal.throwIfAborted();

	if (bytes.subarray(0, 128).toString().trimStart().startsWith('<')) {
		const { renderAsync } = await import('@resvg/resvg-js');

		return (await renderAsync(bytes, {}, signal)).asPng();
	}

	return bytes;
}
