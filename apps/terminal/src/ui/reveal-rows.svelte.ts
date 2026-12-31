import { onMount } from 'svelte';
import { Tween } from 'svelte/motion';
import { ui_preferences } from './context.ts';

export const full_duration_rows = 10;

const row_duration = (rows: number) =>
	Math.min(full_duration_rows, rows) * 20;

export function opening_rows(
	eligible: () => boolean,
	total: () => number,
) {
	const { reduced_motion } = ui_preferences();

	const animate = $derived(eligible() && !reduced_motion());

	let opening = $state.raw<Tween<number>>();

	onMount(() => {
		if (!animate || total() < 2) return;
		let target = $state(1);

		const count = Tween.of(() => target, {
			get duration() {
				return animate ? row_duration(target - 1) : 0;
			},
		});

		opening = count;
		target = total();

		return () => void count.set(target, { duration: 0 });
	});

	return () =>
		animate && opening && opening.current < opening.target
			? Math.round(opening.current)
			: total();
}

type Detail = { key: string; size: number };

// Move inline detail between keyed rows without snapping the old row shut.
export function reveal_selection(
	selected: () => string | undefined,
	height: () => number,
) {
	const { reduced_motion } = ui_preferences();

	const target = $derived.by(() => {
		const key = selected();
		const size = height();

		return key && size ? [{ key, size }] : [];
	});

	const steps = (from: Detail[], to: Detail[]) =>
		Math.max(1, ...from.map((row) => row.size), to[0]?.size ?? 0);

	const duration = (from: Detail[], to: Detail[]) =>
		row_duration(steps(from, to));

	const rows = Tween.of(() => target, {
		get duration() {
			return reduced_motion() ? 0 : duration;
		},
		interpolate(from, to) {
			const next = to[0];
			const count = steps(from, to);
			const leaving = from.filter((row) => row.key !== next?.key);

			const start =
				from.find((row) => row.key === next?.key)?.size ?? 0;

			return (t) => {
				// Advance both heights on the same whole-row ticks to avoid a one-line bounce.
				const progress = Math.round(t * count) / count;

				const visible = leaving.map(({ key, size }) => ({
					key,
					size: Math.round(size * (1 - progress)),
				}));

				if (next)
					visible.push({
						key: next.key,
						size: Math.round(start + (next.size - start) * progress),
					});

				return visible.filter((row) => row.size);
			};
		},
	});

	return (key: string) =>
		Math.max(
			!rows.current.length && target[0]?.key === key ? 1 : 0,
			rows.current.find((row) => row.key === key)?.size ?? 0,
		);
}

export function reveal_rows(
	open: () => boolean,
	total: () => number,
) {
	const { reduced_motion } = ui_preferences();
	let progress = $state.raw<Tween<number>>();

	onMount(() => {
		const duration = (from: number, to: number) =>
			from === to ? 0 : row_duration(total()) * Math.abs(to - from);

		const tween = Tween.of(() => Number(open()), {
			get duration() {
				return reduced_motion() ? 0 : duration;
			},
		});

		progress = tween;

		return () => void tween.set(tween.target, { duration: 0 });
	});

	return () => {
		const fraction = progress?.current ?? Number(open());

		if (!fraction && !open()) return 0;
		const size = total();
		const rows = Math.round(fraction * size);

		if (open()) return Math.max(1, rows);

		return Math.max(0, Math.min(size - 1, rows));
	};
}
