import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
	root: 'client',
	plugins: [svelte()],
	build: {
		outDir: '../dist/client',
		emptyOutDir: true,
		assetsDir: '',
	},
});
