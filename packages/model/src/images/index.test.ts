import { PhotonImage } from '@silvia-odwyer/photon-node';
import type { Context, ImageContent } from '@svarness/ai';
import { resize_base64_bytes } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import {
	blocked_note,
	too_big_note,
	with_resized_images,
	without_images,
} from './index.ts';

function solid(width: number, height: number, format = 'png') {
	const image = new PhotonImage(
		new Uint8Array(width * height * 4),
		width,
		height,
	);

	try {
		if (format === 'jpeg') return image.get_bytes_jpeg(80);

		if (format === 'webp') return image.get_bytes_webp();

		return image.get_bytes();
	} finally {
		image.free();
	}
}

const attachment = (
	format: string,
	bytes: Uint8Array,
): ImageContent => ({
	type: 'image',
	data: Buffer.from(bytes).toString('base64'),
	mimeType: `image/${format}`,
});

const context = (...images: ImageContent[]): Context => ({
	messages: [
		{
			role: 'user',
			content: [{ type: 'text', text: 'look' }, ...images],
			timestamp: 0,
		},
		{ role: 'user', content: 'plain', timestamp: 0 },
	],
});

function first_image({ messages }: Context): ImageContent {
	const [message] = messages;

	if (message.role !== 'user' || !Array.isArray(message.content))
		throw new Error('Expected parts.');

	const part = message.content.find((c) => c.type === 'image');

	if (!part) throw new Error('Expected an image.');

	return part;
}

function dimensions({ data }: ImageContent) {
	const decoded = PhotonImage.new_from_byteslice(
		Buffer.from(data, 'base64'),
	);

	try {
		return [decoded.get_width(), decoded.get_height()];
	} finally {
		decoded.free();
	}
}

test('without_images replaces each image with a note and keeps the text', () => {
	const image = {
		type: 'image',
		data: 'A',
		mimeType: 'image/png',
	} as const;

	const out = without_images(context(image, image));

	expect(out.messages[0].content).toEqual([
		{ type: 'text', text: 'look' },
		{ type: 'text', text: blocked_note },
		{ type: 'text', text: blocked_note },
	]);
	expect(out.messages[1].content).toBe('plain');
});

test('fits a large PNG once and keeps the original in the conversation', async () => {
	const original = context(attachment('png', solid(3000, 1000)));
	const cache = new Map();

	const part = first_image(
		await with_resized_images(original, cache),
	);

	expect(part.mimeType).toBe('image/png');
	expect(dimensions(part)).toEqual([2000, 667]);
	expect(dimensions(first_image(original))).toEqual([3000, 1000]);
	expect(
		first_image(await with_resized_images(original, cache)),
	).toBe(part);
	expect(cache.size).toBe(1);
});

test('preserves the bytes and MIME types of small images', async () => {
	const gif = Buffer.from(
		'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
		'base64',
	);

	const images = ['png', 'jpeg', 'webp'].map((format) =>
		attachment(format, solid(40, 30, format)),
	);

	const original = context(...images, attachment('gif', gif));

	expect(await with_resized_images(original, new Map())).toEqual(
		original,
	);
});

test.each([resize_base64_bytes, resize_base64_bytes + 4])(
	're-encodes a small image with %i bytes of base64 data',
	async (size) => {
		const bytes = Buffer.alloc((size * 3) / 4);

		bytes.set(solid(10, 10));

		const original = attachment('png', bytes);

		const part = first_image(
			await with_resized_images(context(original), new Map()),
		);

		expect(part.data.length).toBeLessThan(resize_base64_bytes);
		expect(dimensions(part)).toEqual([10, 10]);
	},
);

test.each(['jpeg', 'webp'])(
	'honours EXIF orientation when resizing %s',
	async (format) => {
		const bytes = solid(3000, 30, format);

		const tiff = Buffer.from(
			'49492a0008000000010012010300010000000600000000000000',
			'hex',
		);

		const photo =
			format === 'jpeg'
				? Buffer.concat([
						bytes.slice(0, 2),
						Buffer.from('ffe10022457869660000', 'hex'),
						tiff,
						bytes.slice(2),
					])
				: Buffer.concat([
						bytes,
						Buffer.from('455849461a000000', 'hex'),
						tiff,
					]);

		if (format === 'webp') photo.writeUInt32LE(photo.length - 8, 4);

		const original = context(attachment(format, photo));

		const part = first_image(
			await with_resized_images(original, new Map()),
		);

		expect(part.mimeType).toBe('image/jpeg');
		expect(dimensions(part)).toEqual([20, 2000]);
	},
);

test('replaces an unreadable attachment and matching tool image with the same cached note', async () => {
	const invalid = attachment('png', Buffer.from('not an image'));
	const original = context(invalid);

	original.messages.push({
		role: 'toolResult',
		toolCallId: '1',
		toolName: 'read',
		content: [invalid],
		isError: false,
		timestamp: 0,
	});

	const cache = new Map();
	const { messages } = await with_resized_images(original, cache);
	const note = { type: 'text', text: too_big_note };

	expect(messages[0].content).toEqual([
		{ type: 'text', text: 'look' },
		note,
	]);
	expect(messages[2].content).toEqual([note]);
	expect(cache.size).toBe(1);
});
