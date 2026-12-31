import { expect, test } from 'vite-plus/test';
import { parse_doc } from './docs.ts';

test.each(['\n', '\r\n'])(
	'parses quoted fields and wrapped descriptions without changing the body (%j)',
	(newline) => {
		const body = ['', '# Heading', 'Body.', ''].join(newline);

		const source = [
			'---',
			"title: '@ mentions'",
			'description:',
			'  "Find files: search',
			'  from the composer."',
			'---',
			body,
		].join(newline);

		expect(parse_doc(source)).toEqual({
			title: '@ mentions',
			description: 'Find files: search from the composer.',
			body,
		});
	},
);

test.each(['', 'description:', 'description: "  "'])(
	'leaves a page unlisted with no usable description (%s)',
	(field) => {
		const source = `---\n${field}\ntitle: Notes\n---\ndescription: body`;

		expect(parse_doc(source).description).toBeUndefined();
	},
);

test.each(['# Notes\n---\nBody', '---\ntitle: Notes\nBody'])(
	'keeps the whole body without a complete header (%j)',
	(source) => {
		expect(parse_doc(source).body).toBe(source);
	},
);
