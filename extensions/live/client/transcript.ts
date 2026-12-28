type Fragment = { start: number; end: number; text: string };
type Speaker = 'You' | 'GPT-Live';
export type Caption = { speaker: Speaker; parts: Fragment[] };

// Both speakers can keep talking through an interruption. Group by
// pauses on the session clock, not the order packets reached us.
export function append_speech(
	lines: Caption[],
	speaker: Speaker,
	event: Record<string, unknown>,
) {
	if (typeof event.delta !== 'string' || !event.delta) return;
	const start = Number(event.start_ms) || 0;
	const end = Number(event.end_ms) || start;
	const part = { start, end, text: event.delta };
	const pause = 1500;
	const line = lines.findLast(
		(row) =>
			row.speaker === speaker &&
			row.parts[0].start <= end + pause &&
			row.parts.at(-1)!.end + pause >= start,
	);
	if (line) {
		const index = line.parts.findIndex((p) => p.start > start);
		if (index < 0) return void line.parts.push(part);
		line.parts.splice(index, 0, part);
	} else {
		lines.push({ speaker, parts: [part] });
	}
	lines.sort((a, b) => a.parts[0].start - b.parts[0].start);
}
