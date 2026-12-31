import { chrome_copy, product } from '#lib/messaging.ts';
import { card_height, card_width, type Card } from '#lib/og/cards.ts';
import { xml_text } from '#lib/server/machine-files.ts';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { markup_colors, themes } from '@svarness/presentation';
import regular_font from './fonts/jetbrains-mono-400.ttf?inline';
import bold_font from './fonts/jetbrains-mono-800.ttf?inline';

const decode_data_url = (data_url: string) =>
	Uint8Array.from(
		atob(data_url.slice(data_url.indexOf(',') + 1)),
		(character) => character.charCodeAt(0),
	);

const font_options = {
	font: {
		fontBuffers: [regular_font, bold_font].map(decode_data_url),
		defaultFontFamily: 'JetBrains Mono',
	},
};

let wasm_ready: Promise<void> | undefined;

async function initialize_wasm() {
	wasm_ready ??= (async () => {
		const { default: data_url } =
			await import('@resvg/resvg-wasm/index_bg.wasm?url&inline');

		await initWasm(decode_data_url(data_url));
	})();
	await wasm_ready;
}

function neon_afterglow() {
	const found = themes.find(({ name }) => name === 'Neon Afterglow');

	if (!found)
		throw new Error(
			'No Neon Afterglow theme in @svarness/presentation',
		);

	return found;
}

const theme = neon_afterglow();

const pink = theme.accent;
const cyan = markup_colors(theme).link;
const lime = theme.success;

const text_width = card_width - 160;

const mono_advance = 0.6;

type TextStyle = {
	readonly size: number;
	readonly letter_spacing?: number;
};

function measure(text: string, style: TextStyle) {
	if (!text.length) return 0;

	return (
		text.length * style.size * mono_advance +
		(text.length - 1) * (style.letter_spacing ?? 0)
	);
}

export function wrap_text(text: string, style: TextStyle) {
	const lines: string[] = [];
	let line = '';

	for (const word of text.split(/\s+/)) {
		const candidate = line ? `${line} ${word}` : word;

		if (line && measure(candidate, style) > text_width) {
			lines.push(line);
			line = word;
		} else {
			line = candidate;
		}
	}

	if (line) lines.push(line);

	return lines;
}

export const clamp_lines = (
	lines: readonly string[],
	count: number,
) =>
	lines.length <= count
		? [...lines]
		: [
				...lines.slice(0, count - 1),
				`${lines[count - 1]?.replace(/[\s.,;:]+$/, '') ?? ''}…`,
			];

const icon = `<g transform="translate(80 64)">
	<rect width="72" height="72" rx="14" fill="${theme.surface}" stroke="${theme.border}" stroke-width="2"/>
	<text x="36" y="49" text-anchor="middle" font-size="30" font-weight="800" letter-spacing="-1.5"><tspan fill="${cyan}">›</tspan><tspan fill="${pink}">s</tspan><tspan fill="${lime}">_</tspan></text>
</g>`;

const glow = `<filter id="glow" x="-20%" y="-50%" width="140%" height="200%">
	<feGaussianBlur stdDeviation="6" result="blur"/>
	<feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
</filter>`;

export function card_svg(card: Card) {
	const long_title =
		wrap_text(card.title, { size: 64, letter_spacing: -2 }).length >
		2;

	const title = long_title
		? { size: 52, letter_spacing: -2, step: 64 }
		: { size: 64, letter_spacing: -2, step: 78 };

	const title_lines = clamp_lines(wrap_text(card.title, title), 3);
	const description_top = 300 + title_lines.length * title.step;

	const room = Math.max(
		1,
		Math.floor((500 - description_top) / 40) + 1,
	);

	const description_lines = clamp_lines(
		wrap_text(card.description, { size: 26 }),
		Math.min(room, 3),
	);

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${card_width}" height="${card_height}">
	<defs>${glow}</defs>
	<rect width="${card_width}" height="${card_height}" fill="${theme.background}"/>
	${icon}
	<text x="176" y="114" font-size="44" font-weight="800" letter-spacing="-2"><tspan fill="${pink}" filter="url(#glow)">sv</tspan><tspan fill="${theme.text}">arness</tspan></text>
	<text x="80" y="220" font-size="24" fill="${cyan}">${xml_text(card.category)}</text>
	${title_lines.map((line, index) => `<text x="78" y="${(long_title ? 290 : 300) + index * title.step}" font-size="${title.size}" font-weight="800" letter-spacing="-2" fill="${theme.text}">${xml_text(line)}</text>`).join('')}
	${description_lines.map((line, index) => `<text x="80" y="${description_top + index * 40}" font-size="26" fill="${theme.muted}">${xml_text(line)}</text>`).join('')}
	<path d="M80 540H${card_width - 80}" stroke="${theme.border}" stroke-opacity="0.5" stroke-width="2"/>
	<text x="80" y="586" font-size="24"><tspan fill="${cyan}">$ </tspan><tspan fill="${theme.text}">${xml_text(product.install)}</tspan></text>
	<text x="${card_width - 80}" y="586" text-anchor="end" font-size="24" fill="${theme.muted}">${xml_text(chrome_copy.card.domain)}</text>
</svg>`;
}

export async function render_card(
	card: Card,
): Promise<Uint8Array<ArrayBuffer>> {
	await initialize_wasm();

	const renderer = new Resvg(card_svg(card), font_options);

	try {
		const image = renderer.render();

		try {
			return new Uint8Array(image.asPng());
		} finally {
			image.free();
		}
	} finally {
		renderer.free();
	}
}
