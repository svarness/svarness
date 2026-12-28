import { mount } from 'svelte';
import App from './app.svelte';

const token = new URLSearchParams(location.hash.slice(1)).get(
	'token',
);

if (location.hash)
	history.replaceState(null, '', location.pathname + location.search);

mount(App, {
	target: document.getElementById('app')!,
	props: { token },
});
