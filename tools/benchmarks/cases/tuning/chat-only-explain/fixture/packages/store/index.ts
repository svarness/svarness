const pages = new Map<string, string>();

export function save_page(name: string, html: string): void {
	pages.set(name, html);
}

export function load_page(name: string): string | undefined {
	return pages.get(name);
}
