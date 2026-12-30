import type { AppServices } from '@svarness/app/services';
import {
	preview_line,
	preview_path,
} from '@svarness/app/transcript/link-href';
import { path_language } from '@svarness/presentation';
import { dirname } from 'node:path';
import type { Entry } from './review-files.ts';

export type Preview = (FilePreview | DiffReview) & {
	scroll_top?: number;
};

export class DiffReview {
	readonly title = 'Review diff';
	readonly entries: readonly Entry[];
	selected = $state(0);
	get entry() {
		return this.entries[this.selected];
	}
	rows = $derived(this.entry.rows());

	constructor(entries: readonly Entry[], selected = 0) {
		this.entries = entries;
		this.selected = selected;
	}

	tab(shift: boolean) {
		const count = this.entries.length;
		this.selected =
			(this.selected + (shift ? -1 : 1) + count) % count;
	}
}

export class FilePreview {
	readonly title = 'File preview';
	readonly line;
	readonly language;
	readonly file;
	source = $state(false);

	constructor(href: string, app: AppServices) {
		this.line = preview_line(href);
		this.source = this.line !== undefined;
		this.language = path_language(href.split(/[?#]/, 1)[0]);
		this.file = preview_path(href).then(async ({ file, label }) => ({
			label,
			directory: dirname(file),
			body: await app.read_file(file),
		}));
	}
}
