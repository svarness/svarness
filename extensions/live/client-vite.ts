import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { join } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
	root: join(import.meta.dirname, 'client'),
	// Keep component filenames identical from prepack and the inventory build.
	plugins: [
		tailwindcss(),
		svelte({ compilerOptions: { rootDir: import.meta.dirname } }),
	],
	build: {
		outDir: '../dist/client',
		emptyOutDir: true,
		assetsDir: '',
	},
});
