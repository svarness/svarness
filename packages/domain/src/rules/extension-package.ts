const registry_spec =
	/^npm:((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@(.+))?$/;

export function match_registry_spec(text: string) {
	const match = text.match(registry_spec);

	if (!match || match[1].length > 214) return;

	return { name: match[1], version: match[2] };
}

export function extension_display_name(
	name: string,
	display_name?: string,
) {
	if (display_name?.trim()) return display_name.trim();

	return (
		name
			.slice(name.lastIndexOf('/') + 1)
			.split(/[-_]+/)
			.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
			.join(' ')
			.trim() || name
	);
}
