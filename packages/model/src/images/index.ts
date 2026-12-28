import type {
	Context,
	ImageContent,
	JsonObject,
	Message,
	TextContent,
} from '@svarness/ai';
import { Worker } from 'node:worker_threads';
import * as v from 'valibot';
import { fit_image } from './resize.ts';

export const blocked_note = '[Image not sent: images are blocked.]';

export const too_big_note =
	'[Image not sent: it could not be resized small enough.]';

type Part = TextContent | ImageContent;

const note = (text: string): TextContent => ({ type: 'text', text });

// A provider reference has no local pixels to resize. Inline images use
// the same conversion and cache as composer and tool images.
function map_attachment(
	part: JsonObject,
	change: (image: ImageContent) => Part,
	block: boolean,
) {
	if (part.type !== 'input_image') return part;

	if (block) return { type: 'input_text', text: blocked_note };
	const url = part.image_url;

	if (!v.is(v.string(), url)) return part;
	const header = /^data:([^;,]+);base64,/i.exec(url);

	if (!header) return part;

	const image = change({
		type: 'image',
		mimeType: header[1],
		data: url.slice(header[0].length),
	});

	return image.type === 'text'
		? { type: 'input_text', text: image.text }
		: {
				...part,
				image_url: 'data:' + image.mimeType + ';base64,' + image.data,
			};
}

function map_images(
	context: Context,
	change: (image: ImageContent) => Part,
	block = false,
): Context {
	const each = (parts: Part[]) =>
		parts.map((c) => (c.type === 'image' ? change(c) : c));

	return {
		...context,
		messages: context.messages.map((m): Message => {
			if (m.role === 'toolResult')
				return { ...m, content: each(m.content) };

			if (m.role !== 'user') return m;

			const content = Array.isArray(m.content)
				? each(m.content)
				: m.content;

			if (!m.attachment) return { ...m, content };
			const part = map_attachment(m.attachment(), change, block);

			return { ...m, content, attachment: () => part };
		}),
	};
}

export const without_images = (context: Context): Context =>
	map_images(context, () => note(blocked_note), true);

export type ResizeCache = Map<string, Part>;

const image_key = (image: ImageContent) =>
	`${image.mimeType}:${image.data}`;

async function resize_in_worker(image: ImageContent) {
	const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';

	const url = new URL(
		`./resize-worker.${extension}`,
		import.meta.url,
	);

	const worker = new Worker(url, { workerData: image, execArgv: [] });

	try {
		return await new Promise<ImageContent | null>(
			(resolve, reject) => {
				worker.on('message', (reply) => {
					if ('resized' in reply) resolve(reply.resized);
				});
				worker.once('error', reject);
				worker.once('exit', () =>
					reject(new Error('No resize result.')),
				);
			},
		);
	} finally {
		await worker.terminate();
	}
}

async function resized(image: ImageContent): Promise<Part> {
	const result = await resize_in_worker(image).catch(() =>
		fit_image(image),
	);

	return result ?? note(too_big_note);
}

export async function with_resized_images(
	context: Context,
	cache: ResizeCache,
): Promise<Context> {
	const todo = new Map<string, ImageContent>();

	map_images(context, (image) => {
		if (!cache.has(image_key(image)))
			todo.set(image_key(image), image);

		return image;
	});

	await Promise.all(
		[...todo].map(async ([key, image]) => {
			cache.set(key, await resized(image));
		}),
	);

	return map_images(
		context,
		(image) => cache.get(image_key(image)) ?? image,
	);
}
