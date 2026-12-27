export function parse(
	text: string,
): { type: string; text: string }[] {
	return text
		.split('\n\n')
		.map((block) => ({ type: 'paragraph', text: block }));
}
