import { temp_folder } from '@svarness/domain/testing';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function image_files() {
	const dir = temp_folder('svarness-img-');

	function write(name: string, contents: Buffer | string = png()) {
		const file = join(dir, name);
		writeFileSync(file, contents);

		return file;
	}

	return { dir: dir, write };
}

// A decodable 16×16 PNG, red above blue. png() below builds only a header.
export function real_png() {
	return Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAdUlEQVR4Ae3AA6AkWZbG8f937o3IzKdyS2Oubdu2bdu2bdu2bWmMnpZKr54yMyLu+Xa3anqmhztr1a/6wa9t/u2o/PtQ+feh8u9D5d+Hyr8PlX8fKv8+6MGvbfNvR+Xfh8q/D5V/Hyr/PlT+faj8+1D59+EfAegmBPqzGmn4AAAAAElFTkSuQmCC',
		'base64',
	);
}

export function png(width = 3, height = 2, extra = 0) {
	const bytes = Buffer.alloc(33 + extra);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(
		bytes,
	);
	bytes.write('IHDR', 12);
	bytes.writeUInt32BE(width, 16);
	bytes.writeUInt32BE(height, 20);

	return bytes;
}
