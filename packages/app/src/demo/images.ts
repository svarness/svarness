import { chip_label } from '@svarness/core';
import type { ImageAttachment } from '@svarness/domain';
import {
	format_size,
	image_dimensions,
} from '../composer/attachments.ts';
import type { Step } from './step.ts';

export const sample_image = {
	path: 'images/sample.png',
	data: Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
		'base64',
	),
};

export function describe_images(images: readonly ImageAttachment[]) {
	return (
		images
			.map((image, i) => {
				const label = chip_label(i, `\`${image.name}\``);

				if (image.omitted) return `${label} was not kept.`;

				const size = image_dimensions(
					Buffer.from(image.data, 'base64'),
				);

				return (
					`${label}: ${image.mime}, ${format_size(image.bytes)}` +
					(size ? `, ${size.width} x ${size.height} pixels.` : '.')
				);
			})
			.join('\n\n') +
		'\n\nThe scripted model cannot see pictures, only read their headers.'
	);
}

export const images: Step = async ({ say, head, next }) => {
	await head();
	await say(
		[
			'Messages can carry images. Drag a file into the terminal, type its path or right-click to paste the path from the clipboard. I made one for you: `images/sample.png`, inside the workspace.',
			'',
			'- The path turns into a chip such as `[Image #1]`, listed above the composer with its name and size. Backspace right after a chip removes it.',
			'- A file must be a `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` with a matching image header.',
			'- Enter sends the chip with your message. A live model that takes images sees the picture; this scripted one cannot, so it only reads the header and answers with the type, size and dimensions.',
			'',
			'Try: type `what is in images/sample.png`, wait for the chip, then press Enter. Then `/rewind` to that message: the image comes back as a chip in the composer.',
			'',
			next(),
		].join('\n'),
	);
};
