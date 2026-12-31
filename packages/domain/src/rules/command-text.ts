import { read_page_bytes, read_page_lines } from '../index.ts';

// Colour and cursor codes, and titles or links up to their terminator.
const escapes =
	// eslint-disable-next-line no-control-regex
	/\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-Z\\^-~])/g;

const newline = 10;

type CommandText = { text: string; cut_to?: number; full?: string };

/**
 * Command output for the model, as Pi sends it: without escape codes or
 * carriage returns, and only the end when it is long. `cut_to` is the
 * number of lines kept. When cut, full holds the cleaned runner output.
 */
export function command_text(output: string): CommandText {
	const text = output.replace(escapes, '').replaceAll('\r', '');
	const bytes = new TextEncoder().encode(text);
	const floor = Math.max(0, bytes.length - read_page_bytes);
	// A final newline ends the last line; it does not start another.
	let at = bytes.length - (bytes.at(-1) === newline ? 1 : 0);
	let start = at;
	let lines = 0;

	while (start > floor && lines < read_page_lines) {
		const before = at > 0 ? bytes.lastIndexOf(newline, at - 1) : -1;

		if (before + 1 < floor) break;
		start = before + 1;
		at = before;
		lines++;
	}

	if (!start || !bytes.length) return { text };

	// One line over the limit: keep its end, from a whole character.
	if (!lines) {
		start = floor;
		lines = 1;

		while ((bytes[start] & 0xc0) === 0x80) start++;
	}

	return {
		text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(
			bytes.subarray(start),
		),
		cut_to: lines,
		full: text,
	};
}
