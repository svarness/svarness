import { mount } from 'svelte';
import * as v from 'valibot';
import App from './app.svelte';
import { read_events } from './events.ts';

const token = new URLSearchParams(location.hash.slice(1)).get(
	'token',
);

if (location.hash)
	history.replaceState(null, '', location.pathname + location.search);

async function follow_theme(key: string) {
	const controller = new AbortController();
	window.addEventListener('pagehide', () => controller.abort(), {
		once: true,
	});
	const { signal } = controller;

	const response = await fetch('/theme', {
		headers: { Authorization: 'Bearer ' + key },
		signal,
	});

	if (!response.ok || !response.body) return;
	const variables = v.record(v.string(), v.string());
	await read_events(response.body, signal, (data) => {
		for (const [name, value] of Object.entries(
			v.parse(variables, JSON.parse(data)),
		))
			document.documentElement.style.setProperty(name, value);
	});
}

if (token) void follow_theme(token).catch(() => {});

mount(App, {
	target: document.getElementById('app')!,
	props: { token },
});
