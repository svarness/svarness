import type { PhotonImage } from '@silvia-odwyer/photon-node';
import type { ImageContent } from '@svarness/ai';
import {
	resize_base64_bytes as max_payload,
	resize_side_pixels as max_side,
} from '@svarness/domain';
import { orient_image } from './orientation.ts';

const encoded_size = (bytes: Uint8Array) =>
	4 * Math.ceil(bytes.length / 3);

function content(bytes: Uint8Array, mime: string): ImageContent {
	return {
		type: 'image',
		data: Buffer.from(bytes).toString('base64'),
		mimeType: mime,
	};
}

function encode_image(image: PhotonImage) {
	const png = image.get_bytes();
	const jpeg = image.get_bytes_jpeg(80);
	const png_size = encoded_size(png);
	const jpeg_size = encoded_size(jpeg);

	if (png_size <= jpeg_size && png_size < max_payload)
		return content(png, 'image/png');

	if (jpeg_size < max_payload) return content(jpeg, 'image/jpeg');

	for (const quality of [85, 70, 55, 40]) {
		const smaller = image.get_bytes_jpeg(quality);

		if (encoded_size(smaller) < max_payload)
			return content(smaller, 'image/jpeg');
	}
}

export async function fit_image(
	input: ImageContent,
): Promise<ImageContent | null> {
	let source: PhotonImage | undefined;

	try {
		const photon = await import('@silvia-odwyer/photon-node');
		const bytes = Buffer.from(input.data, 'base64');

		source = photon.PhotonImage.new_from_byteslice(bytes);

		if (
			source.get_width() <= max_side &&
			source.get_height() <= max_side &&
			encoded_size(bytes) < max_payload
		)
			return content(bytes, input.mimeType || 'image/png');

		const oriented = orient_image(photon, source, bytes);

		if (oriented !== source) source.free();
		source = oriented;

		let width = source.get_width();
		let height = source.get_height();

		if (width > max_side) {
			height = Math.round((height * max_side) / width);
			width = max_side;
		}

		if (height > max_side) {
			width = Math.round((width * max_side) / height);
			height = max_side;
		}

		while (width && height) {
			const scaled = photon.resize(
				source,
				width,
				height,
				photon.SamplingFilter.Lanczos3,
			);

			try {
				const result = encode_image(scaled);

				if (result) return result;
			} finally {
				scaled.free();
			}

			if (width === 1 && height === 1) break;
			width = Math.max(1, Math.floor(width * 0.75));
			height = Math.max(1, Math.floor(height * 0.75));
		}
	} catch {
		return null;
	} finally {
		source?.free();
	}

	return null;
}
