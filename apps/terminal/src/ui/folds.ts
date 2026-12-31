import { reply_items, type TranscriptFold } from '@svarness/core';
import type {
	DirectiveName,
	InternalDirectiveName,
} from '@svarness/directives';
import { createContext } from 'svelte';

type Item = TranscriptFold & {
	/** The line beside what it opens. Default: the marker's colour. */
	line?: 'border' | 'none';
};

/** Items that are not reply components. */
type OtherItem =
	| 'code'
	| 'table'
	| 'report'
	| 'prompt'
	| 'sent_commands'
	| 'team_message'
	| 'compaction'
	| 'notice'
	| 'notice_section'
	| 'view_section';

/** How each thing in the transcript folds and sits with the rest. */
export const items: Record<DirectiveName | OtherItem, Item> = {
	status: { fold: 'never' },
	key: { fold: 'never' },
	file: { fold: 'never' },
	callout: { fold: 'never' },
	chart: { fold: 'never' },
	tree: { fold: 'never' },
	progress: { fold: 'never' },
	usage: { fold: 'never' },
	...(reply_items satisfies Record<InternalDirectiveName, Item>),
	report: {
		fold: 'closed',
		all: true,
		compact_only: true,
		activity: true,
	},
	details: { fold: 'closed' },
	code: { fold: 'open', line: 'border' },
	table: { fold: 'open', line: 'border' },
	// The rest of a message continues inside its own frame.
	prompt: { fold: 'closed', all: true, line: 'none' },
	sent_commands: { fold: 'closed', all: true },
	team_message: { fold: 'closed', all: true },
	compaction: { fold: 'closed', all: true },
	notice: { fold: 'closed' },
	notice_section: { fold: 'closed' },
	view_section: { fold: 'closed', line: 'none' },
};

export type FoldItem = keyof typeof items;

const activity = new Set<string>(
	Object.entries(items).flatMap(([name, item]) =>
		item.activity ? [name] : [],
	),
);

export const is_activity = (name: string) => activity.has(name);

/** Code blocks and tables longer than this fold. */
export const foldable_rows = 20;

export type FoldState = {
	/** Ctrl+T: undefined until it is first pressed. */
	all(): boolean | undefined;
	compact(): boolean;
};

const [read_state, set_fold_state, has_state] =
	createContext<FoldState>();

export { set_fold_state };

export const fold_state = () =>
	has_state() ? read_state() : undefined;

export function fold_rule(
	item: FoldItem,
	state: FoldState | undefined,
	open?: boolean,
) {
	const { fold, compact_only, all: follows } = items[item];

	if (fold === 'never') return { open: false, foldable: false };

	if (fold === 'own') return { open: !!open, foldable: true };
	const all = follows && state?.all();

	return {
		all,
		open: all ?? open ?? fold === 'open',
		foldable:
			!compact_only ||
			!state ||
			state.compact() ||
			(compact_only === 'unless_open' && open === true),
	};
}
