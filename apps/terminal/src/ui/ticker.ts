import { createSubscriber } from 'svelte/reactivity';

export function ticker(ms: number) {
	let tick = 0;

	const subscribe = createSubscriber((update) => {
		const timer = setInterval(() => {
			tick++;
			update();
		}, ms);

		timer.unref?.();

		return () => clearInterval(timer);
	});

	return () => {
		subscribe();

		return tick;
	};
}
