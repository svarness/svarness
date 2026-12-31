import type { ImageAttachment } from '../image.js';
import type { palette_colors } from '../theme.js';
import type {
	ExtensionComposer,
	ExtensionContext,
	ExtensionJson,
	ExtensionKeyEvent,
	ExtensionPrompt,
} from './index.js';

export type { ImageAttachment } from '../image.js';

/** A saved create_view result. Only the validated JSON view tree travels. */
export type ViewRecord = {
	name: string;
	data: ExtensionJson;
	error?: string;
};

/** Ordered reply content that can be rendered directly as view children. */
export type ExtensionReplyPart =
	| { type: 'markdown'; content: string }
	| ({ type: 'view' } & ViewRecord);

export type ExtensionMessage = {
	role: 'user' | 'assistant';
	text: string;
	/** Present for structured assistant messages containing views. Use instead of text. */
	parts?: readonly ExtensionReplyPart[];
};

/** Live controls shared by mount, render and on_key for one view. */
export type ViewContext = {
	/** Columns available inside the frame, updated on resize. */
	readonly width: number;
	/** Rows available inside the frame, updated on resize. */
	readonly height: number;
	/** Aborts when the view closes. Pass to work that should stop with the view. */
	readonly signal: AbortSignal;
	/** ID of the focused control, or undefined when there are no controls. */
	readonly focused: string | undefined;
	/** The focused composer in this view, never the underlying chat draft. */
	readonly composer?: ExtensionComposer;
	/** Render again after an external update, such as a timer or subscription. */
	refresh: () => void;
	/** Focus a section header, button, editor or scroll area by ID. Call in mount to set initial focus. */
	focus: (id: string) => void;
	/** Open a prompt above this view. Esc cancels only the prompt and restores view focus. */
	panel?: ExtensionContext['ui']['panel'];
	/** Close this view. For ui.view, also resolve the caller's promise. */
	close: () => void;
};

/** A full-screen or side view. Keep application state in the extension. */
export type ExtensionView = {
	/** Set false to use the available area without a border, title or Esc hint. */
	frame?: boolean;
	/** Shown in the frame alongside the Esc hint. */
	title: string;
	/** Temporary terminal tab label for full-screen views, read on refresh. A getter can follow the selected item. */
	readonly tab_title?: string;
	/** Return the current tree synchronously. Called after mount, on resize, on refresh and after handled actions. */
	render(context: ViewContext): ViewNode;
	/** Called once when shown, not while queued. Return a function to unsubscribe on unmount. */
	mount?(context: ViewContext): void | (() => void);
	/**
	 * Return true synchronously to consume the key and redraw. Otherwise
	 * Tab and Shift+Tab cycle focus, Esc closes, and controls handle input.
	 * Check key.kind to distinguish a press from repeats and releases.
	 */
	on_key?(
		key: ExtensionKeyEvent,
		context: ViewContext,
	): boolean | void;
};

export type ViewEdge = 'left' | 'right' | 'top' | 'bottom';

type Size = number | `${number}%`;

type Tone = (typeof palette_colors)[number];

/** The view redraws after the action starts and again when a returned promise resolves. */
export type ViewAction = () => void | Promise<void>;

type Edit = (value: string) => void | Promise<void>;

/** Replace [start, end) with the chosen option's id. Offsets are UTF-16 indices. */
export type ViewCompletions = {
	title: string;
	start: number;
	/** Defaults to the caret. */
	end?: number;
	options: Extract<ExtensionPrompt, { kind: 'pick' }>['options'];
	/** Called before on_input, including when choosing leaves the text unchanged. */
	on_complete?(option_id: string): void;
};

/** A multiline editor with no chat, shell or command dispatch. */
export type ViewComposer = {
	type: 'composer';
	/** Highlight the whole draft as source code instead of Markdown. */
	language?: string;
	title?: string;
	tone?: Tone;
	placeholder?: string;
	/** Omit for a local draft, or update this from on_input. */
	value?: string;
	on_input?: Edit;
	/** Oldest first. Up and Down recall only these entries. */
	history?: readonly string[];
	/** Before on_input: index in history, or undefined when restoring the draft. */
	on_recall?(index: number | undefined): void;
	/** Return matches at the caret, or undefined to fall back to file completion. */
	get_completions?(
		text: string,
		caret: number,
	): ViewCompletions | undefined;
	/** Offer workspace paths after @. */
	files?: boolean;
	/** Resolve local image paths on submit. Images contain base64 data. */
	images?: boolean;
	/** Let extension key handlers (e.g. dictation) edit this field while focused. */
	extension_keys?: boolean;
	/** With ctrl+enter, plain Enter inserts a newline. */
	submit_key?: 'enter' | 'ctrl+enter';
	/** The extension decides what to do with the submission and when to clear the draft. */
	on_submit?(
		text: string,
		images: readonly ImageAttachment[],
	): void | Promise<void>;
};

/** A layout, content or control node. Rows lay children out horizontally; boxes and columns stack them. */
export type ViewNode = {
	/** Use a unique, stable ID to keep focus, edits and scrolling when siblings reorder. Defaults to position. */
	id?: string;
	/** Terminal columns or a percentage of the parent width. */
	width?: Size;
	/** Terminal rows or a percentage of the parent height. */
	height?: Size;
	/** Relative share of remaining space along the parent's layout direction. */
	grow?: number;
} & (
	| {
			type: 'box' | 'row' | 'column';
			/** Cells between children. */
			gap?: number;
			/** Cells between the edge and the content on each side. */
			padding?: number;
			/** Draw all edges with true, or specify the edges to draw. Off by default. */
			border?: boolean | readonly ViewEdge[];
			children: readonly ViewNode[];
	  }
	| {
			/** A focusable header and a vertically stacked, collapsible body. */
			type: 'section';
			label: string;
			/** Initial state renders immediately. Changes animate unless Reduce motion is on. */
			open: boolean;
			/** Update open when the header is clicked or activated with Enter or Space. */
			on_toggle(open: boolean): void | Promise<void>;
			/** Supply the body even when closed so it can animate out. */
			children: readonly ViewNode[];
	  }
	| {
			/** Vertical scrolling by mouse wheel or keyboard when focused. */
			type: 'scroll';
			/** Start at the bottom and follow new content until the user scrolls up. */
			follow?: boolean;
			children: readonly ViewNode[];
	  }
	| {
			type: 'text';
			/** Literal text, wrapped to the available width. */
			content: string;
			/** A colour from the active theme. Defaults to text. */
			tone?: Tone;
			bold?: boolean;
	  }
	| ExtensionReplyPart
	| {
			type: 'image';
			/** Workspace path, URL, or base64 image data (for example, an ImageAttachment). */
			source: string | Pick<ImageAttachment, 'data'>;
			/** Text shown when the image is unavailable or hidden. */
			alt: string;
	  }
	| {
			type: 'code';
			content: string;
			/** Language label used for syntax highlighting, for example 'ts'. */
			language?: string;
	  }
	| { type: 'divider' }
	| ViewComposer
	| {
			type: 'button';
			label: string;
			/** Highlight a choice independently of keyboard focus. */
			selected?: boolean;
			/** Called on click, or Enter or Space when focused. */
			on_press: ViewAction;
	  }
	| {
			type: 'input';
			/** Auto-growing editor with Enter to submit and Shift+Enter for a newline. */
			multiline?: boolean;
			/** Label in the multiline editor's border. */
			title?: string;
			/** Theme colour for the multiline editor's border, title and cursor. */
			tone?: Tone;
			placeholder?: string;
			/** Omit for a host-managed draft, or supply the text and update it in on_input. */
			value?: string;
			/** Receives the full text after a user edit. */
			on_input?: Edit;
			/** Receives the text on Enter. Set value to an empty string to clear it. */
			on_submit?: Edit;
	  }
);
