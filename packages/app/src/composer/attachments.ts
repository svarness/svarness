import {
	chip_at_end,
	chip_token,
	renumber_chips,
	replace_chips,
} from '@svarness/core';
import type { ImageAttachment } from '@svarness/domain';
import { size_text } from '@svarness/presentation';
import { expand_home, image_mime } from '@svarness/rules';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Attachment = ImageAttachment & {
	token: string;
	path: string;
};

export type PathMatch = {
	start: number;
	end: number;
	path: string;
	mime: string;
};

const extension_mime: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
};

const candidate_pattern =
	/'([^'\n]+)'|"([^"\n]+)"|((?:\\.|[^\s'"\\])+)/gu;

function expand(raw: string, cwd: string) {
	if (/^file:\/\//i.test(raw)) {
		try {
			return fileURLToPath(raw);
		} catch {
			return undefined;
		}
	}

	const path = expand_home(raw, homedir());

	return isAbsolute(path) ? path : resolve(cwd, path);
}

export function find_image_paths(
	text: string,
	cwd: string,
): PathMatch[] {
	const found: PathMatch[] = [];
	const pattern = new RegExp(candidate_pattern);

	for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
		const quoted = m[1] ?? m[2];
		const raw = quoted ?? m[3].replace(/\\(.)/gu, '$1');
		const ext = /\.([a-z]+)$/iu.exec(raw)?.[1].toLowerCase();
		const mime = ext && extension_mime[ext];
		const path = mime ? expand(raw, cwd) : undefined;

		if (!mime || !path) {
			if (quoted !== undefined) pattern.lastIndex = m.index + 1;
			continue;
		}

		found.push({
			start: m.index,
			end: m.index + m[0].length,
			path,
			mime,
		});
	}

	return found;
}

export async function load_image(
	path: string,
	mime: string,
): Promise<Omit<Attachment, 'token'> | undefined> {
	try {
		if (!(await stat(path)).isFile()) return undefined;
		const bytes = await readFile(path);

		if (image_mime(bytes) !== mime) return undefined;

		return {
			name: basename(path),
			path,
			mime,
			bytes: bytes.length,
			data: bytes.toString('base64'),
		};
	} catch {
		return undefined;
	}
}

export async function attach_images(
	text: string,
	cwd: string,
	first: number,
): Promise<{
	text: string;
	attachments: Attachment[];
}> {
	const attachments: Attachment[] = [];
	let out = '';
	let from = 0;

	for (const match of find_image_paths(text, cwd)) {
		const image = await load_image(match.path, match.mime);

		if (!image) continue;
		const token = chip_token(first + attachments.length);
		attachments.push({ ...image, token });
		out += text.slice(from, match.start) + token;
		from = match.end;
	}

	return { text: out + text.slice(from), attachments };
}

export function restore_attachments(
	text: string,
	images: readonly ImageAttachment[],
) {
	const attachments: Attachment[] = [];

	const labels = images.map((image) => {
		if (image.omitted) return `[image omitted: ${image.name}]`;
		const token = chip_token(attachments.length + 1);
		attachments.push({ ...image, token, path: '' });

		return token;
	});

	return { text: replace_chips(text, labels), attachments };
}

export function format_size(bytes: number) {
	return size_text(Math.max(1024, bytes));
}

export function chip_line(
	a: Pick<Attachment, 'token' | 'name' | 'bytes'>,
) {
	return `${a.token} ${a.name} • ${format_size(a.bytes)}`;
}

export function remove_chip_before(text: string, caret: number) {
	const before = text.slice(0, caret);
	const m = chip_at_end.exec(before);

	if (!m) return undefined;

	return {
		text: before.slice(0, m.index) + text.slice(caret),
		caret: m.index,
		token: m[0],
	};
}

export function finalize(
	text: string,
	attachments: readonly Attachment[],
): { text: string; images: ImageAttachment[] } {
	const { text: renumbered, kept } = renumber_chips(
		text,
		attachments,
	);

	return {
		text: renumbered,
		images: kept.map(({ name, mime, data, bytes }) => ({
			name,
			mime,
			data,
			bytes,
		})),
	};
}

export function image_dimensions(
	bytes: Uint8Array,
): { width: number; height: number } | undefined {
	const view = new DataView(
		bytes.buffer,
		bytes.byteOffset,
		bytes.byteLength,
	);

	const mime = image_mime(bytes);

	try {
		if (mime === 'image/png')
			return {
				width: view.getUint32(16),
				height: view.getUint32(20),
			};

		if (mime === 'image/gif')
			return {
				width: view.getUint16(6, true),
				height: view.getUint16(8, true),
			};

		if (mime === 'image/jpeg') {
			let i = 2;

			while (i + 9 < bytes.length) {
				if (bytes[i] !== 0xff) return undefined;
				const marker = bytes[i + 1];

				if (
					marker >= 0xc0 &&
					marker <= 0xcf &&
					![0xc4, 0xc8, 0xcc].includes(marker)
				)
					return {
						height: view.getUint16(i + 5),
						width: view.getUint16(i + 7),
					};
				i += 2 + view.getUint16(i + 2);
			}

			return undefined;
		}

		if (mime === 'image/webp') {
			const kind = String.fromCharCode(...bytes.subarray(12, 16));

			if (kind === 'VP8X')
				return {
					width: 1 + (view.getUint32(24, true) & 0xffffff),
					height: 1 + (view.getUint32(27, true) & 0xffffff),
				};

			if (kind === 'VP8 ')
				return {
					width: view.getUint16(26, true) & 0x3fff,
					height: view.getUint16(28, true) & 0x3fff,
				};

			if (kind === 'VP8L') {
				const bits = view.getUint32(21, true);

				return {
					width: (bits & 0x3fff) + 1,
					height: ((bits >> 14) & 0x3fff) + 1,
				};
			}
		}
	} catch {
		return undefined;
	}

	return undefined;
}
