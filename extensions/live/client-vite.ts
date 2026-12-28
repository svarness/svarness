import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	root: 'client',
	plugins: [tailwindcss(), svelte()],
	build: {
		outDir: '../dist/client',
		emptyOutDir: true,
		assetsDir: '',
	},
});
