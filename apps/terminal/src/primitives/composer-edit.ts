import {
	expand_pastes,
	read_pastes,
} from '@svarness/app/composer/pastes';
import {
	composer_lines,
	composer_list,
} from '@svarness/presentation';
import type {
	KeyEvent,
	TextareaRenderable,
} from 'opentui-svelte/core';
import { change, selection } from './composer-change.ts';
import { character_jump } from './composer-jump.ts';

const indent = '  ';

const pairs = new Map([
	['(', ')'],
	['[', ']'],
	['{', '}'],
	['"', '"'],
	["'", "'"],
]);

export function should_indent(input: TextareaRenderable) {
	if (input.hasSelection()) return true;

	const line = composer_lines(input.plainText)[
		input.logicalCursor.row
	];

	return (
		line.kind === 'code' ||
		/^[ \t]/.test(line.text) ||
		composer_list.test(line.text)
	);
}

function indent_lines(input: TextareaRenderable, outdent: boolean) {
	const { start, end } = selection(input);
	const lines = composer_lines(input.plainText);
	const changes = [];

	for (const line of lines) {
		if (line.start + line.text.length < start) continue;

		if (line.start >= end && line.start !== start) break;
		const remove = /^(?:\t| {1,2})/.exec(line.text)?.[0].length;

		if (!outdent) changes.push({ at: line.start, insert: indent });
		else if (remove)
			changes.push({ at: line.start, remove, insert: '' });
	}

	change(input, changes, true);
}

function newline(input: TextareaRenderable) {
	if (input.hasSelection()) {
		input.insertText('\n');

		return;
	}

	const { row } = input.logicalCursor;
	const lines = composer_lines(input.plainText);
	const line = lines[row];
	const caret = selection(input).start;
	const col = caret - line.start;
	const prefix = line.text.slice(0, col);
	const pad = /^[ \t]*/.exec(prefix)![0];
	let left = '\n' + pad;
	let right = '';

	if (
		line.kind === 'open' &&
		col === line.text.length &&
		!lines.slice(row + 1).some((part) => part.kind === 'close')
	) {
		right = '\n' + pad + line.marker;
	} else if (line.kind === 'code' && /[([{]$/.test(prefix)) {
		left += indent;

		if (pairs.get(prefix[col - 1]) === line.text[col])
			right = '\n' + pad;
	} else if (line.kind === 'text') {
		const item = composer_list.exec(prefix);

		if (item) {
			if (item[0].length === line.text.length) {
				input.deleteToLineStart();

				return;
			}

			const [, , marker, number, task] = item;
			left +=
				(number
					? String(Number(number) + 1) + marker.at(-1)
					: marker) + ' ';

			if (task) left += '[ ] ';
		}
	}

	input.insertText(left + right);

	if (right)
		input.cursorOffset = input.editBuffer.stringIndexToCellOffset(
			caret + left.length,
		);
}

function wrap(input: TextareaRenderable, open: string) {
	const { start, end } = selection(input);
	change(
		input,
		[
			{ at: start, insert: open },
			{ at: end, insert: pairs.get(open) ?? open },
		],
		false,
	);
}

function paired(input: TextareaRenderable, key: KeyEvent) {
	const char = key.sequence;
	const erase = key.name === 'backspace';

	if (!erase && !/^[()[\]{}'"`*_]$/.test(char)) return false;
	const close = pairs.get(char);

	if (input.hasSelection()) {
		if (erase || (!close && !'`*_'.includes(char))) return false;
		wrap(input, char);

		return true;
	}

	const at = input.cursorOffset;
	const { extmarks } = input;
	const type_id = extmarks.registerType('paired-closer');
	const next = input.getTextRange(at, at + 1);
	const prev = input.getTextRange(Math.max(0, at - 1), at);

	if (
		next &&
		(erase || char === next) &&
		extmarks.getAtOffset(at).some((mark) => mark.typeId === type_id)
	) {
		if (erase) {
			if (pairs.get(prev) !== next) return false;
			input.setSelection(at - 1, at + 1);
			input.deleteSelection();
		} else input.moveCursorRight();

		return true;
	}

	if (!close || prev === '\\' || (next && !/[\s)\]}.,;:]/.test(next)))
		return false;

	if (close === char && prev && !/[\s([{=:,]/.test(prev))
		return false;
	input.insertText(char + close);
	input.moveCursorLeft();
	extmarks.create({ typeId: type_id, start: at + 1, end: at + 2 });

	return true;
}

function kill(input: TextareaRenderable, name: string) {
	const { editBuffer, cursorOffset: at } = input;

	if (!input.hasSelection()) {
		if (name === 'k')
			input.setSelection(
				at,
				Math.max(at + 1, editBuffer.getEOL().offset),
			);
		else {
			const start =
				name === 'w'
					? editBuffer.getPrevWordBoundary().offset
					: editBuffer.getLineStartOffset(input.logicalCursor.row);

			const chip = input.extmarks
				.getAtOffset(start)
				.find((m) => m.virtual);

			input.setSelection(
				Math.max(0, Math.min(chip?.start ?? start, at - 1)),
				at,
			);
		}
	}

	const { start, end } = selection(input);

	const pastes = read_pastes(input)
		.filter((p) => p.start >= start && p.end <= end)
		.map((p) => ({
			...p,
			start: p.start - start,
			end: p.end - start,
		}));

	const text = expand_pastes(input.getSelectedText(), pastes);
	input.deleteSelection();

	return text;
}

// Every mounted field owns its own kill ring. Alt+Y may replace only the
// immediately preceding yank, not a pasted, edited or externally set draft.
function kill_ring() {
	const ring: string[] = [];
	let combine = false;
	let yank: { index: number; end: number } | undefined;

	return (input: TextareaRenderable, key: KeyEvent) => {
		const last = yank;
		const append = combine;
		combine = false;
		yank = undefined;
		const { name, ctrl, meta } = key;

		if (key.shift || ctrl === meta) return false;

		if (ctrl && ['k', 'u', 'w'].includes(name)) {
			const text = kill(input, name);

			if (text) {
				const previous = append ? (ring.pop() ?? '') : '';
				ring.push(name === 'k' ? previous + text : text + previous);
				combine = true;
			}

			return true;
		}

		if (name !== 'y' || !ring.length) return false;
		let index = ring.length - 1;

		if (meta) {
			if (!last || ring.length < 2 || input.hasSelection())
				return false;
			const end = selection(input).end;
			const start = end - ring[last.index].length;

			if (
				last.end !== end ||
				input.plainText.slice(start, end) !== ring[last.index]
			)
				return false;
			index = (last.index + ring.length - 1) % ring.length;
			change(
				input,
				[{ at: start, remove: end - start, insert: ring[index] }],
				false,
			);
		} else input.insertText(ring[index]);

		yank = { index, end: selection(input).end };

		return true;
	};
}

// Called by the focused textarea, after extension, picker and app shortcuts.
export function composer_edits() {
	const ring = kill_ring();
	const jump = character_jump();

	return (
		input: TextareaRenderable,
		key: KeyEvent,
		enter_newline: boolean,
	) => {
		if (key.defaultPrevented || key.super || key.hyper) return false;

		if (ring(input, key) || jump(input, key)) return true;
		const { name, ctrl, shift, meta } = key;

		if (meta || ctrl) {
			if (shift || (ctrl && meta)) return false;

			if (ctrl && name === 'z' && input.plainText)
				return input.undo();

			if (ctrl && name === 'j') newline(input);
			else if (!input.hasSelection()) return false;
			else if (ctrl && name === 'b') wrap(input, '*');
			else if (meta && name === 'i') wrap(input, '_');
			else if (meta && name === 'c') wrap(input, '`');
			else return false;

			return true;
		}

		// OpenTUI's line actions cross the newline when repeated at an edge.
		if (name === 'home' || name === 'end') {
			if (!shift && input.hasSelection()) return false;

			return name === 'home'
				? input.logicalCursor.col === 0
				: input.cursorOffset === input.editBuffer.getEOL().offset;
		}

		if (name === 'tab' && should_indent(input))
			indent_lines(input, shift);
		else if (
			name === 'linefeed' ||
			((shift || enter_newline) &&
				(name === 'return' || name === 'kpenter'))
		)
			newline(input);
		else return paired(input, key);

		return true;
	};
}
