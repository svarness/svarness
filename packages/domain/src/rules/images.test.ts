import { expect, test } from 'vite-plus/test';
import { image_mime } from './images.ts';

test.each([
	['\x89PNG\r\n\x1a\n', 'image/png'],
	['\xff\xd8\xff\xe0', 'image/jpeg'],
	['GIF87a', 'image/gif'],
	['GIF89a....', 'image/gif'],
	['RIFF\0\0\0\0WEBPVP8 ', 'image/webp'],
	['RIFF\0\0\0\0WAVE', undefined],
	['hello world', undefined],
])('magic bytes identify %j as %s', (header, mime) => {
	expect(image_mime(Buffer.from(header, 'latin1'))).toBe(mime);
});
