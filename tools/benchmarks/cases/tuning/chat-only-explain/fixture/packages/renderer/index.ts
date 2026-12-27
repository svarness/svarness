export function render(blocks: { text: string }[]): string {
	return blocks.map((block) => `<p>${block.text}</p>`).join('\n');
}
