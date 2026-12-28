import { expect, test } from 'vite-plus/test';
import type { Attachment } from './attachments.ts';
import { DraftImages } from './draft-images.svelte.ts';

const chip = (n: number): Attachment => ({
	token: `[Image #${n}]`,
	path: `/x/${n}.png`,
	mime: 'image/png',
	data: 'AA==',
	name: `${n}.png`,
	bytes: 1,
});

test('chips are the attachments still named in the draft', () => {
	const images = new DraftImages();
	images.add([chip(1), chip(2)]);
	expect(images.chips('see [Image #2]').map((a) => a.token)).toEqual([
		'[Image #2]',
	]);
});

test('restoring history names omitted images and keeps the remaining chips on resend', () => {
	const images = new DraftImages();

	const draft = images.restore(
		[{ ...chip(1), data: '', omitted: true }, chip(2), chip(3)],
		'compare [Image #1] to [Image #2] and [Image #3]',
	);

	expect(draft).toBe(
		'compare [image omitted: 1.png] to [Image #1] and [Image #2]',
	);
	expect(images.chips(draft).map((a) => a.name)).toEqual([
		'2.png',
		'3.png',
	]);
	const sent = images.take(images.plain(draft));
	expect(sent.text).toBe(draft);
	expect(sent.images.map((a) => a.name)).toEqual(['2.png', '3.png']);
});

test('take spends the attachments and put_back returns them', () => {
	const images = new DraftImages();
	images.add([chip(1)]);
	const typed = images.plain('hello [Image #1]');
	const sent = images.take(typed);
	expect(sent.held).toHaveLength(1);
	expect(images.list).toEqual([]);
	images.put_back(sent.held);
	expect(images.list).toHaveLength(1);
});
